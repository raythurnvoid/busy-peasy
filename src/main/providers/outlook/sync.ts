import { listCalendarSyncStates, saveCategories, saveCursor, syncCalendarList, type CalendarSyncState } from '../../db/accounts'
import { tx, type Db } from '../../db/db'
import { deleteEvents, deleteSeriesInstancesExcept, getRecord, sweepEvents, upsertEvents, type EventRecord } from '../../db/events'
import { cause, log, type SyncCount } from '../../log'
import { localWrites, skipCommit } from '../../sync/local-writes'
import { OUTLOOK_BASE, OutlookAuthError, OutlookHttpError, outlookRequest, type OutlookDeps } from './client'
import { isRemoved, removedId, toRecord, type OutlookEvent } from './map'

export interface OutlookSyncDeps extends OutlookDeps {
  db: Db
  now(): number
}

interface Page<T> {
  value: T[]
  '@odata.nextLink'?: string
  '@odata.deltaLink'?: string
}

interface OutlookCalendar {
  Id: string
  Name: string
  HexColor?: string
  CanEdit?: boolean
  IsDefaultCalendar?: boolean
  AllowedOnlineMeetingProviders?: string[]
}

const DAY = 86_400_000
const WINDOW_PAST = 60 * DAY
const WINDOW_FUTURE = 365 * DAY
// A weekly full sync moves the window forward and removes anything the delta missed.
const REBASELINE = 7 * DAY
const MAX_ROUNDS = 10
const DELTA_PREFER = 'odata.track-changes, odata.maxpagesize=50, outlook.timezone="UTC"'
// Outlook calendars are "Auto" colored, so we pick from Google's palette.
const COLORS = ['#3F51B5', '#33B679', '#8E24AA', '#F4511E', '#039BE5', '#E4C441', '#616161', '#D81B60']

export async function syncOutlookAccount(
  deps: OutlookSyncDeps,
  accountId: number
): Promise<SyncCount> {
  const count = { calendars: 0, full: 0, changes: 0 }
  // Every page: a calendar missing from the list is deleted here, with its events and own reminders.
  const calendars: OutlookCalendar[] = []
  let next: string | undefined = OUTLOOK_BASE + 'calendars'
  while (next) {
    const page: Page<OutlookCalendar> = await outlookRequest<Page<OutlookCalendar>>(deps, next)
    calendars.push(...page.value)
    next = page['@odata.nextLink']
  }
  syncCalendarList(
    deps.db,
    accountId,
    calendars.map((c, i) => ({
      remoteId: c.Id,
      name: c.Name,
      color: c.HexColor || COLORS[i % COLORS.length],
      canEdit: c.CanEdit === true,
      isPrimary: c.IsDefaultCalendar === true,
      // Outlook's usual default. Only shown when creating an event; Outlook applies the mailbox's own setting.
      defaultReminders: [15],
      conference: c.AllowedOnlineMeetingProviders?.includes('TeamsForBusiness') ? 'teams' : null
    }))
  )
  // Category colors live on the mailbox. An undocumented beta path, so any failure keeps the last colors and never
  // fails the sync. A 401 here is not passed on: it would renew the token and run the sync again each time.
  try {
    const master = await outlookRequest<Page<{ DisplayName: string; Color: string }>>(
      deps,
      OUTLOOK_BASE + 'MasterCategories'
    )
    saveCategories(
      deps.db,
      accountId,
      Object.fromEntries(master.value.map((c) => [c.DisplayName, c.Color]))
    )
  } catch (error) {
    log(`Sync of account #${accountId}: Outlook categories not read: ${cause(error)}`)
  }
  let failed: Error | undefined
  for (const calendar of listCalendarSyncStates(deps.db, accountId)) {
    count.calendars++
    await syncCalendar(deps, calendar, count).catch((error) => {
      // outlookRequest already waited for the last two. They are for the whole account.
      const stop = error instanceof OutlookAuthError || error.status === 429 || error.status === 503
      log(
        `Calendar #${calendar.id}: not read: ${cause(error)}. ` +
          (stop ? 'The sync of its account stops here' : 'The other calendars go on')
      )
      if (stop) throw error
      failed ??= error
    })
  }
  if (failed) throw failed
  return count
}

const PART = 30 * DAY

function windowQuery(start: number, end: number): string {
  return `startDateTime=${new Date(start).toISOString()}&endDateTime=${new Date(end).toISOString()}`
}

function overLimit(error: unknown): boolean {
  return error instanceof OutlookHttpError && error.code === 'ErrorExceededFindCountLimit'
}

async function syncCalendar(
  deps: OutlookSyncDeps,
  calendar: CalendarSyncState,
  count: SyncCount
): Promise<void> {
  const writesAtStart = localWrites(calendar.id)
  const now = deps.now()
  const today = Math.floor(now / DAY) * DAY
  const due = calendar.lastFullSync === null || now - calendar.lastFullSync > REBASELINE
  let full = due || (!calendar.cursor && !calendar.outlookParts) || calendar.outlookStaleSince !== null
  const windowStart = full ? today - WINDOW_PAST : calendar.windowStart!
  const windowEnd = full ? today + WINDOW_FUTURE : calendar.windowEnd!
  const parts: NonNullable<CalendarSyncState['outlookParts']> = []
  const latest = new Map<string, EventRecord | null>()
  const series = new Set<string>()

  async function subdivide(start: number, end: number, error: unknown): Promise<void> {
    if (end - start <= DAY) {
      deps.db.prepare('UPDATE calendars SET outlook_stale_since = coalesce(outlook_stale_since, ?) WHERE id = ?')
        .run(now, calendar.id)
      throw error
    }
    const size = end - start > PART ? PART : Math.ceil((end - start) / DAY / 2) * DAY
    for (let at = start; at < end; at += size) await read(at, Math.min(at + size, end))
  }

  async function read(start: number, end: number, cursor?: string): Promise<void> {
    const url = cursor ?? `${OUTLOOK_BASE}calendars/${encodeURIComponent(calendar.remoteId)}/calendarview?${windowQuery(start, end)}`
    let result
    try {
      result = await drain(deps, url)
    } catch (error) {
      if (cursor || !overLimit(error)) throw error
      return subdivide(start, end, error)
    }
    parts.push({ start, end, cursor: result.deltaLink })

    // Last change wins within a range. Across ranges a move can also remove the old copy.
    const changes = new Map<string, EventRecord | null>()
    for (const item of result.items) {
      if (isRemoved(item)) {
        changes.set(removedId(item), null)
        continue
      }
      const event = item as OutlookEvent
      if (event.Type === 'Occurrence' || event.Type === 'Exception') {
        if (event.SeriesMasterId) series.add(event.SeriesMasterId)
        continue
      }
      if (event.Type === 'SeriesMaster') series.add(event.Id)
      changes.set(event.Id, toRecord(event))
    }
    for (const [id, event] of changes) {
      if (!event && (start !== windowStart || end !== windowEnd)) {
        if (latest.get(id)) continue
        const saved = getRecord(deps.db, calendar.id, id)
        if (saved?.seriesRemoteId) {
          series.add(saved.seriesRemoteId)
          continue
        }
        if (saved?.kind === 'master') {
          series.add(id)
          continue
        }
        // A later poll can deliver the deletion after the move already committed.
        if (saved && (saved.start >= end || saved.end <= start)) continue
      }
      latest.set(id, event)
    }
  }

  if (full) {
    const size = calendar.outlookParts || calendar.outlookStaleSince !== null ? PART : windowEnd - windowStart
    for (let at = windowStart; at < windowEnd; at += size) await read(at, Math.min(at + size, windowEnd))
  } else {
    const previous = calendar.outlookParts ?? [{ start: windowStart, end: windowEnd, cursor: calendar.cursor! }]
    for (const part of previous) {
      try {
        await read(part.start, part.end, part.cursor)
      } catch (error) {
        const expired = error instanceof OutlookHttpError && (error.status === 410 || error.code === 'SyncStateNotFound')
        if (!expired && !overLimit(error)) throw error
        // Refresh the whole window before sweeping. A partial replacement would lose moves.
        full = true
        parts.length = 0
        latest.clear()
        series.clear()
        for (const range of previous) {
          if (range === part && overLimit(error)) await subdivide(range.start, range.end, error)
          else await read(range.start, range.end)
        }
        break
      }
    }
  }

  // Deleting one occurrence gives no removal entry, only the master again. So replace the whole series.
  const instances = new Map<string, EventRecord[]>()
  for (const id of series) {
    if (latest.get(id) === null) continue
    try {
      const records = await fetchInstances(deps, id, windowQuery(windowStart, windowEnd))
      // An occurrence can move before its first local save. Its old range may report a removal.
      for (const record of records) latest.delete(record.remoteId)
      instances.set(id, records)
    } catch (error) {
      if (!(error instanceof OutlookHttpError) || error.status !== 404) throw error
      latest.set(id, null)
    }
  }

  if (skipCommit(calendar.id, writesAtStart)) return
  const generation = full ? calendar.generation + 1 : calendar.generation
  count.changes +=
    latest.size + [...instances.values()].reduce((n, records) => n + records.length, 0)
  if (full) count.full++
  tx(deps.db, () => {
    const db = deps.db
    upsertEvents(db, calendar.id, [...latest.values()].filter((r) => r !== null), generation)
    for (const [id, records] of instances) {
      upsertEvents(db, calendar.id, records, generation)
      deleteSeriesInstancesExcept(db, calendar.id, id, records.map((r) => r.remoteId))
    }
    deleteEvents(db, calendar.id, [...latest].filter(([, r]) => r === null).map(([id]) => id))
    if (full) sweepEvents(db, calendar.id, generation)
    saveCursor(db, calendar.id, {
      cursor: parts.length === 1 ? parts[0].cursor : null,
      outlookParts: parts.length === 1 ? null : parts,
      windowStart,
      windowEnd,
      // Rebuilding an expired position in the old window must not postpone the weekly shift.
      lastFullSync: full && windowStart === today - WINDOW_PAST ? now : calendar.lastFullSync,
      generation
    })
  })
}

// A delta comes in rounds: follow nextLink pages, then the deltaLink, until a round has no items.
async function drain(deps: OutlookSyncDeps, url: string): Promise<{ items: object[]; deltaLink: string }> {
  const items: object[] = []
  let deltaLink = url
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let next: string | undefined = deltaLink
    let count = 0
    while (next) {
      const page: Page<object> = await outlookRequest<Page<object>>(deps, next, { prefer: DELTA_PREFER })
      items.push(...page.value)
      count += page.value.length
      next = page['@odata.nextLink']
      if (!next) {
        if (!page['@odata.deltaLink']) throw new Error('Outlook delta page has no deltaLink')
        deltaLink = page['@odata.deltaLink']
      }
    }
    if (count === 0) break
  }
  return { items, deltaLink }
}

async function fetchInstances(deps: OutlookSyncDeps, seriesId: string, window: string): Promise<EventRecord[]> {
  const records: EventRecord[] = []
  let next: string | undefined = `${OUTLOOK_BASE}events/${encodeURIComponent(seriesId)}/instances?${window}`
  while (next) {
    const page: Page<OutlookEvent> = await outlookRequest<Page<OutlookEvent>>(deps, next)
    records.push(...page.value.map((e) => toRecord(e, deps.getToken()?.upn)))
    next = page['@odata.nextLink']
  }
  return records
}
