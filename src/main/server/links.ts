import { chmodSync, existsSync, lstatSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { getAccount } from '../db/accounts'
import { BrowserLogin, header, json, rejectLogin, target, type LoginState, type Target } from './browser-login'
import {
  needsSignIn,
  renew,
  type Config,
  type Google,
  type Renewal
} from './google'
import { Failure, hash, requireValid, type Grant, type Store } from './store'

export interface LoginSettings {
  name: string
  private?: string
  public?: string
  user?: string
  devices?: string[]
  windows?: { name: string; keyHash: string; devices: string[] }
}

type Route = 'private' | 'public'
const desktop = 'windows'
const forbidden = (): Failure => new Failure(403, 'forbidden')

export class Links {
  private requests = new Map<string, { caller: string; login: BrowserLogin; windowsCaller?: string }>()
  // Keep the result private until this machine confirms its save or delivery times out.
  private delivery?: { id: string; result: Renewal; until: number }

  constructor(
    private settings: LoginSettings,
    private config: Config,
    private store: Store,
    private google: Google
  ) {
    const { name, windows } = settings
    requireValid(typeof name === 'string' && /^[A-Za-z0-9 ._-]{1,48}$/.test(name))
    requireValid(!('web' in settings) && (!settings.private || settings.private !== settings.public))
    if (settings.private)
      requireValid(
        !!settings.user && Array.isArray(settings.devices) && settings.devices.every(isIP)
      )
    if (windows)
      requireValid(
        !!settings.private &&
          Array.isArray(windows.devices) &&
          windows.devices.every(isIP) &&
          /^[a-f0-9]{64}$/.test(windows.keyHash) &&
          typeof windows.name === 'string' &&
          /^[A-Za-z0-9 ._-]{1,48}$/.test(windows.name) &&
          windows.name !== name
      )
  }

  private allowed(caller: string): boolean {
    const { access, clients, devices } = this.store.policy
    if (caller.startsWith('dashboard:'))
      return devices.some((d) => 'dashboard:' + d.id === caller && d.expiresAt > Date.now())
    return (
      caller === desktop ||
      (access === 'read' &&
        clients.some((c) => !c.program && c.id === caller && c.level === 'read'))
    )
  }

  get privateAvailable(): boolean {
    return !!this.settings.private
  }

  sweep(removed?: number): void {
    const now = Date.now()
    for (const [id, { caller, login }] of this.requests) {
      if (!this.allowed(caller)) login.cancel('the caller has no access any more')
      if (
        removed !== undefined &&
        caller !== desktop &&
        (!login.target.accountId || login.target.accountId === removed)
      )
        login.cancel('an account was removed')
      if (now >= login.expiresAt) login.end('expired')
      if (now >= login.expiresAt + 10 * 60_000) this.requests.delete(id)
    }
    if (this.delivery && now >= this.delivery.until) this.delivery = undefined
  }

  has(id: unknown): boolean {
    return typeof id === 'string' && this.requests.has(id)
  }

  list(): object[] {
    return [...this.requests.values()]
      .filter(({ caller, login }) => caller !== desktop && login.active)
      .map(({ caller, login }) => ({ ...login.view(), caller }))
  }

  cancel(id: string, why: string): void {
    const entry = this.requests.get(id)
    if (!entry || entry.caller === desktop || !entry.login.active)
      throw new Failure(409, 'stale_request')
    entry.login.cancel(why)
  }

  async start(caller: string, t: Target, windowsCaller?: string): Promise<BrowserLogin> {
    this.sweep()
    const { via, accountId } = t
    const windows = caller === desktop
    const label = windows ? this.settings.windows!.name : this.settings.name
    const loopback = via === 'local' || via === 'ssh'
    requireValid(!(windows && loopback))
    const origin = loopback ? '' : this.settings[via]
    if (origin === undefined) throw new Failure(409, 'route_unavailable')
    if (loopback && !this.config.clientId) throw new Failure(409, 'google_not_configured')
    if (!this.allowed(caller)) throw forbidden()
    if (!windows && accountId !== undefined) this.store.grant(accountId)
    for (const entry of this.requests.values()) {
      if (!entry.login.active) continue
      if (
        entry.caller === caller &&
        (!windows || (entry.windowsCaller === windowsCaller && entry.login.status === 'waiting')) &&
        entry.login.target.via === via &&
        entry.login.target.accountId === accountId
      )
        return entry.login
      if (
        entry.caller === caller ||
        (!windows &&
          entry.caller !== desktop &&
          accountId !== undefined &&
          entry.login.target.accountId === accountId)
      )
        throw new Failure(409, 'sign_in_busy')
    }
    if (this.requests.size >= 256) {
      const finished = [...this.requests.values()].filter(
        ({ login }) => !login.active && login.requestId !== this.delivery?.id
      )
      const oldest = finished.find((r) => r.caller === caller) ?? finished[0]
      if (!oldest) throw new Failure(429, 'too_many_requests')
      this.requests.delete(oldest.login.requestId)
    }
    if (windows && this.delivery) throw new Failure(409, 'sign_in_busy')
    const client = { ...this.config, windows }
    const login = new BrowserLogin(
      t,
      label,
      origin,
      client,
      () => this.allowed(caller),
      async (result) => {
        if (windows) {
          result.grant = this.store.windowsGrant(
            this.settings.windows!.keyHash,
            result.grant,
            false
          )
          this.delivery = {
            id: login.requestId,
            result,
            until: Math.min(login.expiresAt, Date.now() + 60_000)
          }
          return
        }
        const id = this.store.save(result.grant, accountId)
        this.google.connect(id, result.access, login.logId)
        return id
      }
    )
    this.requests.set(login.requestId, { caller, login, windowsCaller })
    if (loopback) {
      const name = this.store.policy.clients.find((c) => c.id === caller)?.name
      login.started(
        `agent ${name} (${caller})`,
        accountId ? this.store.grant(accountId).email : undefined
      )
      await login.listen()
    }
    return login
  }

  status(caller: string, id: string, cancel: boolean): LoginState & { sync?: string } {
    this.sweep()
    const entry = this.requests.get(id)
    if (!entry || entry.caller !== caller) throw new Failure(404, 'request_not_found')
    const { login } = entry
    if (cancel) this.cancel(id, 'by its caller')
    const account = login.savedId && getAccount(this.store.db, login.savedId)
    return { ...login.view(), sync: account ? account.status : undefined }
  }

  private async windows(req: IncomingMessage, source: string): Promise<object> {
    const machine = this.settings.windows
    const key = header(req, 'authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]
    if (
      !machine ||
      !machine.devices.includes(source) ||
      !key ||
      hash(key) !== machine.keyHash ||
      header(req, 'origin') !== undefined
    )
      throw forbidden()
    const body = await json(req)
    this.sweep()
    if (req.url === '/windows/start') {
      const { name, callerId, ...request } = body
      // Windows 0.5.19 still sends this retired field.
      delete request.owner
      if (name !== machine.name) throw forbidden()
      requireValid(typeof callerId === 'string' && /^[a-f0-9]{64}$/.test(callerId))
      return (await this.start(desktop, target(request), callerId)).view()
    }
    if (req.url === '/windows/renew') {
      const grant = body as unknown as Grant
      requireValid(
        !!grant.webClient &&
          typeof grant.refresh === 'string' &&
          typeof grant.sub === 'string' &&
          typeof grant.email === 'string'
      )
      try {
        const opened = this.store.windowsGrant(machine.keyHash, grant, true)
        const result = await renew(
          { ...this.config, windows: true },
          opened,
          AbortSignal.timeout(20_000)
        )
        result.grant =
          result.grant.refresh === opened.refresh
            ? grant
            : this.store.windowsGrant(machine.keyHash, result.grant, false)
        return result
      } catch (e) {
        if (needsSignIn(e)) throw new Failure(409, 'needs_sign_in')
        throw new Failure(503, 'renewal_failed')
      }
    }
    const id = String(body.requestId)
    const entry = this.requests.get(id)
    if (entry?.caller !== desktop) throw forbidden()
    if (req.url === '/windows/cancel' || req.url === '/windows/ack') {
      if (req.url === '/windows/cancel') entry.login.end('cancelled')
      else requireValid(entry.login.status === 'done')
      if (this.delivery?.id === id) this.delivery = undefined
      return {}
    }
    requireValid(req.url === '/windows/poll')
    const result = this.delivery?.id === id ? this.delivery.result : undefined
    return { ...entry.login.view(), result }
  }

  serve(runtime: string, route: Route): Server | undefined {
    const origin = this.settings[route]
    if (!origin) return
    const url = new URL(origin)
    requireValid(
      url.protocol === 'https:' &&
        url.origin === origin &&
        !isIP(url.hostname) &&
        url.hostname.includes('.')
    )
    const path = join(runtime, route + '.sock')
    requireValid(Buffer.byteLength(path) <= 107)
    if (existsSync(path)) {
      requireValid(lstatSync(path).isSocket())
      rmSync(path)
    }
    // Only the service and root proxy can open this socket. Never accept these headers on TCP.
    const server = createServer(
      { headersTimeout: 10_000, requestTimeout: 15_000 },
      async (req, res) => {
        try {
          res.setHeader('Cache-Control', 'no-store')
          if (
            header(req, 'host') !== 'localhost' ||
            header(req, 'x-forwarded-host') !== url.host ||
            header(req, 'x-forwarded-proto') !== 'https' ||
            header(req, 'forwarded') !== undefined
          )
            throw forbidden()
          let source = ''
          if (route === 'private') {
            source = header(req, 'x-forwarded-for') ?? ''
            if (
              !isIP(source) ||
              header(req, 'tailscale-funnel-request') !== undefined ||
              !this.settings.user ||
              header(req, 'tailscale-user-login') !== this.settings.user
            )
              throw forbidden()
            if (req.url?.startsWith('/windows/')) {
              const data = await this.windows(req, source)
              res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
              return
            }
            if (!this.settings.devices?.includes(source)) throw forbidden()
          }
          const id = req.url?.match(/^\/signin\/([a-f0-9]{64})$/)?.[1]
          const login = id && [...this.requests.values()].find((r) => r.login.browserId === id)?.login
          if (!login || login.target.via !== route) throw forbidden()
          await login.handle(req, res, source)
        } catch (e) {
          rejectLogin(res, e)
        }
      }
    )
    server.setTimeout(30_000)
    server.listen(path, () => chmodSync(path, 0o600))
    return server
  }
}
