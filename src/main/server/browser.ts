import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { inflateRawSync } from 'node:zlib'
import { log } from '../log'
import type { OutlookToken } from '../providers/outlook/client'
import { OUTLOOK_HOSTS } from '../providers/outlook/hosts'
import { parseOutlookToken } from '../providers/outlook/token'

// Outlook needs a real browser. This is Google's Chrome without a window, made for servers.
const VERSION = '159.0.8154.112'
const SHA256 = '698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802'
const NAME = 'chrome-headless-shell-linux64'
const OUTLOOK_URL = 'https://outlook.cloud.microsoft/calendar/'
export const LOGIN_HOSTS = new Set(['login.microsoftonline.com', 'login.microsoft.com', 'login.live.com'])
const TOKEN_HOSTS = new Set(['outlook.cloud.microsoft', 'outlook.office.com'])
// What a server without a desktop can miss.
const LIBRARIES =
  'libnss3 libnspr4 libglib2.0-0t64 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libdbus-1-3 libexpat1 ' +
  'libgbm1 libdrm2 libx11-6 libxau6 libxdmcp6 libbsd0 libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxi6 ' +
  'libxkbcommon0 libxrandr2 libxrender1 libasound2t64 libxcb-randr0 libsqlite3-0 fonts-liberation'

const run = promisify(execFile)
const folder = (): string => join(process.env.STATE_DIRECTORY!, 'browser', VERSION)
export const hasBrowser = (): boolean => existsSync(folder())

// A server often has no unzip. Reads the list at the end of the file and unpacks each entry.
function unzip(zip: Buffer, target: string): void {
  let end = zip.length - 22
  while (zip.readUInt32LE(end) !== 0x06054b50) end--
  let at = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const size = zip.readUInt32LE(at + 20)
    const nameSize = zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    const file = join(target, zip.toString('utf8', at + 46, at + 46 + nameSize))
    if (!file.endsWith('/')) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const data = zip.subarray(start, start + size)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, zip.readUInt16LE(at + 10) ? inflateRawSync(data) : data)
      if (zip.readUInt16LE(at + 40) & 0o111) chmodSync(file, 0o700)
    }
    at += 46 + nameSize + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
}

// Unpacks missing libraries next to the browser. This needs no administrator rights.
async function addLibraries(target: string): Promise<void> {
  const { stdout } = await run('ldd', [join(target, NAME, 'chrome-headless-shell')])
  if (!stdout.includes('not found') && existsSync('/usr/share/fonts/truetype')) return
  const packages = join(target, 'packages')
  mkdirSync(join(packages, 'lists/partial'), { recursive: true })
  const options = [
    '-qq',
    '-o',
    `Dir::State::lists=${packages}/lists`,
    '-o',
    'Dir::Cache=' + packages
  ]
  const apt = (task: string, names = ''): Promise<unknown> =>
    run('apt-get', [...options, task, ...names.split(' ').filter(Boolean)], { cwd: packages })
  // The package list of a new server is old, and the versions in it are gone. So this step gets its own list.
  // It can fail for one source of the server and still have what is needed.
  await apt('update').catch(() => {})
  // Older systems have the same libraries under names without t64.
  await apt('download', LIBRARIES)
    .catch(() => apt('download', LIBRARIES.replaceAll('t64', '')))
    .catch(() => {
      throw new Error('The libraries of the browser could not be downloaded')
    })
  for (const file of readdirSync(packages).filter((name) => name.endsWith('.deb')))
    await run('dpkg-deb', ['-x', join(packages, file), join(target, 'system')])
  rmSync(packages, { recursive: true })
  log('Browser: added the libraries this server does not have')
}

async function install(): Promise<void> {
  const start = Date.now()
  log(`Browser ${VERSION}: download started`)
  const reply = await fetch(
    `https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/linux64/${NAME}.zip`,
    { redirect: 'error', signal: AbortSignal.timeout(10 * 60_000) }
  )
  if (!reply.ok) throw new Error('Browser download HTTP ' + reply.status)
  const zip = Buffer.from(await reply.arrayBuffer())
  if (createHash('sha256').update(zip).digest('hex') !== SHA256)
    throw new Error('Wrong checksum of the browser')
  // Also removes the browser of an older release.
  const all = dirname(folder())
  rmSync(all, { recursive: true, force: true })
  mkdirSync(all, { mode: 0o700 })
  const target = mkdtempSync(join(all, 'new-'))
  unzip(zip, target)
  await addLibraries(target)
  renameSync(target, folder())
  log(`Browser ${VERSION}: ready in ${Math.round((Date.now() - start) / 1000)} s`)
}

let installing: Promise<void> | undefined
export async function installBrowser(): Promise<void> {
  if (hasBrowser()) return
  installing ??= install().finally(() => {
    installing = undefined
  })
  return installing
}

export type Cookie = Record<string, unknown>
export interface Size {
  width: number
  height: number
  scale?: number
  mobile?: boolean
}

// The fields of the browser's messages that are read here.
interface Message {
  id: number
  result: unknown
  error?: { message: string }
  method: string
  sessionId: string
  params: {
    request: { url: string; headers: Record<string, string> }
    targetInfo: { type: string; targetId: string }
    frame: { url: string; parentId?: string }
    sessionId: string
    requestId: string
    frameId: string
    data: string
  }
}

export interface Browser {
  // Ends with the reason when the browser has closed.
  gone: Promise<string>
  host(): string
  open(email?: string): Promise<void>
  input(method: string, params: object): Promise<unknown>
  resize(size: Size): Promise<unknown>
  cookies(): Promise<Cookie[]>
  close(): Promise<void>
}

// Starts the browser and talks to it over a private pipe. No debugging port is open for other programs.
export async function openBrowser(options: {
  cookies?: Cookie[]
  onToken(token: OutlookToken): void
  onFrame?(jpeg: Buffer): void
  onHost?(host: string): void
}): Promise<Browser> {
  await installBrowser()
  // In the runtime folder, which is in memory. The cookies never reach the disk without encryption.
  const home = mkdtempSync(join(process.env.RUNTIME_DIRECTORY!, 'browser-'))
  const system = join(folder(), 'system')
  writeFileSync(
    join(home, 'fonts.conf'),
    `<fontconfig><dir>/usr/share/fonts</dir><dir>${system}/usr/share/fonts</dir><cachedir>${home}/fonts</cachedir></fontconfig>`
  )
  const child = spawn(
    join(folder(), NAME, 'chrome-headless-shell'),
    [
      '--remote-debugging-pipe',
      '--user-data-dir=' + home,
      '--disable-gpu',
      '--disable-breakpad',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-first-run',
      '--lang=en-US',
      // Ubuntu gives a browser its sandbox only with a permission that an administrator installs.
      '--no-sandbox',
      'about:blank'
    ],
    {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      env: {
        HOME: home,
        LD_LIBRARY_PATH: `${system}/usr/lib/x86_64-linux-gnu:${system}/lib/x86_64-linux-gnu`,
        FONTCONFIG_FILE: join(home, 'fonts.conf')
      }
    }
  )
  const input = child.stdio[3] as Writable
  const output = child.stdio[4] as Readable
  let last = 0
  let closed = false
  const waiting = new Map<
    number,
    { method: string; resolve(value: unknown): void; reject(error: Error): void }
  >()
  const gone = new Promise<string>((done) => {
    child.once('close', (code, signal) => {
      closed = true
      for (const { reject } of waiting.values()) reject(new Error('The browser ended'))
      waiting.clear()
      rmSync(home, { recursive: true, force: true, maxRetries: 5 })
      done(`${signal ?? code}`)
    })
  })
  child.once('error', () => {})
  input.on('error', () => {})

  const send = <T>(method: string, params: object = {}, sessionId?: string): Promise<T> =>
    new Promise((resolve, reject) => {
      if (closed) return reject(new Error('The browser ended'))
      waiting.set(++last, { method, resolve: resolve as (value: unknown) => void, reject })
      input.write(JSON.stringify({ id: last, method, params, sessionId }) + '\0')
    })
  const quietly = (method: string, params: object, sessionId?: string): void => {
    send(method, params, sessionId).catch(() => {})
  }
  const close = async (): Promise<void> => {
    if (!closed) quietly('Browser.close', {})
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
    await gone
    clearTimeout(timer)
  }

  let host = ''
  let mainFrame = ''
  async function watch(sessionId: string): Promise<void> {
    // Never ask for the body of a request. A sign-in posts the password.
    const nothing = { maxPostDataSize: 0, maxTotalBufferSize: 0, maxResourceBufferSize: 0 }
    await send('Network.enable', nothing, sessionId)
    // A token can also come from a worker or a frame of the page.
    await send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
      sessionId
    )
  }
  function listen({ method, params, sessionId }: Message): void {
    if (method === 'Network.requestWillBeSent') {
      if (!TOKEN_HOSTS.has(URL.parse(params.request.url)?.hostname ?? '')) return
      const headers = Object.fromEntries(
        Object.entries(params.request.headers).map(([k, v]) => [k.toLowerCase(), v])
      )
      const token = parseOutlookToken(headers.authorization, headers['x-anchormailbox'], Date.now())
      if (token) options.onToken(token)
    } else if (method === 'Target.attachedToTarget') {
      // Without a session it is the page that is opened below.
      if (!sessionId) return
      const { type, targetId } = params.targetInfo
      // A page that asks for a second window gets none.
      if (type === 'page') return quietly('Target.closeTarget', { targetId })
      watch(params.sessionId)
        .catch(() => {})
        .finally(() => quietly('Runtime.runIfWaitingForDebugger', {}, params.sessionId))
    } else if (method === 'Fetch.requestPaused') {
      const { requestId, frameId } = params
      const to = URL.parse(params.request.url)
      if (frameId !== mainFrame || (to?.protocol === 'https:' && OUTLOOK_HOSTS.has(to.hostname)))
        return quietly('Fetch.continueRequest', { requestId }, sessionId)
      log('Browser: a link to another website was not opened: ' + (to?.hostname || 'no address'))
      // This reason keeps the page that was open. Others show an error page.
      quietly('Fetch.failRequest', { requestId, errorReason: 'Aborted' }, sessionId)
    } else if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      host = URL.parse(params.frame.url)?.hostname ?? ''
      options.onHost?.(host)
    } else if (method === 'Page.javascriptDialogOpening') {
      quietly('Page.handleJavaScriptDialog', { accept: true }, sessionId)
    } else if (method === 'Page.screencastFrame') {
      quietly('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId)
      options.onFrame?.(Buffer.from(params.data, 'base64'))
    }
  }
  let parts: Buffer[] = []
  output.on('data', (data: Buffer) => {
    let from = 0
    for (let at: number; (at = data.indexOf(0, from)) !== -1; from = at + 1) {
      const message = JSON.parse(
        Buffer.concat([...parts, data.subarray(from, at)]).toString()
      ) as Message
      parts = []
      const wait = waiting.get(message.id)
      if (!wait) {
        listen(message)
        continue
      }
      waiting.delete(message.id)
      if (message.error) wait.reject(new Error('Browser command failed: ' + wait.method))
      else wait.resolve(message.result)
    }
    parts.push(data.subarray(from))
  })

  try {
    // Such a context keeps its cookies in memory.
    const { browserContextId } = await send<{ browserContextId: string }>(
      'Target.createBrowserContext',
      { disposeOnDetach: true }
    )
    await send('Browser.setDownloadBehavior', { behavior: 'deny', browserContextId })
    if (options.cookies)
      await send('Storage.setCookies', { cookies: options.cookies, browserContextId })
    const { targetId } = await send<{ targetId: string }>('Target.createTarget', {
      url: 'about:blank',
      browserContextId
    })
    const { sessionId: page } = await send<{ sessionId: string }>('Target.attachToTarget', {
      targetId,
      flatten: true
    })
    await send('Page.enable', {}, page)
    const tree = await send<{ frameTree: { frame: { id: string } } }>('Page.getFrameTree', {}, page)
    mainFrame = tree.frameTree.frame.id
    await send('Fetch.enable', { patterns: [{ resourceType: 'Document' }] }, page)
    await watch(page)
    const resize = ({ width, height, scale = 1, mobile = false }: Size): Promise<unknown> =>
      send(
        'Emulation.setDeviceMetricsOverride',
        { width, height, deviceScaleFactor: scale, mobile },
        page
      )
    await resize({ width: 960, height: 640 })
    if (options.onFrame) await send('Page.startScreencast', { format: 'jpeg', quality: 75 }, page)
    return {
      gone,
      close,
      resize,
      host: () => host,
      async open(email) {
        if (email) {
          // Microsoft can show the username step after page load. Fill once so the user can clear it.
          const source = `if (window === top && location.protocol === 'https:' &&
              ${JSON.stringify([...LOGIN_HOSTS])}.includes(location.host)) {
            const timer = setInterval(() => {
              for (const input of document.querySelectorAll('input[name=loginfmt], input[type=email][autocomplete=username]')) {
                if (!['email', 'text'].includes(input.type) || input.disabled || input.readOnly ||
                    !input.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
                clearInterval(timer)
                if (input.value) return
                input.value = ${JSON.stringify(email)}
                input.dispatchEvent(new Event('input', { bubbles: true }))
                input.dispatchEvent(new Event('change', { bubbles: true }))
                return
              }
            }, 250)
          }`
          await send('Page.addScriptToEvaluateOnNewDocument', { source, worldName: 'busy-peasy' }, page)
        }
        const { errorText } = await send<{ errorText?: string }>(
          'Page.navigate',
          { url: OUTLOOK_URL },
          page
        )
        if (errorText) throw new Error(errorText)
      },
      input: (method, params) => send('Input.' + method, params, page),
      async cookies() {
        // Outlook can still set cookies right after its first request.
        await sleep(5000)
        return (await send<{ cookies: Cookie[] }>('Storage.getCookies', { browserContextId }))
          .cookies
      }
    }
  } catch (error) {
    await close()
    throw error
  }
}
