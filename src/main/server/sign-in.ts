import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import { begin, exchange, lifetime, renew, type Config, type Google } from './google'
import { getAccount } from '../db/accounts'
import { cause, emailMatch, log, loginId } from '../log'
import { target, type BrowserLogin } from './browser-login'
import type { Links } from './links'
import type { OutlookLogin } from './outlook-login'
import { explain, Failure, randomToken, requireValid, type Store } from './store'

export type Body = Record<string, unknown>
interface Request {
  requestId: string
  // Only in the log. Never part of a link or a reply.
  logId: string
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
    reply?: { code: string | null; error: string | null }
    consumed: boolean
  }
}

export function id(value: unknown): number {
  requireValid(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  return value
}

const minute = 60_000
const active = (r: Request): boolean => r.status === 'waiting' || r.status === 'open'
const stale = (): Failure => new Failure(409, 'stale_request')
// What a login still waited for when its time ended. Only for the log.
function missing(r: Request): string {
  if (r.status === 'waiting')
    return r.ssh ? 'nobody ran the SSH command' : 'nobody started it on the private page'
  return r.attempt?.reply ? 'the private page did not finish it' : 'no reply from Google arrived'
}

export class SignIns {
  private requests = new Map<string, Request>()
  terminal?: BrowserLogin
  // The last sign-in of `busy-peasy login outlook`.
  outlook?: OutlookLogin
  // The last sign-in of `busy-peasy login` for each email.
  readonly emails = new Map<string, BrowserLogin>()
  constructor(
    private store: Store,
    private google: Google,
    private config: Config,
    private links?: Links
  ) {}

  private note(r: Request, text: string): void {
    log(`Login ${r.logId}: ${text}`)
  }

  // why: only for the log.
  private end(r: Request, status: Request['status'], error?: string, why = error): void {
    // The command's own login has written its last line.
    if (!r.direct && status !== 'done') this.note(r, status + (why ? ': ' + why : ''))
    r.direct?.end(status === 'expired' ? 'expired' : 'cancelled', undefined, undefined, why)
    r.direct = undefined
    r.status = status
    r.error = error
    r.attempt?.server.close()
    r.attempt?.server.closeAllConnections()
    r.attempt = undefined
    r.expiresAt = Date.now() + 30 * minute
  }

  // The service stops. Its open logins end with it.
  stop(): void {
    const why = 'the service stopped'
    this.terminal?.cancel(why)
    this.outlook?.end('cancelled', undefined, undefined, why)
    for (const login of this.emails.values()) login.cancel(why)
    for (const r of this.requests.values()) if (active(r)) this.end(r, 'cancelled', undefined, why)
  }

  sweep(): void {
    this.links?.sweep()
    // Keep the result briefly so a second command can explain a used or expired link.
    for (const [email, login] of this.emails) {
      if (Date.now() >= login.expiresAt + 10 * minute) this.emails.delete(email)
    }
    for (const r of this.requests.values()) {
      if (r.direct && !r.direct.active) this.finish(r, r.direct)
      if (Date.now() >= r.expiresAt) {
        if (active(r)) this.end(r, 'expired', undefined, r.direct ? undefined : missing(r))
        else this.requests.delete(r.requestId)
      }
      if (!active(r)) continue
      const { access, clients, devices } = this.store.policy
      const paired = (key: string): boolean =>
        devices.some((d) => d.id === key && d.expiresAt > Date.now())
      const allowed =
        paired(r.caller) ||
        (access === 'read' && clients.some((c) => c.id === r.caller && c.level === 'read'))
      if (!allowed || (r.attempt && !paired(r.attempt.device)))
        this.end(r, 'cancelled', undefined, 'the caller has no access any more')
    }
  }

  private view(r: Request): object {
    const { requestId, accountId, error } = r
    // The SSH link works only after the command on the laptop is ready.
    const login = r.status === 'open' ? r.direct?.view() : undefined
    const status = login?.status ?? r.status
    return {
      requestId,
      provider: 'google',
      accountId,
      status,
      expiresAt: Math.min(r.expiresAt, login?.expiresAt ?? Infinity),
      error,
      message: error && explain(error),
      ...(r.ssh ? { via: 'ssh', link: login?.link } : { link: this.config.origin + '/' }),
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
      logId: loginId(),
      caller,
      ssh,
      accountId,
      status: 'waiting',
      expiresAt: Date.now() + 30 * minute
    }
    this.requests.set(r.requestId, r)
    const account = accountId
      ? `account #${accountId} ${this.store.grant(accountId).email}`
      : 'new account'
    const client = this.store.policy.clients.find((c) => c.id === caller)
    this.note(
      r,
      `asked by ${client ? `agent ${client.name} (${caller})` : 'the private page'}${ssh ? ' over SSH' : ''}, ${account}, open until ${new Date(r.expiresAt).toISOString()}`
    )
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
      // The command failed before its link was ready. Allow a retry.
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
        return (await this.links.start(caller, target(body))).view()
      }
      if (!this.config.clientId) throw new Failure(409, 'google_not_configured')
      return this.view(this.create(caller, body))
    }
    requireValid(typeof body.requestId === 'string')
    if (this.links?.has(body.requestId))
      return this.links.status(caller, body.requestId, method === 'cancelSignIn')
    const r = this.requests.get(body.requestId)
    if (!r || r.caller !== caller) throw new Failure(404, 'request_not_found')
    if (method === 'cancelSignIn') {
      if (r.status !== 'waiting' && !r.direct) throw stale()
      this.end(r, 'cancelled', undefined, 'by its caller')
    }
    return this.view(r)
  }

  private async open(r: Request, device: string): Promise<object> {
    r.status = 'open'
    r.expiresAt = Date.now() + 10 * minute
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
        // A browser also asks for an icon.
        if (req.url?.startsWith('/callback?'))
          this.note(
            r,
            'address refused: ' +
              (!attempt || attempt.reply || Date.now() >= r.expiresAt
                ? 'the login waits for no reply'
                : args.has('state') && args.get('state') !== attempt.oauth.state
                  ? 'old_address'
                  : 'cut_address')
          )
        res
          .writeHead(400, { 'Content-Type': 'text/plain' })
          .end('Invalid or expired sign-in. Return to your saved Busy Peasy page and start again.')
        return
      }
      attempt.reply = { code, error: args.get('error') }
      this.note(r, 'Google replied with ' + (code ? 'a code' : 'an error'))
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
      this.note(
        r,
        `link ready on port ${address.port}, open until ${new Date(r.expiresAt).toISOString()}`
      )
      return { requestId: r.requestId, tab, url: oauth.url }
    } catch (error) {
      server.close()
      if (r.status === 'open') this.end(r, 'failed', 'callback_unavailable', cause(error))
      throw error instanceof Failure ? error : new Failure(503, 'callback_unavailable')
    }
  }

  get routes(): object {
    return { native: !!this.config.clientId, private: !!this.links?.privateAvailable }
  }

  async dashboard(device: string, path: string, body: Body): Promise<object> {
    this.sweep()
    if (path === '/sign-in/private') {
      if (!this.links) throw new Failure(409, 'route_unavailable')
      return (await this.links.start('dashboard:' + device, target({ ...body, via: 'private' }))).view()
    }
    if (path === '/sign-in/status' && this.links)
      return this.links.status('dashboard:' + device, String(body.requestId), false)
    if (path === '/sign-in/cancel' && this.links?.has(body.requestId)) {
      this.links.cancel(String(body.requestId), 'on the private page')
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
      this.end(r, 'cancelled', undefined, 'on the private page')
      return this.view(r)
    }
    requireValid(path === '/sign-in/finish')
    const attempt = r.attempt
    if (!attempt || attempt.device !== device || attempt.tab !== body.tab) {
      this.note(r, 'another browser tab was refused. The login stays open')
      throw stale()
    }
    if (!attempt.reply || attempt.consumed || body.state !== attempt.oauth.state) {
      const why = !attempt.reply
        ? 'Google has not replied yet'
        : attempt.consumed
          ? 'busy_address'
          : 'old_address'
      this.note(r, `the private page could not finish: ${why}. The login stays open`)
      throw stale()
    }
    attempt.consumed = true
    const check = (): void => {
      this.sweep()
      if (r.attempt !== attempt) throw stale()
    }
    let step = 'Google reply'
    try {
      // Only Google's own words for it, such as access_denied.
      if (!attempt.reply.code)
        throw new Failure(409, 'consent_failed', undefined, { cause: attempt.reply.error })
      step = 'code exchange'
      const grant = await exchange(this.config, attempt.reply.code, attempt.oauth)
      check()
      const wanted = r.accountId ? this.store.grant(r.accountId).email : undefined
      this.note(
        r,
        `code exchange ok, Google account ${grant.email}${emailMatch(grant.email, wanted)}`
      )
      step = 'account check'
      this.store.check(grant, r.accountId)
      // Check offline access before replacing a working grant.
      step = 'trial renewal'
      const verified = await renew(this.config, grant, AbortSignal.timeout(20_000)).catch(
        (error) => {
          throw new Failure(409, 'renewal_failed', undefined, { cause: error })
      })
      check()
      this.note(r, 'trial renewal ok, ' + lifetime(verified.access))
      step = 'save'
      try {
        r.accountId = this.store.save(verified.grant, r.accountId)
      } catch (error) {
        throw error instanceof Failure
          ? error
          : new Failure(503, 'storage_error', undefined, { cause: error })
      }
      this.note(r, `saved account #${r.accountId} ${grant.email}`)
      this.end(r, 'done')
      this.google.connect(r.accountId, verified.access, r.logId)
      return this.view(r)
    } catch (error) {
      const failure = error instanceof Failure ? error : new Failure(409, 'verification_failed')
      if (r.attempt === attempt) this.end(r, 'failed', failure.code, `at ${step}: ${cause(error)}`)
      throw failure
    }
  }

  removed(id: number): void {
    const why = 'an account was removed'
    this.terminal?.cancel(why)
    for (const [email, login] of this.emails) {
      if (login.target.accountId !== id && login.savedId !== id) continue
      login.cancel(why)
      this.emails.delete(email)
    }
    this.links?.sweep(id)
    for (const r of this.requests.values())
      if (r.accountId === id && active(r)) this.end(r, 'cancelled', undefined, why)
  }
}
