import { EventEmitter } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { upsertAccount } from './db/accounts'
import { openDb, type Db } from './db/db'
import { newOutlookPartition, withOutlook } from './outlook-session'
import type { OutlookDeps } from './providers/outlook/client'
import { OWA_APP_ID } from './providers/outlook/token'
import { NeedsSignInError } from './sync/scheduler'

const beforeSend = vi.hoisted(() => vi.fn())
vi.mock('node:fs/promises', () => ({ writeFile: vi.fn().mockResolvedValue(undefined) }))
vi.mock('./security', () => ({
  hardenOutlookSession: vi.fn(),
  OUTLOOK_PARTITION: 'persist:outlook'
}))
vi.mock('electron', () => ({
  app: { getPath: () => 'dev-data' },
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
    }
  )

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
