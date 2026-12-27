import { EventEmitter } from 'node:events'
import { readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { upsertAccount } from './db/accounts'
import { openDb, type Db } from './db/db'
import { watchLog } from './log-lines'
import {
  newOutlookPartition,
  removeUnusedPartitions,
  showOutlookWindow,
  signInOutlook,
  withOutlook
} from './outlook-session'
import { OutlookAuthError, type OutlookDeps } from './providers/outlook/client'
import { OWA_APP_ID } from './providers/outlook/token'
import { NeedsSignInError } from './sync/scheduler'

const beforeSend = vi.hoisted(() => vi.fn())
vi.mock('node:fs/promises', () => ({
  writeFile: vi.fn().mockResolvedValue(undefined),
  readdir: vi.fn(),
  rm: vi.fn().mockResolvedValue(undefined)
}))
vi.mock('./security', () => ({
  hardenOutlookSession: vi.fn(),
  OUTLOOK_PARTITION: 'persist:outlook'
}))
vi.mock('electron', () => ({
  app: { getPath: () => 'dev-data' },
  screen: { getDisplayMatching: () => ({ workArea: { x: 1200, y: 0, width: 1440, height: 900 } }) },
  BrowserWindow: vi.fn(function (options: Electron.BrowserWindowConstructorOptions) {
    return new FakeWindow(options)
  }),
  session: {
    fromPartition: () => ({
      fetch: vi.fn(),
      webRequest: { onBeforeSendHeaders: beforeSend, onBeforeRequest: vi.fn() }
    })
  }
}))

const windows: FakeWindow[] = []
class FakeWindow extends EventEmitter {
  url = 'https://outlook.cloud.microsoft/calendar/'
  destroyed = false
  webContents = Object.assign(new EventEmitter(), {
    getURL: () => this.url,
    isLoadingMainFrame: vi.fn(() => false)
  })
  loadURL = vi.fn().mockResolvedValue(undefined)
  show = vi.fn()
  focus = vi.fn()
  isFocused = vi.fn(() => false)
  hide = vi.fn()
  setBounds = vi.fn()
  getBounds = vi.fn(() => this.setBounds.mock.lastCall![0])

  constructor(readonly options: Electron.BrowserWindowConstructorOptions) {
    super()
    windows.push(this)
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  destroy(): void {
    this.destroyed = true
    this.emit('closed')
  }
}

const email = 'me@example.com'

describe('interactive Outlook', () => {
  const parent = Object.assign(new EventEmitter(), {
    focus: vi.fn(),
    getBounds: () => ({ x: 1200, y: 0, width: 1200, height: 800 }),
    isVisible: () => true,
    isMinimized: () => false,
    getChildWindows: () => windows
  }) as unknown as Electron.BrowserWindow

  it('parents and centers sign-in, hides with main and returns after a question', async () => {
    windows.length = 0
    const result = signInOutlook(newOutlookPartition(), parent, new AbortController().signal)
    const w = windows[0]
    expect(w.options.parent).toBe(parent)
    expect(w.setBounds).toHaveBeenCalledWith({ x: 1500, y: 40, width: 600, height: 720 })
    parent.emit('hide')
    expect(w.hide).toHaveBeenCalledOnce()
    parent.emit('show')
    expect(w.focus).toHaveBeenCalledTimes(2)
    showOutlookWindow(parent, true)
    parent.emit('restore')
    expect(w.focus).toHaveBeenCalledTimes(2)
    showOutlookWindow(parent, false)
    expect(w.focus).toHaveBeenCalledTimes(3)
    w.destroy()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    expect(parent.listenerCount('show')).toBe(0)
  })

  it('corrects the size if Windows rescales the child on another display', async () => {
    const result = signInOutlook(newOutlookPartition(), parent, new AbortController().signal)
    const w = windows.at(-1)!
    w.getBounds.mockReturnValueOnce({ width: 900, height: 1080 })
    parent.emit('restore')
    expect(w.setBounds).toHaveBeenCalledTimes(3)
    expect(w.getBounds()).toEqual({ x: 1500, y: 40, width: 600, height: 720 })
    w.destroy()
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('returns focus to main only when the sign-in window had it', async () => {
    for (const focused of [false, true]) {
      vi.mocked(parent.focus).mockClear()
      const result = signInOutlook(newOutlookPartition(), parent, new AbortController().signal)
      const w = windows.at(-1)!
      w.isFocused.mockReturnValue(focused)
      w.emit('close')
      w.destroy()
      await expect(result).rejects.toMatchObject({ name: 'AbortError' })
      expect(parent.focus).toHaveBeenCalledTimes(focused ? 1 : 0)
    }
  })

  it('cancels on close before the pending navigation fails', async () => {
    const result = signInOutlook(newOutlookPartition(), parent, new AbortController().signal)
    const w = windows.at(-1)!
    w.emit('close')
    w.webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', '', true)
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('ends a failed main frame load but ignores a subframe', async () => {
    const result = signInOutlook(newOutlookPartition(), parent, new AbortController().signal)
    const w = windows.at(-1)!
    w.webContents.emit('did-fail-load', {}, -2, 'offline', '', false)
    expect(w.destroyed).toBe(false)
    w.webContents.emit('did-fail-load', {}, -2, 'offline', '', true)
    await expect(result).rejects.toThrow('offline')
    expect(w.destroyed).toBe(true)
  })

  it('never opens a shared session when the saved reference is empty', async () => {
    const db = openDb(':memory:')
    const id = upsertAccount(db, 'outlook', email, null, 0)
    windows.length = 0
    await expect(withOutlook(db, { id, email }, vi.fn())).rejects.toThrow(NeedsSignInError)
    expect(windows).toHaveLength(0)
  })

  it('removes abandoned Outlook directories and saved files at startup only', async () => {
    vi.mocked(readdir)
      .mockResolvedValueOnce([
        'outlook-session.bin',
        'outlook-session-ab.bin',
        'outlook-session-ab.bin.tmp',
        'other'
      ] as never)
      .mockResolvedValueOnce(['outlook', 'outlook-ab', 'other'] as never)
    await removeUnusedPartitions(['persist:outlook'])
    expect(vi.mocked(rm).mock.calls.map(([file]) => file)).toEqual([
      join('dev-data', 'outlook-session-ab.bin'),
      join('dev-data', 'outlook-session-ab.bin.tmp'),
      join('dev-data', 'Partitions', 'outlook-ab')
    ])
  })
})

function setup(): { db: Db; partition: string; account: { id: number; email: string } } {
  const db = openDb(':memory:')
  const partition = newOutlookPartition()
  const id = upsertAccount(db, 'outlook', email, null, Date.now(), partition)
  return { db, partition, account: { id, email } }
}

function sendToken(): void {
  const payload = Buffer.from(
    JSON.stringify({
      aud: 'https://outlook.office.com',
      appid: OWA_APP_ID,
      tid: 'tenant',
      exp: Date.now() / 1000 + 3600,
      scp: 'Calendars.ReadWrite',
      upn: email
    })
  ).toString('base64url')
  beforeSend.mock.lastCall![1](
    { requestHeaders: { Authorization: `Bearer header.${payload}.signature` } },
    vi.fn()
  )
}

describe('Outlook renewal', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    windows.length = 0
  })

  afterEach(() => vi.useRealTimers())

  it('renews in the same session after an unclear timeout and records the recovery', async () => {
    const lines = watchLog()
    const { db, partition, account } = setup()
    const run = vi.fn(async (deps: OutlookDeps) => deps.getToken()?.upn)
    const renewing = withOutlook(db, account, run)
    const result = expect(renewing).resolves.toBe(email)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(windows.map((window) => window.options.webPreferences?.partition)).toEqual([
      partition,
      partition
    ])
    expect(windows[0].destroyed).toBe(true)
    expect(run).not.toHaveBeenCalled()
    sendToken()
    await result
    expect(run).toHaveBeenCalledTimes(1)
    expect(writeFile).toHaveBeenCalledWith(
      expect.stringMatching(/outlook-renewal-1\.log$/),
      expect.stringMatching(/^\d{4}-.*Z Outlook timed out\. Retry renewed access\n$/)
    )
    expect(lines()).toEqual([
      `Renewal ${email}: failed: Outlook did not respond. Trying once more`,
      `Renewal ${email}: ok, token lasts 3600 s`
    ])
  })

  it('retries when the Microsoft sign-in page is still loading at timeout', async () => {
    const { db, account } = setup()
    const run = vi.fn(async () => 'synced')
    const result = withOutlook(db, account, run).catch((error: Error) => error.message)
    windows[0].url = 'https://login.microsoftonline.com/'
    windows[0].webContents.isLoadingMainFrame.mockReturnValue(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(windows).toHaveLength(2)
    sendToken()
    expect(await result).toBe('synced')
  })

  it.each([false, true])(
    'asks for sign-in at a Microsoft login timeout (on retry: %s)',
    async (onRetry) => {
      const lines = watchLog()
      const { db, account } = setup()
      const run = vi.fn()
      const renewing = withOutlook(db, account, run)
      const result = expect(renewing).rejects.toBeInstanceOf(NeedsSignInError)
      if (onRetry) await vi.advanceTimersByTimeAsync(60_000)
      windows.at(-1)!.url = 'https://login.microsoftonline.com/?code=private'
      await vi.advanceTimersByTimeAsync(60_000)
      await result
      expect(windows).toHaveLength(onRetry ? 2 : 1)
      expect(run).not.toHaveBeenCalled()
      expect(writeFile).toHaveBeenCalledWith(
        expect.any(String),
        expect.stringMatching(/timed out on the Microsoft sign-in page\n$/i)
      )
      expect(lines().at(-1)).toBe(`Renewal ${email}: failed: Microsoft sign-in needed`)
    }
  )

  it('asks for a new token once when Outlook refuses the current one', async () => {
    const lines = watchLog()
    const { db, account } = setup()
    const run = vi.fn().mockRejectedValueOnce(new OutlookAuthError()).mockResolvedValueOnce('read')
    const result = withOutlook(db, account, run)
    await vi.waitFor(() => expect(windows).toHaveLength(1))
    sendToken()
    await vi.waitFor(() => expect(windows).toHaveLength(2))
    sendToken()
    await expect(result).resolves.toBe('read')
    const ok = `Renewal ${email}: ok, token lasts 3600 s`
    const refused = `Renewal ${email}: Outlook refused the current token. Asking for a new one`
    expect(lines()).toEqual([ok, refused, ok])
  })

  it('stops after one retry and leaves an unclear timeout as a sync error', async () => {
    const { db, account } = setup()
    const run = vi.fn()
    const result = expect(withOutlook(db, account, run)).rejects.toThrow('Outlook did not respond')
    await vi.runAllTimersAsync()
    await result
    expect(windows).toHaveLength(2)
    expect(run).not.toHaveBeenCalled()
    expect(writeFile).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('Retry did not renew access')
    )
  })
})
