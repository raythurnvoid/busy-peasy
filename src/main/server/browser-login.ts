import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { cause, emailMatch, log, loginId } from '../log'
import { GoogleAuthError } from '../providers/google/client'
import { begin, exchange, lifetime, renew, type OAuthClient, type Renewal } from './google'
import { explain, Failure, randomToken, requireValid } from './store'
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
  message?: string
  expiresAt: number
  link?: string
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
let problem
function show(title, text) {
  document.querySelector('h1').textContent = title
  message.textContent = text
}
async function send(path, data) {
  problem = 'Busy Peasy does not answer. The link has expired or the command has stopped. Start again for a new link.'
  const response = await fetch(path, {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify(data), redirect: 'error'
  })
  const body = await response.json()
  problem = body.message
  if (!response.ok) throw Error()
  if (body.url) location.replace(body.url)
  else {
    sessionStorage.removeItem('login')
    show('Calendar saved', 'You can close this tab.')
  }
}
function failed() {
  show('Sign-in did not finish', problem || 'Start again for a new link.')
}
async function run() {
  if (location.pathname === '/callback') {
    const reply = location.search
    history.replaceState(null, '', '/callback')
    const { path, tab } = JSON.parse(sessionStorage.getItem('login'))
    message.textContent = 'Checking the calendar account and testing access.'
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

function page(res: ServerResponse, title: string, message: string, code = script): void {
  const nonce = randomToken()
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
    'Cross-Origin-Opener-Policy': code === hostedScript ? 'same-origin-allow-popups' : 'same-origin'
  })
  res.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Busy Peasy · Google</title>
<style nonce="${nonce}">body{margin:0;display:grid;place-items:center;min-height:100vh;background:#f6efe3;color:#2a1e16;font:18px/1.5 Georgia,serif}main{max-width:28rem;padding:2rem}strong{color:#985022;letter-spacing:.13em;font-size:.8rem}h1{font-size:1.75rem;line-height:1.2}button{background:#713e21;color:white;font:inherit;border:0;border-radius:.5rem;padding:.7rem 1.2rem;cursor:pointer}</style>
<main><strong>BUSY PEASY</strong><h1>${title}</h1><p>${message}</p><button hidden>Sign in with Google</button></main>
<script nonce="${nonce}">${code}</script>`)
}

export function rejectLogin(res: ServerResponse, error: unknown): void {
  const failure = error instanceof Failure ? error : new Failure(400, 'invalid_request')
  res
    .writeHead(failure.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ error: failure.code, message: explain(failure.code) }))
}

export class BrowserLogin {
  readonly finished = new AbortController()
  readonly requestId = randomToken()
  readonly browserId: string
  readonly expiresAt = Date.now() + 10 * 60_000
  status: LoginState['status'] = 'waiting'
  error?: string
  message?: string
  savedId?: number
  firstSync?: AbortSignal
  // Only in the log. Never part of a link or a reply.
  logId = loginId()
  private step = 'browser sign-in'
  private opened = false
  private email?: string
  private server?: Server
  // Without a tab the link goes straight to Google.
  private attempt?: { oauth: ReturnType<typeof begin>; tab?: string; source?: string }
  private isDirect = false
  private hosted?: { request: ReturnType<typeof prepare>; tab: string; source: string }
  private timer = setTimeout(() => this.end('expired'), 10 * 60_000).unref()

  constructor(
    readonly target: Target,
    readonly destination: string,
    private origin: string,
    private client: OAuthClient,
    private allowed: () => boolean,
    private save: (result: Renewal, check: () => void) => Promise<number | undefined>
  ) {
    // Older Windows relays expect the same ID. The desktop gives its clients another request ID.
    this.browserId = client.windows && origin ? this.requestId : randomToken()
  }

  note(text: string): void {
    log(`Login ${this.logId}: ${text}`)
  }

  // email: the account this login is for, if it is known.
  started(how: string, email?: string): void {
    this.email = email
    const account = this.target.accountId ? `account #${this.target.accountId}` : 'new account'
    this.note(`started with ${how}, ${account}${email ? ' ' + email : ''}`)
  }

  // A wrong address. The login waits for the right one.
  refuse(status: number, code: string): Failure {
    if (this.active) this.note(`address refused: ${code}. The login stays open`)
    return new Failure(status, code)
  }

  async listen(forward?: { port: number; path: string }): Promise<void> {
    const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (req, res) => {
      res.setHeader('Connection', 'close')
      const { host } = new URL(this.origin)
      if (req.headers.host !== host || req.headersDistinct.host?.length !== 1) {
        // A browser also asks for an icon.
        if (req.url !== '/favicon.ico')
          this.note(`a browser was refused, it did not use ${host}. The login stays open`)
        return rejectLogin(res, new Failure(403, 'forbidden'))
      }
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
      this.note(`link ready on port ${port}, open until ${new Date(this.expiresAt).toISOString()}`)
    } catch (error) {
      this.end('failed', 'callback_unavailable', undefined, cause(error))
      throw new Failure(503, 'callback_unavailable')
    }
  }

  // Google sends the browser to this address. On another computer that page does not load.
  async direct(email: string): Promise<string> {
    this.isDirect = true
    await this.listen()
    const oauth = begin(this.client, this.origin + '/callback', email)
    this.attempt = { oauth }
    this.status = 'open'
    return oauth.url
  }

  // The pasted address, or the callback of a browser on this computer. The first one wins.
  async reply(args: URLSearchParams, redirect?: string): Promise<void> {
    this.check()
    const a = this.attempt
    if (!a) throw this.refuse(409, 'busy_address')
    const code = args.get('code')
    if (
      args.getAll('state').length !== 1 ||
      !args.get('state') ||
      args.getAll('code').length + args.getAll('error').length !== 1 ||
      !(code || args.get('error'))
    )
      throw this.refuse(400, 'cut_address')
    if (args.get('state') !== a.oauth.state || (redirect && redirect !== a.oauth.redirect))
      throw this.refuse(400, 'old_address')
    this.attempt = undefined
    this.note('Google replied with ' + (code ? 'a code' : 'an error'))
    try {
      // Only Google's own words for it, such as access_denied.
      if (!code) throw new Failure(409, 'consent_failed', undefined, { cause: args.get('error') })
      this.step = 'code exchange'
      const grant = await exchange(this.client, code, a.oauth).catch((error) => {
        // A cut-off code. The whole address can still follow.
        if (this.isDirect && this.active && error instanceof GoogleAuthError) {
          this.attempt = a
          this.step = 'browser sign-in'
          this.note(`code exchange failed: ${cause(error)}. The login stays open`)
        }
        throw error
      })
      this.check()
      await this.complete(grant)
    } catch (error) {
      if (this.attempt) throw new Failure(409, 'refused_address')
      if (error instanceof Failure) this.end('failed', error.code, error.message, cause(error))
      else this.end('failed', 'verification_failed', undefined, cause(error))
      throw new Failure(409, this.error ?? this.status, this.message)
    }
  }

  get active(): boolean {
    return this.status === 'waiting' || this.status === 'open'
  }

  check(): void {
    if (Date.now() >= this.expiresAt) this.end('expired')
    if (!this.allowed()) this.cancel('the caller has no access any more')
    if (!this.active) throw new Failure(409, 'stale_request')
  }

  cancel(why: string): void {
    this.end('cancelled', undefined, undefined, why)
  }

  // What the login still waited for. Only for the log.
  private missing(): string | undefined {
    if (this.step !== 'browser sign-in') return undefined
    if (this.isDirect) return 'no valid address was pasted'
    if (this.status === 'open') return 'no reply from Google arrived'
    if (this.opened) return 'nobody clicked Sign in with Google'
    return 'no browser opened the link' + (this.target.via === 'ssh' ? ' through SSH' : '')
  }

  // why: only for the log.
  end(
    status: 'done' | 'cancelled' | 'failed' | 'expired',
    error?: string,
    message?: string,
    why = error
  ): void {
    if (!this.active) return
    if (status !== 'done') {
      const reasons = [why, status !== 'failed' && this.missing()].filter(Boolean).join(', and ')
      this.note(`${status} at ${this.step}${reasons && ': ' + reasons}`)
    }
    this.status = status
    this.finished.abort()
    this.error = error
    this.message = message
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
      message: this.error && explain(this.error),
      expiresAt: this.expiresAt,
      ...(this.status === 'waiting' && { link: this.origin + '/signin/' + this.browserId })
    }
  }

  async handle(req: IncomingMessage, res: ServerResponse, source: string): Promise<void> {
    this.check()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (this.server && req.method === 'GET' && req.url?.startsWith('/callback?')) {
      if (!this.isDirect) {
        this.note('the browser came back from Google')
        return page(res, 'Checking Google’s reply', 'Keep this tab open.')
      }
      res.setTimeout(Math.max(1, this.expiresAt - Date.now()))
      try {
        await this.reply(new URLSearchParams(req.url.slice('/callback?'.length)))
        return page(res, 'Calendar saved', 'You can close this tab.', '')
      } catch (error) {
        return page(res, 'Sign-in did not finish', (error as Error).message, '')
      }
    }
    requireValid(req.url === '/signin/' + this.browserId)
    if (req.method === 'GET') {
      const action = this.target.accountId
        ? 'Reconnect account ' + this.target.accountId
        : 'Add Google Calendar'
      const access = this.client.windows
        ? 'Read and edit events. Clients with Full access can change this calendar.'
        : 'Read calendars and events. All approved readers on this server can see this calendar.'
      requireValid(/^[A-Za-z0-9 ._-]{1,48}$/.test(this.destination))
      if (!this.opened) this.note('the browser opened the link')
      this.opened = true
      return page(
        res,
        action + ' on ' + this.destination,
        access + ' Choose the Google account for this calendar and tick every box Google shows. Only proceed if you requested this change.',
        this.server ? script : hostedScript
      )
    }
    requireValid(header(req, 'origin') === this.origin)
    const { tab, reply, receipt, error } = await json(req)
    this.check()
    requireValid(typeof tab === 'string' && /^[0-9a-f-]{36}$/.test(tab))
    res.setTimeout(Math.max(1, this.expiresAt - Date.now()))
    if (!this.server) {
      requireValid(reply === undefined)
      if (this.status === 'waiting') {
        requireValid(receipt === undefined && error === undefined)
        const request = prepare(this.origin, this.target.via, this.target.accountId, !!this.client.windows)
        this.hosted = { request, tab, source }
        this.status = 'open'
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(request.expected))
        return
      }
      const a = this.hosted
      requireValid(a && tab === a.tab && source === a.source && (typeof receipt === 'string' || typeof error === 'string'))
      this.hosted = undefined
      try {
        if (error) throw new Failure(409, 'consent_failed')
        const grant = await exchangeHosted(a.request, String(receipt))
        this.check()
        await this.complete(grant)
      } catch (e) {
        this.end('failed', e instanceof Failure ? e.code : 'verification_failed')
        throw new Failure(409, 'sign_in_failed')
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
      return
    }
    if (reply === undefined) {
      this.sameTab(this.status === 'waiting')
      const oauth = begin(this.client, this.origin + '/callback')
      this.attempt = { oauth, tab, source }
      this.status = 'open'
      this.note('the browser went to Google')
      res
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ url: oauth.url }))
      return
    }
    const a = this.attempt
    this.sameTab(a && tab === a.tab)
    requireValid(source === a.source && typeof reply === 'string')
    await this.reply(new URLSearchParams(reply))
    res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
  }

  // The tab that went to Google must also finish the login.
  private sameTab(same: unknown): asserts same {
    if (!same) this.note('another browser tab was refused. The login stays open')
    requireValid(same)
  }

  private async complete(grant: Renewal['grant']): Promise<void> {
    this.note(
      `code exchange ok, Google account ${grant.email}${emailMatch(grant.email, this.email)}`
    )
    this.step = 'trial renewal'
    const result = await renew(this.client, grant, AbortSignal.timeout(20_000))
    this.check()
    this.note('trial renewal ok, ' + lifetime(result.access))
    this.step = 'save'
    this.savedId = await this.save(result, () => this.check())
    if (this.savedId) this.note(`saved account #${this.savedId} ${grant.email}`)
    this.end('done')
  }
}
