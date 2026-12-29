import { beforeEach, describe, expect, it } from 'vitest'
import { getCalendarSyncState, listCalendars, upsertAccount } from '../../db/accounts'
import { openDb, type Db } from '../../db/db'
import { deleteEvents, listEventsInRange, upsertEvents } from '../../db/events'
import { watchLog } from '../../log-lines'
import { noteLocalWrite } from '../../sync/local-writes'
import { OUTLOOK_BASE } from './client'
import { toRecord, type OutlookEvent } from './map'
import { syncOutlookAccount, type OutlookSyncDeps } from './sync'

const NOW = Date.UTC(2026, 9, 26, 12)
const H = 3600_000
const WEEK = { start: Date.UTC(2026, 9, 26), end: Date.UTC(2026, 10, 2) }
const CAL = 'calendars/cal1/calendarview'

const at = (day: number, hour: number): { DateTime: string; TimeZone: string } => ({
  DateTime: new Date(Date.UTC(2026, 9, day, hour)).toISOString().slice(0, 19) + '.0000000',
  TimeZone: 'UTC'
})

const single: OutlookEvent = { Id: 's1', Type: 'SingleInstance', Subject: 'Lunch', Start: at(27, 12), End: at(27, 13) }
const master: OutlookEvent = { Id: 'm1', Type: 'SeriesMaster', Subject: 'Standup', Start: at(26, 9), End: at(26, 10) }
const sparse = { Id: 'o1', Type: 'Occurrence', SeriesMasterId: 'm1', Start: at(26, 9), End: at(26, 10) }
const occ = (id: string, day: number): OutlookEvent => ({
  Id: id,
  Type: 'Occurrence',
  SeriesMasterId: 'm1',
  Subject: 'Standup',
  Start: at(day, 9),
  End: at(day, 10)
})
const removed = (id: string): object => ({ '@odata.context': 'x/$deletedEntity', id: `CalendarView('${id}')`, reason: 'deleted' })
const page = (value: object[], delta: string): object => ({ value, '@odata.deltaLink': OUTLOOK_BASE + `${CAL}?$deltatoken=${delta}` })

let db: Db
let account: number
let calls: string[]
let route: (path: string) => unknown

function deps(): OutlookSyncDeps {
  return {
    db,
    now: () => NOW,
    sleep: async () => {},
    getToken: () => ({ raw: 't', anchor: 'a', exp: Infinity, upn: 'me@x.com', tid: 't' }),
    fetch: (async (url: string) => {
      const path = url.slice(OUTLOOK_BASE.length)
      calls.push(path)
      const body = route(path)
      if (body instanceof Response) return body
      if (body === undefined) return new Response('{"error":{"code":"ErrorItemNotFound"}}', { status: 404 })
      return new Response(JSON.stringify(body))
    }) as typeof fetch
  }
}

const titles = (): string[] => listEventsInRange(db, WEEK).map((e) => `${e.title}@${new Date(e.start).getUTCDate()}`)

// First sync: one single event and a series with two occurrences, delivered in two pages and two rounds.
async function initialSync(): Promise<void> {
  route = (path) => {
    if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar', IsDefaultCalendar: true, CanEdit: true }] }
    if (path.startsWith(`${CAL}?startDateTime`))
      return { value: [single], '@odata.nextLink': OUTLOOK_BASE + `${CAL}?$skiptoken=p2` }
    if (path === `${CAL}?$skiptoken=p2`) return page([master, sparse], 'd1')
    if (path === `${CAL}?$deltatoken=d1`) return page([], 'd2')
    if (path.startsWith('events/m1/instances?')) return { value: [occ('o1', 26), occ('o2', 27)] }
    return undefined
  }
  await syncOutlookAccount(deps(), account)
}

beforeEach(async () => {
  db = openDb(':memory:')
  account = upsertAccount(db, 'outlook', 'me@x.com', null, NOW)
  calls = []
  await initialSync()
})

describe('syncOutlookAccount', () => {
  it('stores events from all pages and rounds, with series occurrences in full', () => {
    expect(titles()).toEqual(['Standup@26', 'Standup@27', 'Lunch@27'])
    const cal = getCalendarSyncState(db, 1)!
    expect(cal.cursor).toBe(OUTLOOK_BASE + `${CAL}?$deltatoken=d2`)
    expect(cal.lastFullSync).toBe(NOW)
  })

  it('makes only 2 requests when nothing changed', async () => {
    route = (path) =>
      path === 'calendars' ? { value: [{ Id: 'cal1', Name: 'Calendar' }] } : path === `${CAL}?$deltatoken=d2` ? page([], 'd2') : undefined
    calls = []
    const count = await syncOutlookAccount(deps(), account)
    expect(count).toEqual({ calendars: 1, full: 0, changes: 0 })
    expect(calls).toEqual(['calendars', 'MasterCategories', `${CAL}?$deltatoken=d2`])
  })

  it('stores Teams as the video call of calendars that allow it', async () => {
    expect(listCalendars(db)[0].conference).toBeNull()
    const teams = { Id: 'cal1', Name: 'Calendar', AllowedOnlineMeetingProviders: ['TeamsForBusiness'] }
    route = (path) => (path === 'calendars' ? { value: [teams] } : path === `${CAL}?$deltatoken=d2` ? page([], 'd2') : undefined)
    await syncOutlookAccount(deps(), account)
    expect(listCalendars(db)[0].conference).toBe('teams')
  })

  it('reads every page of the calendar list', async () => {
    route = (path) => {
      if (path === 'calendars')
        return {
          value: [{ Id: 'cal1', Name: 'Calendar' }],
          '@odata.nextLink': OUTLOOK_BASE + 'calendars?$skip=1'
        }
      if (path === 'calendars?$skip=1') return { value: [{ Id: 'cal2', Name: 'Birthdays' }] }
      if (path === `${CAL}?$deltatoken=d2`) return page([], 'd2')
      if (path.startsWith('calendars/cal2/calendarview?')) return page([], 'c2')
      return undefined
    }
    await syncOutlookAccount(deps(), account)
    expect(listCalendars(db).map((c) => c.name)).toEqual(['Birthdays', 'Calendar'])
    expect(titles()).toEqual(['Standup@26', 'Standup@27', 'Lunch@27'])
  })

  it('saves the category colors, and keeps the last ones when that request fails in any way', async () => {
    // Each run brings one new event, so a run that committed shows in the list.
    const syncWith = async (categories: unknown, id: string): Promise<void> => {
      const cursor = getCalendarSyncState(db, 1)!.cursor!.slice(OUTLOOK_BASE.length)
      route = (path) => {
        if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar' }] }
        if (path === 'MasterCategories') return categories
        if (path === cursor) return page([{ ...single, Id: id, Subject: id }], id)
        if (path === `${CAL}?$deltatoken=${id}`) return page([], id)
        return undefined
      }
      await syncOutlookAccount(deps(), account)
    }
    const saved = (): string | null => (db.prepare('SELECT categories FROM accounts').get() as { categories: string | null }).categories
    await syncWith({ value: [{ DisplayName: 'Red category', Color: 'Preset0' }] }, 'a')
    expect(saved()).toBe('{"Red category":"Preset0"}')
    const lines = watchLog()
    // A 401 here must not fail the sync (that would renew the token and sync again, every time).
    await syncWith(new Response('', { status: 403 }), 'b')
    await syncWith(new Response('', { status: 401 }), 'c')
    await syncWith({}, 'd')
    expect(saved()).toBe('{"Red category":"Preset0"}')
    expect(titles()).toEqual(expect.arrayContaining(['a@27', 'b@27', 'c@27', 'd@27']))
    const missing = `Sync of account #${account}: Outlook categories not read: `
    expect(lines()).toEqual([
      missing + 'Outlook 403 unknown',
      missing + 'Outlook token rejected',
      missing + "Cannot read properties of undefined (reading 'map')"
    ])
  })

  // Three calendars. The second one fails.
  describe('with a calendar that fails', () => {
    const LAST = 'calendars/cal3/calendarview'
    const failWith = (status: number): void => {
      calls = []
      route = (path) => {
        if (path === 'calendars') return { value: ['cal1', 'cal2', 'cal3'].map((Id) => ({ Id, Name: Id })) }
        if (path === 'MasterCategories') return { value: [] }
        if (path.startsWith('calendars/cal2/')) return new Response('', { status })
        if (path.startsWith(LAST + '?start')) return page([{ ...single, Id: 'last', Subject: 'Last' }], 'x1')
        return page([], 'x2')
      }
    }

    it('reads the calendars after it, and still fails', async () => {
      const lines = watchLog()
      failWith(404)
      await expect(syncOutlookAccount(deps(), account)).rejects.toThrow('Outlook 404')
      expect(titles()).toContain('Last@27')
      expect(lines()).toEqual(['Calendar #2: not read: Outlook 404 unknown. The other calendars go on'])
    })

    it.each([
      [401, 'Outlook token rejected'],
      [429, 'Outlook 429 unknown'],
      [503, 'Outlook 503 unknown']
    ])('ends at once after a %i for the whole account', async (status, message) => {
      const lines = watchLog()
      failWith(status)
      await expect(syncOutlookAccount(deps(), account)).rejects.toThrow(message)
      expect(calls.some((path) => path.startsWith(LAST))).toBe(false)
      expect(lines()).toEqual([`Calendar #2: not read: ${message}. The sync of its account stops here`])
    })
  })

  it('deletes a single event and a whole series from wrapped removal ids', async () => {
    route = (path) => {
      if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar' }] }
      if (path === `${CAL}?$deltatoken=d2`) return page([removed('s1'), removed('m1')], 'd3')
      if (path === `${CAL}?$deltatoken=d3`) return page([], 'd3')
      return undefined
    }
    await syncOutlookAccount(deps(), account)
    expect(titles()).toEqual([])
  })

  it('drops an occurrence deleted on its own (Outlook only re-sends the master)', async () => {
    route = (path) => {
      if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar' }] }
      if (path === `${CAL}?$deltatoken=d2`) return page([master], 'd3')
      if (path === `${CAL}?$deltatoken=d3`) return page([], 'd3')
      if (path.startsWith('events/m1/instances?')) return { value: [occ('o1', 26)] }
      return undefined
    }
    await syncOutlookAccount(deps(), account)
    expect(titles()).toEqual(['Standup@26', 'Lunch@27'])
  })

  it("stores the user's own answer for each event of a series", async () => {
    // Outlook says Maybe on every event after a Maybe on o1 alone; only o1's own row says so.
    const answered = (id: string, day: number, own: string): OutlookEvent => ({
      ...occ(id, day),
      ResponseStatus: { Response: 'TentativelyAccepted' },
      Attendees: [{ EmailAddress: { Address: 'me@x.com' }, Status: { Response: own } }]
    })
    route = (path) => {
      if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar' }] }
      if (path === `${CAL}?$deltatoken=d2`) return page([master], 'd3')
      if (path === `${CAL}?$deltatoken=d3`) return page([], 'd3')
      if (path.startsWith('events/m1/instances?')) return { value: [answered('o1', 26, 'TentativelyAccepted'), answered('o2', 27, 'None')] }
      return undefined
    }
    await syncOutlookAccount(deps(), account)
    const standups = listEventsInRange(db, WEEK).filter((e) => e.title === 'Standup')
    expect(standups.map((e) => e.response)).toEqual(['tentative', 'none'])
  })

  it('runs a full sync and sweeps old rows when the delta token is gone', async () => {
    route = (path) => {
      if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar' }] }
      if (path === `${CAL}?$deltatoken=d2`)
        return new Response('{"error":{"code":"SyncStateNotFound"}}', { status: 410 })
      if (path.startsWith(`${CAL}?startDateTime`)) return page([single], 'f1')
      if (path === `${CAL}?$deltatoken=f1`) return page([], 'f2')
      return undefined
    }
    const count = await syncOutlookAccount(deps(), account)
    expect(count).toEqual({ calendars: 1, full: 1, changes: 1 })
    expect(titles()).toEqual(['Lunch@27'])
    expect(getCalendarSyncState(db, 1)!.cursor).toBe(OUTLOOK_BASE + `${CAL}?$deltatoken=f2`)
  })

  it('keeps local ids when an event changes', async () => {
    const before = listEventsInRange(db, WEEK).find((e) => e.title === 'Lunch')!
    route = (path) => {
      if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar' }] }
      if (path === `${CAL}?$deltatoken=d2`) return page([{ ...single, Subject: 'Long lunch', End: at(27, 14) }], 'd3')
      if (path === `${CAL}?$deltatoken=d3`) return page([], 'd3')
      return undefined
    }
    await syncOutlookAccount(deps(), account)
    const after = listEventsInRange(db, WEEK).find((e) => e.title === 'Long lunch')!
    expect(after.id).toBe(before.id)
    expect(after.end - after.start).toBe(2 * H)
  })
})

describe('Outlook calendars over the find limit', () => {
  const day = 24 * H
  const start = NOW - 12 * H - 60 * day
  const limit = (): Response => new Response('{"error":{"code":"ErrorExceededFindCountLimit"}}', { status: 500 })
  const boundary = { ...single, Start: at(26, 0), End: at(26, 1) }
  let full: (from: number, days: number) => object
  let changes: (key: string) => object
  let ranges: number[][]
  let instances: OutlookEvent[]

  beforeEach(() => {
    ranges = []
    instances = []
    full = (from) => page(from === 60 ? [boundary] : [], 'part' + from)
    changes = (key) => key === 'd2' ? limit() : page([], key)
    route = (path) => {
      if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar' }] }
      if (path.startsWith('events/m1/instances?')) return { value: instances }
      if (!path.startsWith(CAL)) return undefined
      const args = new URL(OUTLOOK_BASE + path).searchParams
      const key = args.get('$deltatoken')
      if (key) return changes(key)
      const a = Date.parse(args.get('startDateTime')!)
      const b = Date.parse(args.get('endDateTime')!)
      const from = (a - start) / day
      const days = (b - a) / day
      ranges.push([from, days])
      return days > 30 ? limit() : full(from, days)
    }
  })

  it('splits a refused range again, remembers every position and rolls the week forward', async () => {
    full = (from, days) => from === 60 && days > 15 ? limit() : page(from === 60 ? [boundary] : [], 'part' + from)
    await syncOutlookAccount(deps(), account)
    expect(ranges).toContainEqual([60, 15])
    expect(ranges).toContainEqual([75, 15])
    expect(ranges.at(-1)).toEqual([420, 5])
    expect(titles()).toEqual(['Lunch@26'])
    expect(getCalendarSyncState(db, 1)!.cursor).toBeNull()
    ranges = []
    calls = []
    await syncOutlookAccount(deps(), account)
    expect(ranges).toEqual([])
    expect(calls.filter((p) => p.startsWith(CAL))).toHaveLength(16)
    await syncOutlookAccount({ ...deps(), now: () => NOW + 8 * day }, account)
    expect(ranges[0]).toEqual([8, 30])
    expect(ranges.at(-1)).toEqual([428, 5])
  })

  it('splits the refused change range even if a fresh read of that size would work', async () => {
    await syncOutlookAccount(deps(), account)
    ranges = []
    changes = (key) => key === 'part60' ? limit() : page([], key)
    full = (from) => page([], 'fresh' + from)
    await syncOutlookAccount(deps(), account)
    expect(ranges).toContainEqual([60, 15])
    expect(ranges).toContainEqual([75, 15])
    expect(ranges).not.toContainEqual([60, 30])
    expect(titles()).toEqual([])
  })

  it('keeps a moved event through an old deletion in this read and a later read', async () => {
    full = (from) => page(from === 90 ? [{ ...single, Start: at(57, 12), End: at(57, 13) }] : [], 'part' + from)
    await syncOutlookAccount(deps(), account)
    changes = (key) => {
      if (key === 'part60') return page([boundary], 'moved')
      if (key === 'part90') return page([removed('s1')], 'gone')
      return page([], key)
    }
    await syncOutlookAccount(deps(), account)
    expect(titles()).toEqual(['Lunch@26'])
    changes = (key) => key === 'gone' ? page([removed('s1')], 'late') : page([], key)
    await syncOutlookAccount(deps(), account)
    expect(titles()).toEqual(['Lunch@26'])
    changes = (key) => key === 'moved' ? page([removed('s1')], 'deleted') : page([], key)
    await syncOutlookAccount(deps(), account)
    expect(titles()).toEqual([])
  })

  it('refreshes a series once across parts and drops only the deleted occurrence', async () => {
    full = (from) => page(from === 60 ? [master] : [], 'part' + from)
    instances = [occ('o1', 26), occ('o2', 27)]
    await syncOutlookAccount(deps(), account)
    calls = []
    instances = [{ ...occ('o1', 25), Type: 'Exception' }, occ('o3', 24)]
    changes = (key) => {
      if (key === 'part30') return page([{ ...sparse, Type: 'Exception', Start: at(25, 9), End: at(25, 10) }], 'new')
      if (key === 'part60') return page([removed('o1'), removed('o3'), master], 'old')
      return page([], key)
    }
    await syncOutlookAccount(deps(), account)
    expect(calls.filter((p) => p.startsWith('events/'))).toHaveLength(1)
    expect(listEventsInRange(db, { start, end: start + 425 * day }).map((e) => e.start)).toEqual([
      Date.UTC(2026, 9, 24, 9), Date.UTC(2026, 9, 25, 9)
    ])
  })

  it('commits nothing on a late failure and replaces expired positions with a complete read', async () => {
    await syncOutlookAccount(deps(), account)
    const before = getCalendarSyncState(db, 1)
    changes = (key) => {
      if (key === 'part60') return page([removed('s1')], 'deleted')
      if (key === 'part420') return new Response('', { status: 500 })
      return page([], key)
    }
    await expect(syncOutlookAccount(deps(), account)).rejects.toThrow('Outlook 500 unknown')
    expect(getCalendarSyncState(db, 1)).toEqual(before)
    expect(titles()).toEqual(['Lunch@26'])
    ranges = []
    changes = (key) => key === 'part420' ? new Response('', { status: 410 }) : page([], key)
    full = (from) => page([], 'fresh' + from)
    await syncOutlookAccount({ ...deps(), now: () => NOW + 6 * day }, account)
    expect(ranges).toHaveLength(15)
    expect(titles()).toEqual([])
    ranges = []
    await syncOutlookAccount({ ...deps(), now: () => NOW + 8 * day }, account)
    expect(ranges[0]).toEqual([8, 30])
  })

  it('preserves old data and the first stale time when even a day fails, then clears it on success', async () => {
    const before = getCalendarSyncState(db, 1)
    const ok = full
    full = () => limit()
    for (const now of [NOW, NOW + H])
      await expect(syncOutlookAccount({ ...deps(), now: () => now }, account)).rejects.toThrow('ErrorExceededFindCountLimit')
    expect(ranges).toContainEqual([0, 1])
    expect(getCalendarSyncState(db, 1)!.cursor).toEqual(before!.cursor)
    expect(titles()).toEqual(['Standup@26', 'Standup@27', 'Lunch@27'])
    const stale = (): unknown => db.prepare('SELECT outlook_stale_since FROM calendars').get()
    expect(stale()).toEqual({ outlook_stale_since: NOW })
    full = ok
    await syncOutlookAccount(deps(), account)
    expect(stale()).toEqual({ outlook_stale_since: null })
  })
})

// The write runs inside the fake request: after the sync started reading, before it commits.
describe('syncOutlookAccount during a local write', () => {
  it('keeps an occurrence deleted during a series refetch deleted', async () => {
    route = (path) => {
      if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar' }] }
      if (path === `${CAL}?$deltatoken=d2`) return page([master], 'd3')
      if (path === `${CAL}?$deltatoken=d3`) return page([], 'd3')
      if (path.startsWith('events/m1/instances?')) {
        noteLocalWrite(1)
        deleteEvents(db, 1, ['o2'])
        return { value: [occ('o1', 26), occ('o2', 27)] }
      }
      return undefined
    }
    await syncOutlookAccount(deps(), account)
    expect(titles()).toEqual(['Standup@26', 'Lunch@27'])
  })

  it('keeps an event created during a full sync', async () => {
    db.prepare('UPDATE calendars SET last_full_sync = NULL').run()
    const lines = watchLog()
    const created = { ...single, Id: 'n1', Subject: 'New', Start: at(28, 9), End: at(28, 10) }
    route = (path) => {
      if (path === 'calendars') return { value: [{ Id: 'cal1', Name: 'Calendar' }] }
      if (path.startsWith(`${CAL}?startDateTime`)) {
        // What event-writes.ts store() does.
        noteLocalWrite(1)
        upsertEvents(db, 1, [toRecord(created)], getCalendarSyncState(db, 1)!.generation)
        return page([single], 'f1')
      }
      if (path === `${CAL}?$deltatoken=f1`) return page([], 'f2')
      return undefined
    }
    await syncOutlookAccount(deps(), account)
    expect(titles()).toContain('New@28')
    expect(lines().at(-1)).toBe('Sync skipped for calendar 1: an event changed in the app')
    expect(getCalendarSyncState(db, 1)!.cursor).toBe(OUTLOOK_BASE + `${CAL}?$deltatoken=d2`)
  })
})
