import { app, BrowserWindow, Menu, safeStorage, screen, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Account } from '../shared/api'
import { getAccount } from './db/accounts'
import type { Db } from './db/db'
import { cause, log, type SyncCount } from './log'
import { OutlookAuthError, type OutlookDeps, type OutlookToken } from './providers/outlook/client'
import { syncOutlookAccount } from './providers/outlook/sync'
import { parseOutlookToken } from './providers/outlook/token'
import { hardenOutlookSession, OUTLOOK_PARTITION } from './security'
import { SignInError } from './sign-in'
import { NeedsSignInError } from './sync/scheduler'

// Outlook on the web runs in its own session. We open it only to sign in or to get a fresh token,
// read the bearer token it sends, and close it. The token lives in memory only.
// Each Microsoft account has its own partition (cookie jar), so several accounts can stay signed in.

const OUTLOOK_URL = 'https://outlook.cloud.microsoft/calendar/'
const LOGIN_HOSTS = new Set(['login.microsoftonline.com', 'login.microsoft.com', 'login.live.com'])
const RENEW_TIMEOUT = 60_000
const RENEW_RETRY_TIMEOUT = 15_000
// Outlook renews its own token only when less than 5 minutes are left; before that it hands back the same one.
const RENEW_BEFORE = 4 * 60_000

// Latest token per partition.
const tokens = new Map<string, OutlookToken>()
const listeners = new Set<(partition: string, token: OutlookToken) => void>()
const captured = new Set<string>()

// What the user types in Microsoft's sign-in form. Saved encrypted in the account's secret, to fill it next time.
export interface OutlookPassword {
  login: string
  password: string
}

// The password typed in the sign-in window, per partition. Kept only until that sign-in ends.
const typed = new Map<string, OutlookPassword>()

// Electron uses world 999 for preloads. The fill script runs in its own world, out of reach of the page's scripts.
const FILL_WORLD = 1000

export function newOutlookPartition(): string {
  return `${OUTLOOK_PARTITION}-${randomUUID()}`
}

// Hardens the session and starts reading its tokens the first time it is used.
function outlookSession(partition: string): Electron.Session {
  const s = session.fromPartition(partition)
  if (!captured.has(partition)) {
    captured.add(partition)
    hardenOutlookSession(s)
    captureTokens(partition, s)
    capturePassword(partition, s)
  }
  return s
}

function outlookToken(partition: string): OutlookToken | null {
  const token = tokens.get(partition)
  return token && token.exp > Date.now() + 60_000 ? token : null
}

// Microsoft keeps the sign-in (ESTSAUTH) and Outlook's token cache key (msal.cache.encryption) in session
// cookies, which die when the app quits. Like a browser's "continue where you left off", we save them
// encrypted and put them back at startup, so a restart does not ask for password and MFA again.
const SESSION_COOKIE_HOSTS = new Set([...LOGIN_HOSTS, 'outlook.cloud.microsoft', 'outlook.office.com'])

// The first account keeps its old file name: "persist:outlook" -> outlook-session.bin.
function sessionCookieFile(partition: string): string {
  return join(app.getPath('userData'), `outlook-session${partition.slice(OUTLOOK_PARTITION.length)}.bin`)
}

export async function saveOutlookSessionCookies(partition: string): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return
  const cookies = (await outlookSession(partition).cookies.get({})).filter(
    (c) => c.session && SESSION_COOKIE_HOSTS.has((c.domain ?? '').replace(/^\./, ''))
  )
  const file = sessionCookieFile(partition)
  // Write then rename, so a crash mid-write never leaves a broken file.
  await writeFile(file + '.tmp', await safeStorage.encryptStringAsync(JSON.stringify(cookies)))
  await rename(file + '.tmp', file)
}

export async function restoreOutlookSessionCookies(partition: string): Promise<void> {
  let saved: Electron.Cookie[]
  try {
    const { result } = await safeStorage.decryptStringAsync(await readFile(sessionCookieFile(partition)))
    saved = JSON.parse(result) as Electron.Cookie[]
  } catch {
    return // No saved session yet, or it cannot be read: the user signs in again.
  }
  for (const c of saved) {
    const host = (c.domain ?? '').replace(/^\./, '')
    // No expirationDate: they stay session cookies.
    await outlookSession(partition)
      .cookies.set({
        url: `https://${host}${c.path ?? '/'}`,
        name: c.name,
        value: c.value,
        domain: c.hostOnly ? undefined : c.domain,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite
      })
      .catch(() => {})
  }
}

// Electron cannot delete a partition folder while its session is loaded. So folders nobody uses any more
// (a sign-in that was closed, a removed account) are deleted at the next start, before any session opens.
export async function removeUnusedPartitions(keep: string[]): Promise<void> {
  const home = app.getPath('userData')
  const dir = join(home, 'Partitions')
  const saved = new Set(keep.map(sessionCookieFile))
  for (const name of await readdir(home)) {
    if (
      /^outlook-session(?:-[a-f0-9-]+)?\.bin(?:\.tmp)?$/.test(name) &&
      !saved.has(join(home, name))
    ) {
      await rm(join(home, name), { force: true }).catch(() => {})
    }
  }
  const used = new Set(keep.map((partition) => partition.slice('persist:'.length)))
  for (const name of await readdir(dir).catch(() => [])) {
    if ((name === 'outlook' || name.startsWith('outlook-')) && !used.has(name)) {
      await rm(join(dir, name), { recursive: true, force: true })
    }
  }
}

export async function forgetOutlookSession(partition: string): Promise<void> {
  tokens.delete(partition)
  await Promise.all([
    rm(sessionCookieFile(partition), { force: true }),
    outlookSession(partition).clearData()
  ])
}

export async function readOutlookPassword(secret: Uint8Array): Promise<OutlookPassword | undefined> {
  try {
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(secret))
    return JSON.parse(result) as OutlookPassword
  } catch {
    return undefined // It cannot be read: the user types the password.
  }
}

export async function offerPassword(
  db: Db,
  id: number,
  partition: string,
  password: OutlookPassword,
  ask: (current: () => boolean) => Promise<boolean | null>
): Promise<void> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return
  if (!(await ask(() => getAccount(db, id)?.session === partition))) return
  const secret = await safeStorage.encryptStringAsync(JSON.stringify(password))
  db.prepare('UPDATE accounts SET secret = ? WHERE id = ? AND session = ?').run(
    secret,
    id,
    partition
  )
}

function captureTokens(partition: string, s: Electron.Session): void {
  const urls = ['https://outlook.cloud.microsoft/*', 'https://outlook.office.com/*']
  s.webRequest.onBeforeSendHeaders({ urls }, (details, callback) => {
    try {
      const headers = Object.fromEntries(Object.entries(details.requestHeaders).map(([k, v]) => [k.toLowerCase(), v]))
      const token = parseOutlookToken(headers['authorization'], headers['x-anchormailbox'], Date.now())
      const current = tokens.get(partition)
      if (token && (!current || token.exp > current.exp || token.upn !== current.upn)) {
        tokens.set(partition, token)
        for (const listener of listeners) listener(partition, token)
      }
    } catch {
      // Never break Outlook's own requests.
    }
    callback({})
  })
}

// Microsoft's sign-in form posts the email in "loginfmt" (or "login") and the password in "passwd".
function capturePassword(partition: string, s: Electron.Session): void {
  const urls = [...LOGIN_HOSTS].map((host) => `https://${host}/*`)
  s.webRequest.onBeforeRequest({ urls }, (details, callback) => {
    try {
      const body = details.method === 'POST' ? details.uploadData?.[0]?.bytes : undefined
      if (body) {
        const form = new URLSearchParams(body.toString())
        const login = form.get('loginfmt') || form.get('login')
        const password = form.get('passwd')
        if (login && password) typed.set(partition, { login, password })
      }
    } catch {
      // Never break Microsoft's own requests.
    }
    callback({})
  })
}

// Fills each visible, empty email and password field once. Microsoft shows the password step without a page load,
// so the script keeps looking. The input events let the page see the value. The user still clicks Sign in.
function fillScript({ login, password }: OutlookPassword): string {
  return `(() => {
    const done = new WeakSet()
    const fill = (selector, value) => {
      for (const input of document.querySelectorAll(selector)) {
        if (done.has(input) || input.value || input.offsetParent === null) continue
        done.add(input)
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }
    }
    setInterval(() => {
      fill('input[type=email], input[name=loginfmt]', ${JSON.stringify(login)})
      fill('input[type=password]', ${JSON.stringify(password)})
    }, 500)
  })()`
}

// The interactive child is movable. Hidden renewal windows never have a parent.
let questionOpen = false

export function showOutlookWindow(parent: BrowserWindow, asking: boolean): void {
  questionOpen = asking
  for (const child of parent.getChildWindows()) {
    if (asking) child.hide()
    else showChild(parent, child)
  }
}

function showChild(parent: BrowserWindow, child: BrowserWindow): void {
  if (questionOpen || !parent.isVisible() || parent.isMinimized()) return
  const bounds = parent.getBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  const width = Math.min(600, bounds.width - 240, area.width)
  const height = Math.min(720, bounds.height, area.height)
  const x = Math.round(bounds.x + (bounds.width - width) / 2)
  const y = Math.round(bounds.y + (bounds.height - height) / 2)
  const target = {
    width,
    height,
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height))
  }
  child.setBounds(target)
  // Windows can resize the child as it crosses to a display with a different scale.
  const actual = child.getBounds()
  if (Math.abs(actual.width - width) > 2 || Math.abs(actual.height - height) > 2) {
    child.setBounds(target)
  }
  child.show()
  child.focus()
}

export async function signInOutlook(
  partition: string,
  parent: BrowserWindow,
  signal: AbortSignal,
  saved?: OutlookPassword
): Promise<{ email: string; password?: OutlookPassword }> {
  try {
    signal.throwIfAborted()
    const token = await openOutlook(partition, { parent, signal, fill: saved, accept: () => true })
    return { email: token.upn, password: typed.get(partition) }
  } finally {
    typed.delete(partition)
  }
}

export function syncOutlook(db: Db, account: Account): Promise<SyncCount> {
  return withOutlook(db, account, async (deps, partition) => {
    const count = await syncOutlookAccount({ ...deps, db, now: Date.now }, account.id)
    // Microsoft rotates its cookies, so keep the saved copy fresh. Also covers a crash or a reboot.
    await saveOutlookSessionCookies(partition)
    return count
  })
}

// Runs fn with a fresh token for the account. A rejected token is renewed once and fn runs again.
export async function withOutlook<T>(
  db: Db,
  account: Pick<Account, 'id' | 'email'>,
  fn: (deps: OutlookDeps, partition: string) => Promise<T>
): Promise<T> {
  const partition = getAccount(db, account.id)?.session
  if (!partition) throw new NeedsSignInError('Microsoft sign-in needed')
  const s = outlookSession(partition)
  const deps: OutlookDeps = {
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fetch: s.fetch.bind(s) as typeof fetch,
    getToken: () => outlookToken(partition)
  }
  const current = tokens.get(partition)
  if (!current || current.exp - Date.now() < RENEW_BEFORE) await renewOutlookToken(partition, account)
  try {
    return await fn(deps, partition)
  } catch (error) {
    if (!(error instanceof OutlookAuthError)) throw error
    log(`Renewal ${account.email}: Outlook refused the current token. Asking for a new one`)
    tokens.delete(partition)
    await renewOutlookToken(partition, account)
    return await fn(deps, partition)
  }
}

class OutlookRenewalTimeout extends Error {}

// Keep the last timeout and its outcome for each account, even after sync recovers.
function logRenewal(accountId: number, at: string, outcome: string): Promise<void> {
  return writeFile(join(app.getPath('userData'), `outlook-renewal-${accountId}.log`), `${at} ${outcome}\n`).catch(() => {})
}

// Loads Outlook hidden and waits for a newer token. Call it late (see RENEW_BEFORE).
async function renewOutlookToken(partition: string, account: Pick<Account, 'id' | 'email'>): Promise<OutlookToken> {
  const old = tokens.get(partition)
  const load = (timeout: number): Promise<OutlookToken> =>
    openOutlook(partition, {
      timeout,
      accept: (token) => token.upn === account.email && (!old || token.exp > old.exp)
    }).then((token) => {
      log(
        `Renewal ${account.email}: ok, token lasts ${Math.round((token.exp - Date.now()) / 1000)} s`
      )
      return token
    })
  try {
    return await load(RENEW_TIMEOUT)
  } catch (error) {
    const at = new Date().toISOString()
    log(
      `Renewal ${account.email}: failed: ${cause(error)}${error instanceof OutlookRenewalTimeout ? '. Trying once more' : ''}`
    )
    if (error instanceof NeedsSignInError) {
      await logRenewal(account.id, at, 'Timed out on the Microsoft sign-in page')
      throw error
    }
    if (!(error instanceof OutlookRenewalTimeout)) throw error

    // Keep this retry short so the other accounts can sync soon.
    try {
      const token = await load(RENEW_RETRY_TIMEOUT)
      await logRenewal(account.id, at, 'Outlook timed out. Retry renewed access')
      return token
    } catch (retryError) {
      log(`Renewal ${account.email}: failed: ${cause(retryError)}`)
      await logRenewal(
        account.id,
        at,
        retryError instanceof NeedsSignInError
          ? 'Outlook timed out. Retry timed out on the Microsoft sign-in page'
          : 'Outlook timed out. Retry did not renew access'
      )
      throw retryError
    }
  }
}

function openOutlook(
  partition: string,
  options: {
    parent?: BrowserWindow
    signal?: AbortSignal
    timeout?: number
    fill?: OutlookPassword
    accept(token: OutlookToken): boolean
  }
): Promise<OutlookToken> {
  return new Promise((resolve, reject) => {
    // Before the window exists, so its web contents get the Outlook rules.
    outlookSession(partition)
    const window = new BrowserWindow({
      width: 1100,
      height: 800,
      parent: options.parent,
      show: false,
      title: 'Sign in to Microsoft 365 - Busy Peasy',
      autoHideMenuBar: true,
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        // Outlook must run its sign-in code while hidden.
        backgroundThrottling: false
      }
    })
    // Keep our title: the user should know this window belongs to the app.
    window.on('page-title-updated', (event) => event.preventDefault())
    // Electron has no right-click menu by default. Offer the edit actions, e.g. to paste a password.
    window.webContents.on('context-menu', (_, params) => {
      const { canCut, canCopy, canPaste, canSelectAll } = params.editFlags
      Menu.buildFromTemplate([
        { role: 'cut', enabled: canCut },
        { role: 'copy', enabled: canCopy },
        { role: 'paste', enabled: canPaste },
        { type: 'separator' },
        { role: 'selectAll', enabled: canSelectAll }
      ]).popup({ window })
    })
    const fill = options.fill
    if (fill) {
      window.webContents.on('dom-ready', () => {
        const host = URL.parse(window.webContents.getURL())?.hostname ?? ''
        if (!LOGIN_HOSTS.has(host)) return
        void window.webContents.executeJavaScriptInIsolatedWorld(FILL_WORLD, [{ code: fillScript(fill) }]).catch(() => {})
      })
    }
    const { parent, signal } = options
    const hide = (): void => window.hide()
    const show = (): void => showChild(parent!, window)
    const cancel = (): void => finish(new DOMException('Sign-in closed', 'AbortError'))

    let timer: NodeJS.Timeout | undefined
    let done = false
    const finish = (error: Error | null, token?: OutlookToken): void => {
      if (done) return
      done = true
      listeners.delete(onToken)
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
      parent?.off('hide', hide)
      parent?.off('show', show)
      parent?.off('restore', show)
      if (!window.isDestroyed()) {
        const focused = window.isFocused()
        window.destroy()
        if (focused) parent?.focus()
      }
      if (error) reject(error)
      else resolve(token!)
    }
    const onToken = (from: string, token: OutlookToken): void => {
      if (from === partition && options.accept(token)) finish(null, token)
    }
    listeners.add(onToken)
    window.on('closed', cancel)
    if (parent) {
      // A pending navigation can fail between close and closed.
      window.on('close', cancel)
      signal!.addEventListener('abort', cancel)
      parent.on('hide', hide)
      parent.on('show', show)
      parent.on('restore', show)
      window.webContents.on('did-fail-load', (_, code, reason, _url, mainFrame) => {
        if (mainFrame && code !== -3) finish(new Error(reason))
      })
      window.webContents.on('render-process-gone', (_, details) => {
        finish(new SignInError(undefined, `Microsoft window ${details.reason}`))
      })
      show()
    }
    if (options.timeout) {
      timer = setTimeout(() => {
        const host = URL.parse(window.webContents.getURL())?.hostname ?? ''
        // A redirect can still be loading when the timer runs.
        finish(
          LOGIN_HOSTS.has(host) && !window.webContents.isLoadingMainFrame()
            ? new NeedsSignInError('Microsoft sign-in needed')
            : new OutlookRenewalTimeout('Outlook did not respond')
        )
      }, options.timeout)
    }
    void window.loadURL(OUTLOOK_URL).catch((error) => {
      if (parent && error.code !== 'ERR_ABORTED') finish(error)
    })
  })
}
