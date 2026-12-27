import { describe, expect, it, vi } from 'vitest'
import {
  deleteAccount,
  listCalendars,
  setAccountStatus,
  syncCalendarList,
  upsertAccount
} from '../db/accounts'
import { openDb, type Db } from '../db/db'
import { firstSyncs } from '../log'
import { watchLog } from '../log-lines'
import { createSyncScheduler, NeedsSignInError, type SyncScheduler } from './scheduler'

describe('syncAccount', () => {
  // One account. Each of its syncs waits until release is called.
  function setup(): {
    scheduler: SyncScheduler
    db: Db
    id: number
    started: number[]
    release: () => void
  } {
    const db = openDb(':memory:')
    const id = upsertAccount(db, 'google', 'me@gmail.com', null, 0)
    const started: number[] = []
    let release = (): void => {}
    const scheduler = createSyncScheduler({
      db,
      now: () => 0,
      notify: () => {},
      onNeedsSignIn: () => {},
      syncAccount: (account) => {
        started.push(account.id)
        return new Promise<void>((resolve) => (release = resolve))
      }
    })
    return { scheduler, db, id, started, release: () => release() }
  }

  it('waits for a sync that starts after the call, not for the one already running', async () => {
    const { scheduler, id, started, release } = setup()
    void scheduler.syncNow()
    let done = false
    const waited = scheduler.syncAccount(id).then(() => (done = true))
    // The running sync read the provider before the write: its end is not enough.
    release()
    await vi.waitFor(() => expect(started).toEqual([id, id]))
    expect(done).toBe(false)
    release()
    await waited
  })

  it('does not wait for an account that needs a sign-in', async () => {
    const { scheduler, db, id, started } = setup()
    setAccountStatus(db, id, 'needs-sign-in', 'Sign in again')
    await scheduler.syncAccount(id)
    expect(started).toEqual([])
  })

  it('waits for a reconnected second account while the first is syncing', async () => {
    const { scheduler, db, id, started, release } = setup()
    const signIn = (): number => upsertAccount(db, 'google', 'second@example.com', null, 0)
    const second = signIn()
    setAccountStatus(db, second, 'needs-sign-in', 'Sign in again')
    const run = scheduler.syncNow()
    signIn()
    let done = false
    const waited = scheduler.syncAccount(second).then(() => (done = true))
    release()
    await vi.waitFor(() => expect(started).toHaveLength(2))
    expect(done, 'reconnect waits for the second account sync').toBe(false)
    expect(started).toEqual([id, second])
    release()
    await waited
    for (const count of [3, 4]) {
      await vi.waitFor(() => expect(started).toHaveLength(count))
      release()
    }
    await run
  })
})

it('logs each sync with its result, and the first one with the ID of the login', async () => {
  const lines = watchLog()
  const db = openDb(':memory:')
  const id = upsertAccount(db, 'google', 'one@example.com', null, 0)
  const syncAccount = vi
    .fn()
    .mockResolvedValueOnce({ calendars: 1, full: 1, changes: 3 })
    .mockResolvedValueOnce({ calendars: 1, full: 0, changes: 0 })
    .mockRejectedValueOnce(
      new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'ECONNRESET' }) })
    )
    .mockRejectedValueOnce(
      new NeedsSignInError('Google sign-in needed', { cause: 'HTTP 400 invalid_grant' })
    )
  const scheduler = createSyncScheduler({
    db,
    now: Date.now,
    notify: vi.fn(),
    onNeedsSignIn: vi.fn(),
    syncAccount
  })
  firstSyncs.set(id, 'abc123')
  for (let i = 0; i < 4; i++) await scheduler.syncNow()
  expect(lines()).toEqual([
    'Login ID: first sync ok in N s, full, 3 events read',
    'Sync one@example.com: ok in N s, partial, 0 changes',
    'Sync one@example.com: failed: fetch failed: ECONNRESET. Next try in two minutes',
    'Sync one@example.com: failed: Google sign-in needed: HTTP 400 invalid_grant. Next try after a new sign-in',
    `Account #${id} one@example.com: must sign in again: Google sign-in needed: HTTP 400 invalid_grant`
  ])
})

it('logs a sync that does not end, and an account that nobody signed in again', async () => {
  vi.useFakeTimers()
  const lines = watchLog()
  const db = openDb(':memory:')
  const id = upsertAccount(db, 'google', 'one@example.com', null, 0)
  setAccountStatus(db, id, 'needs-sign-in', 'Sign in again')
  upsertAccount(db, 'google', 'two@example.com', null, 0)
  const scheduler = createSyncScheduler({
    db,
    now: Date.now,
    notify: vi.fn(),
    onNeedsSignIn: vi.fn(),
    syncAccount: () => new Promise((resolve) => setTimeout(resolve, 25 * 60_000))
  })
  const run = scheduler.syncNow()
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  await run
  vi.useRealTimers()
  expect(lines()).toEqual([
    `Account #${id} one@example.com: still must sign in again. Last sync: never`,
    'Sync two@example.com: still running after 10 min',
    'Sync two@example.com: still running after 20 min',
    'Sync two@example.com: ok in N s'
  ])
})

it('logs that a sync stopped with its account, not a next try', async () => {
  const lines = watchLog()
  const db = openDb(':memory:')
  const id = upsertAccount(db, 'google', 'one@example.com', null, 0)
  const scheduler = createSyncScheduler({
    db,
    now: Date.now,
    notify: vi.fn(),
    onNeedsSignIn: vi.fn(),
    syncAccount: async () => {
      deleteAccount(db, id)
      throw new NeedsSignInError('Google sign-in needed')
    }
  })
  await scheduler.syncNow()
  expect(lines()).toEqual([
    'Sync one@example.com: stopped: the account was removed or connected again'
  ])
})

describe('sign-in notice', () => {
  it('keeps calendars from a removed account out of a new account during sync', async () => {
    const db = openDb(':memory:')
    const id = upsertAccount(db, 'google', 'one@example.com', null, 0)
    const sync = createSyncScheduler({
      db,
      now: Date.now,
      notify: vi.fn(),
      onNeedsSignIn: vi.fn(),
      syncAccount: async (account) => {
        await Promise.resolve()
        syncCalendarList(db, account.id, [
          {
            remoteId: 'old',
            name: 'Old',
            color: '#000',
            canEdit: true,
            isPrimary: true,
            defaultReminders: [],
            conference: null
          }
        ])
      }
    })
    const pending = sync.syncNow()
    deleteAccount(db, id)
    upsertAccount(db, 'outlook', 'two@example.com', null, 1)
    await pending
    expect(listCalendars(db)).toEqual([])
  })

  it('ignores a failed sync from before a new sign-in and runs the queued sync', async () => {
    const db = openDb(':memory:')
    const signIn = (): number => upsertAccount(db, 'outlook', 'me@example.com', null, 0)
    signIn()
    const onNeedsSignIn = vi.fn()
    const syncAccount = vi
      .fn()
      .mockRejectedValueOnce(new NeedsSignInError('Old session'))
      .mockResolvedValue(undefined)
    const scheduler = createSyncScheduler({
      db,
      now: Date.now,
      notify: vi.fn(),
      onNeedsSignIn,
      syncAccount
    })
    void scheduler.syncNow()
    signIn()
    await scheduler.syncNow()
    expect(onNeedsSignIn).not.toHaveBeenCalled()
    expect(syncAccount).toHaveBeenCalledTimes(2)
  })

  // One account whose sync always needs a sign-in. The clock is local time. calls: the `first` flag of each notice.
  // With a db: the same app data after a restart.
  function setup(db?: Db): { scheduler: SyncScheduler; db: Db; calls: boolean[]; at: (time: Date) => void } {
    if (!db) {
      db = openDb(':memory:')
      upsertAccount(db, 'outlook', 'me@work.com', null, 0)
    }
    const calls: boolean[] = []
    let now = 0
    const scheduler = createSyncScheduler({
      db,
      now: () => now,
      notify: () => {},
      onNeedsSignIn: (_, first) => calls.push(first),
      syncAccount: async () => {
        throw new NeedsSignInError('Microsoft sign-in needed')
      }
    })
    return { scheduler, db, calls, at: (time) => (now = time.getTime()) }
  }

  it('shows it with the window when an account first needs a sign-in, and again after a restart', async () => {
    const { scheduler, db, calls, at } = setup()
    at(new Date(2026, 9, 28, 9, 0))
    await scheduler.syncNow()
    expect(calls).toEqual([true])
    at(new Date(2026, 9, 28, 9, 2))
    await scheduler.syncNow()
    expect(calls).toEqual([true])
    // The app starts again: a new scheduler on the same DB, at night too.
    const restarted = setup(db)
    restarted.at(new Date(2026, 9, 28, 23, 0))
    await restarted.scheduler.syncNow()
    expect(restarted.calls).toEqual([false])
  })

  it('repeats it at most every 4 hours, and not at night', async () => {
    const { scheduler, db, calls, at } = setup()
    setAccountStatus(db, 1, 'needs-sign-in', 'Sign in again')
    const check = async (hour: number, minute: number, count: number, day = 28): Promise<void> => {
      at(new Date(2026, 9, day, hour, minute))
      await scheduler.syncNow()
      expect(calls.length, `${day} ${hour}:${minute}`).toBe(count)
    }
    // At app start.
    await check(12, 0, 1)
    await check(15, 59, 1)
    await check(16, 0, 2)
    // Night: 20:00 is 4 h later, but no toast until 08:00.
    await check(20, 0, 2)
    await check(23, 0, 2)
    await check(7, 59, 2, 29)
    await check(8, 0, 3, 29)
    expect(calls.every((first) => !first)).toBe(true)
  })
})
