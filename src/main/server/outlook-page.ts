import { execFile } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { hostname, networkInterfaces } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { logo } from '../logo'
import type { Browser, Size } from './browser'
import { randomToken } from './store'

// The page that shows the browser of this server to the user. It gets pictures and sends clicks, keys and pasted text.
// The link has a secret that works once, so only the first tab can use it.

export const PAGE_PORT = 47180

// The private address of this server in Tailscale. Without it only this server itself can reach the page.
export const tailscale = (): string | undefined =>
  networkInterfaces().tailscale0?.find((a) => a.family === 'IPv4')?.address

async function magicDNS(): Promise<string | undefined> {
  try {
    const { stdout } = await promisify(execFile)('tailscale', ['status', '--json', '--peers=false'], {
      timeout: 2000
    })
    const { CurrentTailnet, Self } = JSON.parse(stdout)
    if (CurrentTailnet?.MagicDNSEnabled) return Self.DNSName.replace(/\.$/, '')
  } catch {
    // The service can use the Tailscale address even without the CLI.
  }
  return undefined
}

const same = (a: unknown, b?: string): boolean =>
  typeof a === 'string' &&
  b !== undefined &&
  a.length === b.length &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b))

const KEYS: Record<string, [code: number, text?: string]> = {
  Enter: [13, '\r'],
  Tab: [9],
  Backspace: [8],
  Delete: [46],
  Escape: [27],
  ArrowLeft: [37],
  ArrowUp: [38],
  ArrowRight: [39],
  ArrowDown: [40],
  Home: [36],
  End: [35],
  PageUp: [33],
  PageDown: [34]
}

// One action of the user. x and y are in the pixels of Microsoft's page.
interface Action {
  type: 'text' | 'key' | 'move' | 'wheel' | 'down' | 'up'
  text: string
  key: string
  ctrl?: boolean
  shift?: boolean
  x: number
  y: number
  delta: number
}

export class OutlookPage {
  private server?: Server
  private origin = ''
  private secret? = randomToken()
  private tab?: string
  private picture?: Buffer
  private number = 0
  private host = ''
  private message = ''
  private waiting = new Set<() => void>()
  private queue: Promise<void> = Promise.resolve()

  constructor(
    private browser: () => Browser | undefined,
    private note: (text: string) => void,
    private opened: () => void,
    private cancel: () => void
  ) {}

  async listen(): Promise<string> {
    const address = tailscale()
    this.server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (req, res) => {
      this.handle(req, res).catch(() => this.refuse(res, 400))
    })
    this.server.listen(PAGE_PORT, address ?? '127.0.0.1')
    await once(this.server, 'listening')
    const host = address ? (await magicDNS()) || address : '127.0.0.1'
    this.origin = `http://${host}:${PAGE_PORT}`
    return this.origin + '/#' + this.secret
  }

  show(jpeg: Buffer): void {
    if (this.message) return
    this.picture = jpeg
    this.number++
    this.wake()
  }

  at(host: string): void {
    this.host = host
    this.wake()
  }

  // The open tab gets this last message. Then the page closes.
  async end(message: string): Promise<void> {
    this.message = message
    this.picture = undefined
    this.secret = undefined
    this.wake()
    if (this.tab) await sleep(2000)
    this.server?.close()
    this.server?.closeAllConnections()
  }

  private wake(): void {
    for (const done of this.waiting) done()
    this.waiting.clear()
  }

  // why: only for the log.
  private refuse(res: ServerResponse, status: number, why?: string): void {
    if (why) this.note('the page refused ' + why)
    if (!res.headersSent) res.writeHead(status, { Connection: 'close' })
    res.end()
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if ('http://' + req.headers.host !== this.origin)
      return this.refuse(res, 403, 'another host name')
    if (req.method === 'GET') {
      // A browser also asks for an icon.
      if (req.url !== '/') return this.refuse(res, 404)
      const nonce = randomToken()
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
        'Cross-Origin-Opener-Policy': 'same-origin'
      })
      res.end(html(nonce))
      return
    }
    if (req.headers.origin !== this.origin) return this.refuse(res, 403, 'another website')
    let text = ''
    for await (const chunk of req) {
      text += chunk
      if (text.length > 65_536) return this.refuse(res, 413)
    }
    const body = JSON.parse(text)
    const reply = (value = {}): void => {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))
    }
    if (req.url === '/open') {
      if (!same(body.secret, this.secret)) return this.refuse(res, 403, 'a wrong link')
      if (this.tab) return this.refuse(res, 409, 'a second tab')
      this.tab = randomToken()
      this.note('the page was opened')
      this.opened()
      return reply({ tab: this.tab })
    }
    if (!same(req.headers['x-tab'], this.tab)) return this.refuse(res, 403)
    if (req.url === '/picture') return this.sendPicture(res, body)
    if (this.message) return this.refuse(res, 409)
    if (req.url === '/cancel') {
      reply()
      return this.cancel()
    }
    if (req.url === '/size') {
      await this.browser()?.resize(body as Size)
      return reply()
    }
    if (req.url !== '/input') return this.refuse(res, 404)
    const send = async (): Promise<void> => {
      for (const action of body as Action[]) await this.act(action)
    }
    this.queue = this.queue.then(send, send)
    await this.queue
    reply()
  }

  // Waits up to ten seconds for something new.
  private async sendPicture(
    res: ServerResponse,
    { after, host }: { after: number; host: string }
  ): Promise<void> {
    if (after >= this.number && host === this.host && !this.message)
      await new Promise<void>((done) => {
        this.waiting.add(done)
        const timer = setTimeout(done, 10_000)
        res.once('close', () => {
          clearTimeout(timer)
          done()
        })
      })
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'X-Number': this.number,
      'X-Host': this.host,
      'X-Message': encodeURIComponent(this.message)
    })
    res.end(after < this.number ? this.picture : undefined)
  }

  private async act({ type, x, y, ...action }: Action): Promise<unknown> {
    const browser = this.browser()
    if (!browser) return
    if (type === 'text') return browser.input('insertText', { text: action.text })
    if (type === 'key') {
      const all = action.ctrl && action.key === 'a'
      const [code, text] = all ? [65] : KEYS[action.key]
      const key = {
        key: action.key,
        windowsVirtualKeyCode: code,
        modifiers: (action.ctrl ? 2 : 0) | (action.shift ? 8 : 0)
      }
      await browser.input('dispatchKeyEvent', {
        type: text ? 'keyDown' : 'rawKeyDown',
        text,
        commands: all ? ['selectAll'] : undefined,
        ...key
      })
      return browser.input('dispatchKeyEvent', { type: 'keyUp', ...key })
    }
    const mouse = {
      move: { type: 'mouseMoved' },
      wheel: { type: 'mouseWheel', deltaX: 0, deltaY: action.delta },
      down: { type: 'mousePressed', button: 'left', clickCount: 1 },
      up: { type: 'mouseReleased', button: 'left', clickCount: 1 }
    }
    return browser.input('dispatchMouseEvent', { ...mouse[type], x, y })
  }
}

const script = `
const [view, keys, host, note, cancel] = ['view', 'keys', 'host', 'note', 'cancel'].map((id) => document.getElementById(id))
const secret = location.hash.slice(1)
let tab = sessionStorage.tab
let ended = false
history.replaceState(null, '', '/')
// A new link in this tab changes only the part after #, and then a browser does not load the page again.
addEventListener('hashchange', () => location.reload())
const post = (path, body) => fetch(path, {
  method: 'POST', redirect: 'error',
  headers: { 'Content-Type': 'application/json', ...(tab && { 'X-Tab': tab }) },
  body: JSON.stringify(body)
})
function stop(text) {
  ended = true
  document.body.className = 'end'
  view.hidden = cancel.hidden = keys.hidden = true
  sessionStorage.clear()
  host.textContent = ''
  note.textContent = text
}

// One request at a time keeps the order of the keys.
let queue = []
let sending = false
async function add(action) {
  if (action.type === 'move' && queue.at(-1)?.type === 'move') queue.pop()
  queue.push(action)
  if (sending) return
  sending = true
  while (queue.length && !ended) {
    const batch = queue
    queue = []
    await post('/input', batch).catch(() => {})
  }
  sending = false
}

// A real field takes the keys, so paste and the keyboard of a phone work. It always holds one space, for Backspace.
let composing = false
function ready() {
  keys.value = ' '
  keys.setSelectionRange(1, 1)
}
function take() {
  if (composing) return
  if (keys.value.length > 1) add({ type: 'text', text: keys.value.slice(1) })
  ready()
}
keys.addEventListener('focus', ready)
keys.addEventListener('input', take)
keys.addEventListener('compositionstart', () => { composing = true })
keys.addEventListener('compositionend', () => { composing = false; take() })
keys.addEventListener('beforeinput', (e) => {
  const key = { deleteContentBackward: 'Backspace', insertLineBreak: 'Enter' }[e.inputType]
  if (!key) return
  e.preventDefault()
  add({ type: 'key', key })
})
keys.addEventListener('paste', (e) => {
  e.preventDefault()
  add({ type: 'text', text: e.clipboardData.getData('text').replace(/[\\r\\n]+$/, '') })
})
const special = ${JSON.stringify(Object.keys(KEYS))}
keys.addEventListener('keydown', (e) => {
  const ctrl = e.ctrlKey || e.metaKey
  if (e.isComposing || !(special.includes(e.key) || (ctrl && e.key === 'a'))) return
  e.preventDefault()
  add({ type: 'key', key: e.key, shift: e.shiftKey, ctrl })
})

let scale = 1
const place = (e) => {
  const box = view.getBoundingClientRect()
  return { x: (e.clientX - box.x) * scale, y: (e.clientY - box.y) * scale }
}
function press(e) {
  // A phone keeps the last word until the field loses the focus. Send it before the click.
  if (composing) keys.blur()
  add({ type: 'move', ...place(e) })
  add({ type: 'down', ...place(e) })
}
// A finger scrolls the page or taps on it.
let finger
let scrolled
view.addEventListener('pointerdown', (e) => {
  e.preventDefault()
  scrolled = false
  finger = e.pointerType === 'mouse' ? undefined : e.clientY
  if (finger === undefined) press(e)
  keys.focus({ preventScroll: true })
})
view.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') return add({ type: 'move', ...place(e) })
  if (finger === undefined || (!scrolled && Math.abs(finger - e.clientY) < 8)) return
  scrolled = true
  add({ type: 'wheel', delta: (finger - e.clientY) * scale, ...place(e) })
  finger = e.clientY
})
view.addEventListener('pointerup', (e) => {
  if (finger !== undefined && !scrolled) press(e)
  if (!scrolled) add({ type: 'up', ...place(e) })
  finger = undefined
  keys.focus({ preventScroll: true })
})
view.addEventListener('wheel', (e) => {
  e.preventDefault()
  add({ type: 'wheel', delta: e.deltaY, ...place(e) })
}, { passive: false })
cancel.addEventListener('click', () => post('/cancel', {}))

const between = (min, value, max) => Math.round(Math.max(min, Math.min(max, value)))
let width
function size() {
  const next = between(320, document.documentElement.clientWidth, 960)
  if (next === width || ended) return
  width = next
  void post('/size', {
    width, height: between(560, innerHeight - 90, 1000), scale: between(1, Math.ceil(devicePixelRatio), 2),
    mobile: matchMedia('(pointer: coarse)').matches
  }).catch(() => {})
}
async function pictures() {
  let after = -1
  let shown = ''
  let lost = 0
  while (!ended) {
    let res
    try {
      res = await post('/picture', { after, host: shown })
      lost = 0
    } catch {
      if (++lost > 5) return stop('The connection to the server is lost. Start the command again.')
      note.textContent = 'The connection is lost. Trying again.'
      await new Promise((done) => setTimeout(done, 1000))
      continue
    }
    if (!res.ok) return stop('This sign-in has ended. Start the command again.')
    const message = decodeURIComponent(res.headers.get('x-message'))
    if (message) return stop(message)
    note.textContent = ''
    after = Number(res.headers.get('x-number'))
    shown = res.headers.get('x-host')
    const address = shown ? 'https://' + shown : 'Opening Microsoft'
    if (host.textContent !== address) host.textContent = address
    const data = await res.blob()
    if (!data.size) continue
    const image = await createImageBitmap(data)
    view.width = image.width
    view.height = image.height
    view.getContext('2d').drawImage(image, 0, 0)
    // A picture can have more pixels than the page.
    scale = width / view.getBoundingClientRect().width
  }
}
async function start() {
  if (!tab) {
    const res = await post('/open', { secret })
    if (!res.ok) return stop(res.status === 409
      ? 'This link is open in another tab. If that was not you, start the command again. That closes the other tab.'
      : 'This link has ended or is not complete. Start the command again.')
    sessionStorage.tab = tab = (await res.json()).tab
  }
  size()
  addEventListener('resize', size)
  keys.focus()
  await pictures()
}
start().catch(() => stop('This link has ended. Start the command again.'))
`

const html = (nonce: string): string => `<!doctype html><html lang="en">
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Busy Peasy · Outlook</title>
<style nonce="${nonce}">
body{margin:0 auto;max-width:960px;color:#242424;font:14px/1.4 system-ui;overflow-wrap:anywhere}
header{display:grid;grid-template-columns:1fr auto;align-items:center;padding:6px 12px;gap:0 12px;border-bottom:1px solid #ddd}
h1{font:inherit;color:#555;margin:0}
#host{font-weight:600;grid-column:1}
button{grid-column:2;grid-row:1/3;font:inherit;color:inherit;background:white;border:1px solid #999;border-radius:4px;padding:10px 12px}
#note{margin:0}
#note:not(:empty){padding:12px}
canvas{display:block;width:100%;touch-action:none}
textarea{position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;border:0;padding:0;font-size:16px}
[hidden],.end header,body:not(.end) .logo{display:none}
@media(max-width:440px){#host{grid-column:1/-1}button{grid-row:1}}
@media(min-width:700px){header{grid-template-columns:1fr auto auto}#host,button{grid-area:auto}}
.end{display:grid;place-items:center;min-height:100vh;max-width:none;background:#f6efe3;color:#2a1e16;font:18px/1.5 Georgia,serif}
.end main{max-width:28rem;padding:2rem}
.end #note{padding:1rem 0}
.logo{width:17rem;max-width:100%}
</style>
<header><h1>Busy Peasy · Outlook on ${hostname().replace(/[^\w.-]/g, '_')}</h1><span id="host" aria-live="polite">Opening Microsoft</span><button id="cancel">Cancel</button></header>
<main>${logo}<p id="note" role="status">Connecting.</p></main>
<textarea id="keys" aria-label="Keyboard for the page below" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
<canvas id="view" aria-label="Microsoft's page on your server"></canvas>
<script nonce="${nonce}">${script}</script></html>`
