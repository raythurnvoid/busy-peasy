import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { begin, exchange, renew, type Config, type Google } from './google'
import { getAccount } from '../db/accounts'
import { agentState, target, type BrowserLogin } from './browser-login'
import type { Links } from './links'
import { Failure, randomToken, requireValid, type Grant, type Store } from './store'

export type Body = Record<string, unknown>
interface Request {
  requestId: string
  caller: string
  accountId?: number
  status: 'waiting' | 'open' | 'done' | 'failed' | 'cancelled' | 'expired'
  expiresAt: number
  error?: string
  ssh?: boolean
  direct?: BrowserLogin
  attempt?: {
    device: string
    tab: string
    oauth: ReturnType<typeof begin>
    server: Server
    reply?: { code: string | null }
    consumed: boolean
    grant?: Grant
  }
}

export function id(value: unknown): number {
  requireValid(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  return value
}

const minute = 60_000
const active = (r: Request): boolean => r.status === 'waiting' || r.status === 'open'
const stale = (): Failure => new Failure(409, 'stale_request')

export class SignIns {
  private requests = new Map<string, Request>()
  terminal?: { login: BrowserLogin; owner?: string }
  constructor(
    private store: Store,
    private google: Google,
    private config: Config,
    private links?: Links
  ) {}

  private end(r: Request, status: Request['status'], error?: string): void {
    r.direct?.end(status === 'expired' ? 'expired' : 'cancelled')
    r.direct = undefined
    r.status = status
    r.error = error
    r.attempt?.server.close()
    r.attempt?.server.closeAllConnections()
    r.attempt = undefined
    r.expiresAt = Date.now() + 30 * minute
  }

  sweep(): void {
    this.links?.sweep()
    if (this.terminal && this.terminal.owner !== this.store.policy.owner)
      this.terminal.login.end('cancelled')
    for (const r of this.requests.values()) {
      if (r.direct && !r.direct.active) this.finish(r, r.direct)
      if (Date.now() >= r.expiresAt) {
        if (active(r)) this.end(r, 'expired')
        else this.requests.delete(r.requestId)
      }
      if (!active(r)) continue
      const { access, clients, devices } = this.store.policy
      const paired = (key: string): boolean =>
        devices.some((d) => d.id === key && d.expiresAt > Date.now())
      const allowed =
        paired(r.caller) ||
        (access === 'read' && clients.some((c) => c.id === r.caller && c.level === 'read'))
      if (!allowed || (r.attempt && !paired(r.attempt.device))) this.end(r, 'cancelled')
    }
  }

  private view(r: Request): object {
    const { requestId, accountId, status, expiresAt, error } = r
    return {
      requestId,
      provider: 'google',
      accountId,
      status,
      expiresAt,
      error,
      ...(r.ssh ? { via: 'ssh' } : { link: this.config.origin + '/' }),
      sync: status === 'done' && accountId ? getAccount(this.store.db, accountId)?.status : undefined
    }
  }

  list(): object[] {
    this.sweep()
    return [
      ...(this.links?.list() ?? []),
      ...[...this.requests.values()]
        .filter(active)
        .map((r) => ({ ...this.view(r), caller: r.caller }))
    ]
  }

  private create(caller: string, body: Body, ssh = false): Request {
    requireValid(
      Object.keys(body).length === 1 && (body.provider === 'google' || 'accountId' in body)
    )
    const accountId = 'accountId' in body ? id(body.accountId) : undefined
    if (accountId !== undefined) this.store.grant(accountId)
    for (const r of this.requests.values()) {
      if (active(r) && r.caller === caller) {
        if (r.accountId === accountId && !!r.ssh === ssh) return r
        throw new Failure(409, 'sign_in_busy')
      }
    }
    if (this.requests.size >= 256) {
      const completed = [...this.requests.values()].filter((r) => !active(r))
      const oldest = completed.find((r) => r.caller === caller) ?? completed[0]
      if (!oldest) throw new Failure(429, 'too_many_requests')
      this.requests.delete(oldest.requestId)
    }
    const r: Request = {
      requestId: randomToken(),
      caller,
      ssh,
      accountId,
      status: 'waiting',
      expiresAt: Date.now() + 30 * minute
    }
    this.requests.set(r.requestId, r)
    return r
  }

  claim(requestId: string): Request {
    this.sweep()
    const r = this.requests.get(requestId)
    if (!r?.ssh || r.status !== 'waiting' ||
        !this.store.policy.clients.some((c) => c.id === r.caller && c.level === 'read'))
      throw stale()
    return r
  }

  finish(r: Request, login: BrowserLogin): void {
    if (r.direct !== login) return
    if (r.status === 'waiting') {
      // The command failed before handing the link to the owner. Allow a retry.
      r.direct = undefined
      return
    }
    if (login.savedId) r.accountId = login.savedId
    this.end(r, login.status, login.error)
  }

  async agent(caller: string, method: string, body: Body): Promise<object> {
    this.sweep()
    if (method === 'addAccount') requireValid(body.provider === 'google')
    if (method === 'startSignIn' || method === 'addAccount') {
      if (body.via === 'ssh') {
        if (!this.config.clientId) throw new Failure(409, 'google_not_configured')
        const { accountId } = target(body)
        return this.view(this.create(caller, accountId ? { accountId } : { provider: 'google' }, true))
      }
      if ('via' in body) {
        if (!this.links) throw new Failure(409, 'route_unavailable')
        return agentState((await this.links.start(caller, target(body))).view())
      }
      if (!this.config.clientId) throw new Failure(409, 'google_not_configured')
      return this.view(this.create(caller, body))
    }
    requireValid(typeof body.requestId === 'string')
    if (this.links?.has(body.requestId))
      return agentState(this.links.status(caller, body.requestId, method === 'cancelSignIn'))
    const r = this.requests.get(body.requestId)
    if (!r || r.caller !== caller) throw new Failure(404, 'request_not_found')
    if (method === 'cancelSignIn') {
      if (r.status !== 'waiting' && !r.direct) throw stale()
      this.end(r, 'cancelled')
    }
    return this.view(r)
  }

  private async open(r: Request, device: string): Promise<object> {
    r.status = 'open'
    r.expiresAt = Date.now() + 15 * minute
    // Google returns to a fresh port. Only the paired tab can finish the exchange.
    const server = createServer({ headersTimeout: 10_000 }, (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Connection', 'close')
      const attempt = r.attempt
      const args = new URLSearchParams(req.url?.slice('/callback?'.length))
      const code = args.get('code')
      if (
        !attempt ||
        attempt.reply ||
        Date.now() >= r.expiresAt ||
        req.method !== 'GET' ||
        !req.url?.startsWith('/callback?') ||
        req.headersDistinct.host?.length !== 1 ||
        req.headers.host !== '127.0.0.1:' + req.socket.localPort ||
        args.getAll('state').length !== 1 ||
        args.get('state') !== attempt.oauth.state ||
        args.getAll('code').length + args.getAll('error').length !== 1 ||
        (!code && !args.get('error'))
      ) {
        res
          .writeHead(400, { 'Content-Type': 'text/plain' })
          .end('Invalid or expired sign-in. Return to your saved Busy Peasy page and start again.')
        return
      }
      attempt.reply = { code }
      res
        .writeHead(303, {
          Location: this.config.origin + '/oauth/google/callback#state=' + attempt.oauth.state
        })
        .end()
      server.close()
    })
    server.setTimeout(15_000)
    try {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      this.sweep()
      if (
        r.status !== 'open' ||
        !this.store.policy.devices.some((d) => d.id === device && d.expiresAt > Date.now())
      )
        throw stale()
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error()
      const oauth = begin(this.config, 'http://127.0.0.1:' + address.port + '/callback')
      const tab = randomToken()
      r.attempt = { device, tab, oauth, server, consumed: false }
      return { requestId: r.requestId, tab, url: oauth.url }
    } catch (error) {
      server.close()
      if (r.status === 'open') this.end(r, 'failed', 'callback_unavailable')
      throw error instanceof Failure ? error : new Failure(503, 'callback_unavailable')
    }
  }

  get routes(): object {
    return { native: !!this.config.clientId, private: !!this.links?.privateAvailable, links: !!this.links }
  }

  async owner(device: string, path: string, body: Body): Promise<object> {
    this.sweep()
    if (path === '/sign-in/private') {
      if (!this.links) throw new Failure(409, 'route_unavailable')
      const { email, ...request } = body
      if (email !== undefined)
        requireValid(!this.store.policy.owner && typeof email === 'string' &&
          email.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email))
      const caller = 'owner:' + device
      return (await this.links.start(caller, target({ ...request, via: 'private' }),
        typeof email === 'string' ? email.toLowerCase() : undefined)).view()
    }
    if (path === '/sign-in/status' && this.links)
      return this.links.status('owner:' + device, String(body.requestId), false)
    if (path === '/sign-in/cancel' && this.links?.has(body.requestId)) {
      this.links.cancel(String(body.requestId))
      return { status: 'cancelled' }
    }
    if (path === '/sign-in') {
      if (!this.config.clientId) throw new Failure(409, 'google_not_configured')
      if ([...this.requests.values()].some((r) => r.status === 'open'))
        throw new Failure(409, 'sign_in_busy')
      const r =
        'requestId' in body ? this.requests.get(String(body.requestId)) : this.create(device, body)
      if (!r || r.ssh || r.status !== 'waiting') throw stale()
      return this.open(r, device)
    }
    const r = this.requests.get(String(body.requestId))
    if (!r || !active(r)) throw stale()
    if (path === '/sign-in/cancel') {
      this.end(r, 'cancelled')
      return this.view(r)
    }
    const attempt = r.attempt
    if (!attempt || attempt.device !== device || attempt.tab !== body.tab) throw stale()
    if (path === '/sign-in/finish') {
      if (!attempt.reply || attempt.consumed || body.state !== attempt.oauth.state) throw stale()
      attempt.consumed = true
      try {
        if (!attempt.reply.code) throw new Failure(409, 'consent_failed')
        const grant = await exchange(this.config, attempt.reply.code, attempt.oauth)
        this.sweep()
        if (r.attempt !== attempt) throw stale()
        this.store.check(grant, r.accountId)
        attempt.grant = grant
      } catch (error) {
        const failure = error instanceof Failure ? error : new Failure(409, 'verification_failed')
        if (r.attempt === attempt) this.end(r, 'failed', failure.code)
        throw failure
      }
    }
    if (!attempt.grant) throw stale()
    if (path === '/sign-in/confirm') {
      // Check offline access before replacing a working grant. Only one confirmation can consume it.
      const trial = attempt.grant
      attempt.grant = undefined
      let verified
      try {
        verified = await renew(this.config, trial, AbortSignal.timeout(20_000))
      } catch {
        if (r.attempt === attempt) this.end(r, 'failed', 'renewal_failed')
        throw new Failure(409, 'renewal_failed')
      }
      this.sweep()
      if (r.attempt !== attempt) throw stale()
      let accountId: number
      try {
        accountId = this.store.save(verified.grant, r.accountId)
      } catch {
        this.end(r, 'failed', 'storage_error')
        throw new Failure(503, 'storage_error')
      }
      r.accountId = accountId
      this.end(r, 'done')
      this.google.connect(accountId, verified.access)
      return this.view(r)
    }
    requireValid(path === '/sign-in/finish' || path === '/sign-in/resume')
    return { email: attempt.grant.email, accountId: r.accountId }
  }

  removed(id: number): void {
    this.terminal?.login.end('cancelled')
    this.links?.sweep(id)
    for (const r of this.requests.values())
      if (r.accountId === id && active(r)) this.end(r, 'cancelled')
  }
}
