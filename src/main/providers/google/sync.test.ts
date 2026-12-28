import { beforeEach, describe, expect, it } from 'vitest'
import { getCalendarSyncState, listCalendars, upsertAccount } from '../../db/accounts'
import { openDb, type Db } from '../../db/db'
import { deleteEvents, listEventsInRange, upsertEvents } from '../../db/events'
import { watchLog } from '../../log-lines'
import { noteLocalWrite } from '../../sync/local-writes'
import { GOOGLE_BASE } from './client'
import { toRecord, type GoogleEvent } from './map'
import { syncGoogleAccount, type GoogleSyncDeps } from './sync'

const NOW = Date.UTC(2026, 9, 26, 12)
const WEEK = { start: Date.UTC(2026, 9, 26), end: Date.UTC(2026, 10, 2) }
const EVENTS = 'calendars/me%40gmail.com/events'

const ev = (id: string, day: number, extra: Partial<GoogleEvent> = {}): GoogleEvent => ({
  id,
  summary: id,
  start: { dateTime: new Date(Date.UTC(2026, 9, day, 9)).toISOString() },
  end: { dateTime: new Date(Date.UTC(2026, 9, day, 10)).toISOString() },
  ...extra
})
const calendarList = {
  items: [
    { id: 'me@gmail.com', summary: 'Me', backgroundColor: '#9fe1e7', accessRole: 'owner', primary: true },
    { id: 'gone@group', summary: 'Old', deleted: true }
  ]
}

let db: Db
let account: number
let calls: string[]
let route: (path: string, query: URLSearchParams) => unknown

function deps(): GoogleSyncDeps {
  return {
    db,
    now: () => NOW,
    sleep: async () => {},
    getAccessToken: async () => 'token',
    fetch: (async (url: string) => {
      const u = new URL(url)
      const path = u.pathname.slice(new URL(GOOGLE_BASE).pathname.length)
      calls.push(path + (u.searchParams.has('syncToken') ? '?syncToken=' + u.searchParams.get('syncToken') : ''))
      const body = route(path, u.searchParams)
      if (body instanceof Response) return body
      return new Response(JSON.stringify(body))
    }) as typeof fetch
  }
}

const titles = (): string[] => listEventsInRange(db, WEEK).map((e) => e.title)

beforeEach(async () => {
  db = openDb(':memory:')
  account = upsertAccount(db, 'google', 'me@gmail.com', null, NOW)
  calls = []
  route = (path, q) => {
    if (path === 'users/me/calendarList') return calendarList
    if (path === EVENTS && q.get('timeMin') && !q.get('pageToken')) return { items: [ev('a', 27)], nextPageToken: 'p2' }
    if (path === EVENTS && q.get('pageToken') === 'p2')
      return { items: [ev('b_1', 28, { recurringEventId: 'b' }), ev('b_2', 29, { recurringEventId: 'b' })], nextSyncToken: 's1' }
    return new Response('{}', { status: 500 })
  }
  await syncGoogleAccount(deps(), account)
})

describe('syncGoogleAccount', () => {
  it('stores calendars and all pages of events, skipping deleted calendars', () => {
    expect(listCalendars(db).map((c) => c.name)).toEqual(['Me'])
    expect(titles()).toEqual(['a', 'b_1', 'b_2'])
    expect(getCalendarSyncState(db, 1)!.cursor).toBe('s1')
  })

  it('stores Google Meet as the video call of calendars that allow it', async () => {
    expect(listCalendars(db)[0].conference).toBeNull()
    const meet = { ...calendarList.items[0], conferenceProperties: { allowedConferenceSolutionTypes: ['hangoutsMeet'] } }
    route = (path) => (path === 'users/me/calendarList' ? { items: [meet] } : { items: [], nextSyncToken: 's1' })
    await syncGoogleAccount(deps(), account)
    expect(listCalendars(db)[0].conference).toBe('meet')
  })

  it('makes only 3 requests when nothing changed', async () => {
    route = (path) => (path === 'users/me/calendarList' ? calendarList : { items: [], nextSyncToken: 's1' })
    calls = []
    await syncGoogleAccount(deps(), account)
    expect(calls).toEqual(['users/me/calendarList', 'calendars/me%40gmail.com', `${EVENTS}?syncToken=s1`])
  })

  describe('labels', () => {
    const LABELS = 'calendars/me%40gmail.com'
    const labels = {
      labelProperties: {
        eventLabels: [
          { id: 'ocean', name: 'Ocean', backgroundColor: '#2266AA' },
          { id: 'odd', name: 'Odd', backgroundColor: 'red; x' },
          { id: 'fire', name: 'Fire', backgroundColor: '#CC0011' },
          { id: 'mine', backgroundColor: '#123456' },
          { name: 'No id', backgroundColor: '#654321' },
          { id: 'mine2', name: '', backgroundColor: '#ABCDEF' }
        ]
      }
    }
    const answer = (labelsBody: unknown) => (path: string) =>
      path === 'users/me/calendarList' ? calendarList : path === LABELS ? labelsBody : { items: [ev('a', 27)], nextSyncToken: 's2' }

    it("saves an owner calendar's labels in Google's order, without colors CSS cannot take or an id", async () => {
      route = answer(labels)
      await syncGoogleAccount(deps(), account)
      const [me] = listCalendars(db)
      expect(me.labelsRead).toBe(true)
      expect(me.colors.map((c) => c.name)).toEqual(['Ocean', 'Fire', 'Custom color 1', 'Custom color 2'])
    })

    it('keeps the last labels and still stores events and the cursor when the sign-in has no labels scope', async () => {
      route = answer(labels)
      await syncGoogleAccount(deps(), account)
      route = answer(new Response('{"error":{"errors":[{"reason":"insufficientPermissions"}]}}', { status: 403 }))
      await expect(syncGoogleAccount(deps(), account)).resolves.toEqual({
        calendars: 1,
        full: 0,
        changes: 1
      })
      const [me] = listCalendars(db)
      expect(me.labelsRead).toBe(false)
      expect(me.colors.map((c) => c.key)).toEqual(['ocean', 'fire', 'mine', 'mine2'])
      expect(titles()).toEqual(['a', 'b_1', 'b_2'])
      expect(getCalendarSyncState(db, 1)!.cursor).toBe('s2')
    })

    it('does not ask for the labels of a calendar the user can only read', async () => {
      const holidays = { id: 'holidays@group', summary: 'Holidays', accessRole: 'reader' }
      route = (path) => (path === 'users/me/calendarList' ? { items: [...calendarList.items, holidays] } : path === LABELS ? labels : { items: [], nextSyncToken: 's2' })
      calls = []
      await syncGoogleAccount(deps(), account)
      expect(calls.filter((c) => !c.includes('/events'))).toEqual(['users/me/calendarList', LABELS])
    })
  })

  it('deletes cancelled events and whole series, and drops events moved out of the window', async () => {
    route = (path) =>
      path === 'users/me/calendarList'
        ? calendarList
        : {
            items: [
              { id: 'b', status: 'cancelled' },
              ev('a', 27, { start: { dateTime: '2028-01-01T09:00:00Z' }, end: { dateTime: '2028-01-01T10:00:00Z' } })
            ],
            nextSyncToken: 's2'
          }
    await syncGoogleAccount(deps(), account)
    expect(titles()).toEqual([])
  })

  it('runs a full sync when the sync token expired (410)', async () => {
    route = (path, q) => {
      if (path === 'users/me/calendarList') return calendarList
      if (q.get('syncToken')) return new Response('{"error":{"errors":[{"reason":"fullSyncRequired"}]}}', { status: 410 })
      return { items: [ev('c', 30)], nextSyncToken: 'f1' }
    }
    const lines = watchLog()
    await syncGoogleAccount(deps(), account)
    expect(titles()).toEqual(['c'])
    expect(getCalendarSyncState(db, 1)!.cursor).toBe('f1')
    expect(lines()).toEqual([
      'Calendar #1: the saved sync token is refused: Google 410 fullSyncRequired. Reading it in full'
    ])
  })

  it('reads a holiday calendar in full only once a day when Google refuses its token each time', async () => {
    const id = 'en.italian#holiday@group.v.calendar.google.com'
    route = (path, q) => {
      if (path === 'users/me/calendarList') return { items: [...calendarList.items, { id }] }
      if (path === EVENTS) return { items: [], nextSyncToken: 's2' }
      if (q.get('syncToken')) return new Response('{"error":{"errors":[{"reason":"updatedMinTooLongAgo"}]}}', { status: 410 })
      return { items: [ev('holiday', 30)], nextSyncToken: 'old' }
    }
    const HOUR = 3600_000
    const full: number[] = []
    for (const hours of [0, 1, 23, 25, 26]) {
      const count = await syncGoogleAccount({ ...deps(), now: () => NOW + hours * HOUR }, account)
      full.push(count.full)
      expect(titles()).toContain('holiday')
    }
    expect(full).toEqual([1, 0, 0, 1, 0])
  })
})

// Three calendars, read in the order of their IDs: holidays, job, me. The holidays fail. Job has no labels to read.
describe('syncGoogleAccount with a calendar that fails', () => {
  const JOB = 'calendars/job/events'
  const list = {
    items: [
      ...calendarList.items,
      { id: 'holidays', summary: 'Holidays' },
      { id: 'job', summary: 'Job' }
    ]
  }
  const error = (status: number, reason: string): Response =>
    new Response(JSON.stringify({ error: { errors: [{ reason }] } }), { status })
  const failWith = (fail: () => unknown): void => {
    calls = []
    route = (path) => {
      if (path === 'users/me/calendarList') return list
      if (path === 'calendars/holidays/events') return fail()
      return { items: [ev(path, 28)], nextSyncToken: 's2' }
    }
  }

  it.each([
    ['is gone', () => error(404, 'notFound'), 'Google 404 notFound'],
    ['is not allowed', () => error(403, 'forbidden'), 'Google 403 forbidden'],
    ['breaks at Google', () => error(500, 'backendError'), 'Google 500 backendError'],
    ['has no sync token', () => ({ items: [] }), 'Google events list has no sync token']
  ])('reads the calendars after one that %s, and still fails', async (_, fail, message) => {
    const lines = watchLog()
    failWith(fail)
    await expect(syncGoogleAccount(deps(), account)).rejects.toThrow(message)
    expect(titles()).toContain(JOB)
    expect(lines()).toEqual([`Calendar #2: not read: ${message}. The other calendars go on`])
  })

  it.each([
    ['a refused sign-in', () => new Response('', { status: 401 }), 'Google token rejected'],
    ['a rate limit', () => error(429, 'x'), 'Google 429 x'],
    ['a user rate limit', () => error(403, 'userRateLimitExceeded'), 'Google 403 userRateLimitExceeded']
  ])('ends at once after %s', async (_, fail, message) => {
    const lines = watchLog()
    failWith(fail)
    await expect(syncGoogleAccount(deps(), account)).rejects.toThrow(message)
    expect(calls).not.toContain(JOB)
    expect(lines()).toEqual([`Calendar #2: not read: ${message}. The sync of its account stops here`])
  })

  it('ends at once after a stop', async () => {
    const stop = new AbortController()
    failWith(() => {
      stop.abort()
      return error(404, 'notFound')
    })
    await expect(syncGoogleAccount({ ...deps(), signal: stop.signal }, account)).rejects.toThrow()
    expect(calls).not.toContain(JOB)
  })

  it('ends at once when the sign-in cannot be renewed', async () => {
    failWith(() => error(404, 'notFound'))
    let renewals = 0
    const getAccessToken = async (): Promise<string> => {
      if (!calls.includes('calendars/holidays/events')) return 'token'
      renewals++
      throw new Error('needs-sign-in')
    }
    await expect(syncGoogleAccount({ ...deps(), getAccessToken }, account)).rejects.toThrow('needs-sign-in')
    expect(renewals).toBe(1)
  })
})

// The write runs inside the fake request: after the sync started reading, before it commits.
describe('syncGoogleAccount during a local write', () => {
  // What event-writes.ts store() does.
  function localStore(event: GoogleEvent): void {
    noteLocalWrite(1)
    upsertEvents(db, 1, [toRecord(event)], getCalendarSyncState(db, 1)!.generation)
  }
  const idOf = (title: string): number | undefined =>
    listEventsInRange(db, WEEK).find((e) => e.title === title)?.id

  it('keeps an event created during a full sync, with its local id', async () => {
    db.prepare('UPDATE calendars SET last_full_sync = NULL').run()
    let id: number | undefined
    route = (path) => {
      if (path === 'users/me/calendarList') return calendarList
      localStore(ev('n', 28))
      id = idOf('n')
      return { items: [ev('a', 27)], nextSyncToken: 'f1' }
    }
    await syncGoogleAccount(deps(), account)
    expect(titles()).toContain('n')
    expect(getCalendarSyncState(db, 1)!.cursor).toBe('s1')

    route = (path) =>
      path === 'users/me/calendarList'
        ? calendarList
        : { items: [ev('a', 27), ev('n', 28)], nextSyncToken: 'f2' }
    await syncGoogleAccount(deps(), account)
    expect(titles()).toEqual(['a', 'n'])
    expect(idOf('n')).toBe(id)
  })

  it('does not write old data over an edit made during the sync', async () => {
    route = (path) => {
      if (path === 'users/me/calendarList') return calendarList
      localStore(ev('a', 27, { summary: 'a edited' }))
      return { items: [ev('a', 27)], nextSyncToken: 's2' }
    }
    await syncGoogleAccount(deps(), account)
    expect(titles()).toEqual(['a edited', 'b_1', 'b_2'])
  })

  it('does not bring back an event deleted during the sync', async () => {
    route = (path) => {
      if (path === 'users/me/calendarList') return calendarList
      noteLocalWrite(1)
      deleteEvents(db, 1, ['a'])
      return { items: [ev('a', 27)], nextSyncToken: 's2' }
    }
    await syncGoogleAccount(deps(), account)
    expect(titles()).not.toContain('a')
  })

  it('commits after 3 skips in a row', async () => {
    route = (path) => {
      if (path === 'users/me/calendarList') return calendarList
      noteLocalWrite(1)
      return { items: [], nextSyncToken: 's9' }
    }
    const cursors: (string | null)[] = []
    for (let run = 0; run < 4; run++) {
      await syncGoogleAccount(deps(), account)
      cursors.push(getCalendarSyncState(db, 1)!.cursor)
    }
    expect(cursors).toEqual(['s1', 's1', 's1', 's9'])
  })

  it('logs which calendar was not read, and which one is gone', async () => {
    const lines = watchLog()
    const team = { id: 'team@group', summary: 'Team', accessRole: 'reader' }
    route = (path) => {
      if (path === 'users/me/calendarList') return { items: [...calendarList.items, team] }
      if (path === EVENTS) return { items: [], nextSyncToken: 's2' }
      return new Response('{"error":{"errors":[{"reason":"notFound"}]}}', { status: 404 })
    }
    await expect(syncGoogleAccount(deps(), account)).rejects.toThrow('Google 404 notFound')
    route = (path) =>
      path === 'users/me/calendarList' ? calendarList : { items: [], nextSyncToken: 's3' }
    await syncGoogleAccount(deps(), account)
    expect(lines()).toEqual([
      'Calendar #2: not read: Google 404 notFound. The other calendars go on',
      'Calendar #2: removed, me@gmail.com does not have it any more'
    ])
  })

  it('commits a calendar when only another calendar got a write', async () => {
    const team = { id: 'team@group', summary: 'Team', accessRole: 'owner' }
    route = (path) => {
      if (path === 'users/me/calendarList') return { items: [...calendarList.items, team] }
      // Calendar 2 is the team calendar; it gets a write while each calendar reads.
      noteLocalWrite(2)
      return { items: [], nextSyncToken: path === EVENTS ? 's2' : 't1' }
    }
    await syncGoogleAccount(deps(), account)
    expect(getCalendarSyncState(db, 1)!.cursor).toBe('s2')
    expect(getCalendarSyncState(db, 2)!.cursor).toBeNull()
  })
})
