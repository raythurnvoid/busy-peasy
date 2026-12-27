import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { begin, exchange, renew, verifyOwner, type OAuthClient, type Renewal } from './google'
import { Failure, randomToken, requireValid } from './store'
import { exchangeHosted, prepare, site } from './hosted'

export type Via = 'private' | 'public' | 'ssh' | 'local'
export interface Target {
  accountId?: number
  via: Via
}
export interface LoginState extends Target {
  requestId: string
  provider: 'google'
  status: 'waiting' | 'open' | 'done' | 'failed' | 'expired' | 'cancelled'
  error?: string
  expiresAt: number
  link?: string
}

// Keep the original URL for the paired page, desktop owner or private relay.
export function agentState(state: LoginState): Omit<LoginState, 'link'> {
  const result = { ...state }
  delete result.link
  return result
}

export function target(body: Record<string, unknown>): Target {
  const { via, accountId, provider } = body
  requireValid(via === 'private' || via === 'public' || via === 'ssh' || via === 'local')
  requireValid(Object.keys(body).length === 2)
  if (accountId === undefined) requireValid(provider === 'google')
  else
    requireValid(typeof accountId === 'number' && Number.isSafeInteger(accountId) && accountId > 0)
  return { via, accountId }
}

export function header(req: IncomingMessage, name: string): string | undefined {
  const values = req.headersDistinct[name]
  if (values && values.length !== 1) throw new Failure(403, 'forbidden')
  return values?.[0]
}

export async function json(req: IncomingMessage): Promise<Record<string, unknown>> {
  requireValid(req.method === 'POST' && header(req, 'content-type') === 'application/json')
  let text = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    text += chunk
    requireValid(text.length <= 16_384)
  }
  const value = JSON.parse(text)
  requireValid(value !== null && typeof value === 'object' && !Array.isArray(value))
  return value
}

// Never put the tab proof in a URL or a cookie shared by other loopback ports.
const script = `
const message = document.querySelector('p')
async function send(path, data) {
  const response = await fetch(path, {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify(data), redirect: 'error'
  })
  if (!response.ok) throw Error()
  const { url } = await response.json()
  if (url) location.replace(url)
  else {
    sessionStorage.removeItem('login')
    message.textContent = 'Google replied. Check the requesting device for save and sync status.'
  }
}
function failed() {
  message.textContent = 'Sign-in did not finish. Check the requesting device and start again.'
}
async function run() {
  if (location.pathname === '/callback') {
    const reply = location.search
    history.replaceState(null, '', '/callback')
    const { path, tab } = JSON.parse(sessionStorage.getItem('login'))
    message.textContent = 'Check your terminal if Busy Peasy asks you to confirm the first owner.'
    await send(path, { tab, reply })
  } else {
    const button = document.querySelector('button')
    button.hidden = false
    button.onclick = async () => {
      button.disabled = true
      try {
        const path = location.pathname
        const tab = crypto.randomUUID()
        sessionStorage.setItem('login', JSON.stringify({ path, tab }))
        await send(path, { tab })
      } catch { failed() }
    }
  }
}
run().catch(failed)
`

const hostedScript = `
const site = '${site}'
const button = document.querySelector('button')
const message = document.querySelector('p')
const fail = () => { message.textContent = 'Sign-in did not finish. Check Busy Peasy and start again.' }
button.hidden = false
button.onclick = () => {
  button.disabled = true
  const tab = crypto.randomUUID()
  async function send(data) {
    const res = await fetch(location.pathname, {
      method:'POST', headers:{'content-type':'application/json'}, redirect:'error',
      body:JSON.stringify({ ...data, tab })
    })
    if (!res.ok) throw Error()
    return res.json()
  }
  const popup = window.open(site + '/google/connect')
  if (!popup) {
    button.disabled = false
    message.textContent = 'Allow the Busy Peasy tab and try again.'
    return
  }
  window.onmessage = event => {
    if (event.origin !== site || event.source !== popup || event.data !== 'busy-peasy-ready') return
    window.onmessage = null
    const channel = new MessageChannel()
    channel.port1.onmessage = ({ data }) => {
      channel.port1.close()
      send(data).then(() => { message.textContent = 'Google replied. Check the requesting device for save and sync status.' }).catch(fail)
    }
    send({}).then(body => popup.postMessage(body, site, [channel.port2])).catch(fail)
  }
}
`

function page(res: ServerResponse, title: string, message: string, hosted = false): void {
  const nonce = randomToken()
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    'Cross-Origin-Opener-Policy': hosted ? 'same-origin-allow-popups' : 'same-origin'
  })
  res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Busy Peasy · Google</title>
<style nonce="${nonce}">body{margin:0;display:grid;place-items:center;min-height:100vh;background:#f6efe3;color:#2a1e16;font:18px/1.5 Georgia,serif}main{max-width:28rem;padding:2rem}strong{color:#985022;letter-spacing:.13em;font-size:.8rem}h1{font-size:1.75rem;line-height:1.2}button{background:#713e21;color:white;font:inherit;border:0;border-radius:.5rem;padding:.7rem 1.2rem;cursor:pointer}</style>
<main><strong>BUSY PEASY</strong><h1>${title}</h1><p>${message}</p><button hidden>Sign in with Google</button></main>
<script nonce="${nonce}">${hosted ? hostedScript : script}</script>`)
}

export function rejectLogin(res: ServerResponse, error: unknown): void {
  const failure = error instanceof Failure ? error : new Failure(400, 'invalid_request')
  res
    .writeHead(failure.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ error: failure.code }))
}

export class BrowserLogin {
  readonly finished = new AbortController()
  readonly requestId = randomToken()
  readonly browserId: string
  readonly expiresAt = Date.now() + 10 * 60_000
  status: LoginState['status'] = 'waiting'
  error?: string
  savedId?: number
  private server?: Server
  private firstOwner?: { sub: string; email: string }
  private attempt?: { oauth: ReturnType<typeof begin>; tab: string; owner: boolean; source: string }
  private hosted?: { request: ReturnType<typeof prepare>; tab: string; source: string }
  private timer = setTimeout(() => this.end('expired'), 10 * 60_000).unref()

  constructor(
    readonly target: Target,
    readonly destination: string,
    private origin: string,
    private client: OAuthClient,
    private owner: string | undefined,
    private allowed: () => boolean,
    private save: (result: Renewal, check: () => void) => Promise<number | undefined>,
    private ownerEmail?: string
  ) {
    // Older Windows relays expect the same ID. The desktop keeps that ID private.
    this.browserId = client.windows && origin ? this.requestId : randomToken()
  }

  async listen(forward?: { port: number; path: string }): Promise<void> {
    const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (req, res) => {
      res.setHeader('Connection', 'close')
      if (req.headers.host !== new URL(this.origin).host || req.headersDistinct.host?.length !== 1)
        return rejectLogin(res, new Failure(403, 'forbidden'))
      this.handle(req, res, '').catch((err) => rejectLogin(res, err))
    })
    this.server = server
    server.setTimeout(20_000)
    try {
      if (forward) server.listen(forward.path)
      else server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      this.check()
      const address = server.address()
      const port = typeof address === 'string' ? forward?.port : address?.port
      if (!port) throw new Error()
      this.origin = 'http://127.0.0.1:' + port
    } catch {
      this.end('failed', 'callback_unavailable')
      throw new Failure(503, 'callback_unavailable')
    }
  }

  get active(): boolean {
    return this.status === 'waiting' || this.status === 'open'
  }

  check(): void {
    if (Date.now() >= this.expiresAt) this.end('expired')
    if (!this.allowed()) this.end('cancelled')
    if (!this.active) throw new Failure(409, 'stale_request')
  }

  end(status: 'done' | 'cancelled' | 'failed' | 'expired', error?: string): void {
    if (!this.active) return
    this.status = status
    this.finished.abort()
    this.error = error
    this.attempt = undefined
    this.hosted = undefined
    clearTimeout(this.timer)
    this.server?.close()
    if (status === 'expired' || status === 'cancelled') this.server?.closeAllConnections()
  }

  view(): LoginState {
    return {
      ...this.target,
      requestId: this.requestId,
      provider: 'google',
      accountId: this.savedId ?? this.target.accountId,
      status: this.status,
      error: this.error,
      expiresAt: this.expiresAt,
      link: this.active ? this.origin + '/signin/' + this.browserId : undefined
    }
  }

  async handle(req: IncomingMessage, res: ServerResponse, source: string): Promise<void> {
    this.check()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (this.server && req.method === 'GET' && req.url?.startsWith('/callback?'))
      return page(res, 'Checking Google’s reply', 'Keep this tab open.')
    requireValid(req.url === '/signin/' + this.browserId)
    if (req.method === 'GET') {
      const action = this.target.accountId
        ? 'Reconnect account ' + this.target.accountId
        : 'Add Google Calendar'
      const access = this.client.windows
        ? 'Read and edit events. Clients with Full access can change this calendar.'
        : 'Read calendars and events. All approved readers on this server can see this calendar.'
      requireValid(/^[A-Za-z0-9 ._-]{1,48}$/.test(this.destination))
      return page(
        res,
        action + ' on ' + this.destination,
        access +
          (!this.owner || this.owner.includes('@') ? ' Select your owner account twice.' :
            ' First choose the owner’s Google account. Then choose the calendar account.') +
          ' Only proceed if you requested this change.',
        !this.server
      )
    }
    requireValid(header(req, 'origin') === this.origin)
    const { tab, reply, receipt, error } = await json(req)
    this.check()
    requireValid(typeof tab === 'string' && /^[0-9a-f-]{36}$/.test(tab))
    if (!this.server) {
      requireValid(reply === undefined && this.owner)
      if (this.status === 'waiting') {
        requireValid(receipt === undefined && error === undefined)
        const request = prepare(this.origin, this.target.via, this.target.accountId, !!this.client.windows, this.owner)
        this.hosted = { request, tab, source }
        this.status = 'open'
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(request.expected))
        return
      }
      const a = this.hosted
      requireValid(a && tab === a.tab && source === a.source && (typeof receipt === 'string' || typeof error === 'string'))
      this.hosted = undefined
      try {
        if (error) throw new Failure(409, error === 'wrong_owner' ? error : 'consent_failed')
        const grant = await exchangeHosted(a.request, String(receipt))
        this.check()
        await this.complete(grant, res)
      } catch (e) {
        this.end('failed', e instanceof Failure ? e.code : 'verification_failed')
        throw new Failure(409, 'sign_in_failed')
      }
      return
    }
    const start = (owner: boolean): void => {
      const oauth = begin({ ...this.client, ownerOnly: owner }, this.origin + '/callback')
      this.attempt = { oauth, tab, owner, source }
      this.status = 'open'
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ url: oauth.url }))
    }
    if (reply === undefined) {
      requireValid(this.status === 'waiting')
      return start(true)
    }
    const a = this.attempt
    requireValid(a && tab === a.tab && source === a.source && typeof reply === 'string')
    const args = new URLSearchParams(reply)
    requireValid(
      args.getAll('state').length === 1 &&
        args.get('state') === a.oauth.state &&
        args.getAll('code').length + args.getAll('error').length === 1
    )
    this.attempt = undefined
    try {
      const code = args.get('code')
      if (!code) throw new Failure(409, 'consent_failed')
      if (a.owner) {
        const identity = await verifyOwner(this.client, code, a.oauth, this.owner)
        this.check()
        if (this.ownerEmail && this.ownerEmail !== identity.email) throw new Failure(409, 'wrong_owner')
        if (this.owner === undefined) this.firstOwner = identity
        return start(false)
      }
      const grant = await exchange(this.client, code, a.oauth)
      this.check()
      if (this.firstOwner &&
          (grant.sub !== this.firstOwner.sub || grant.email !== this.firstOwner.email))
        throw new Failure(409, 'wrong_account')
      await this.complete(grant, res)
    } catch (error) {
      this.end('failed', error instanceof Failure ? error.code : 'verification_failed')
      throw new Failure(409, 'sign_in_failed')
    }
  }

  private async complete(grant: Renewal['grant'], res: ServerResponse): Promise<void> {
    res.setTimeout(Math.max(1, this.expiresAt - Date.now()))
    const result = await renew(this.client, grant, AbortSignal.timeout(20_000))
    this.check()
    this.savedId = await this.save(result, () => this.check())
    this.end('done')
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
  }
}
