import { ALL_DAY_SLACK } from '../../../shared/reminders'
import { listCalendarSyncStates, saveCursor, saveLabels, syncCalendarList, type CalendarSyncState } from '../../db/accounts'
import { tx, type Db } from '../../db/db'
import { deleteEvents, sweepEvents, upsertEvents, type EventRecord } from '../../db/events'
import { cause, log, type SyncCount } from '../../log'
import { localWrites, skipCommit } from '../../sync/local-writes'
import { GOOGLE_BASE, GoogleAuthError, GoogleHttpError, googleRequest, isRateLimit, type GoogleDeps } from './client'
import { popups, toRecord, type GoogleEvent } from './map'

export interface GoogleSyncDeps extends GoogleDeps {
  db: Db
  now(): number
  server?: 'read' | 'full'
  signal?: AbortSignal
}

interface GoogleCalendar {
  id: string
  summary?: string
  summaryOverride?: string
  backgroundColor?: string
  accessRole?: string
  primary?: boolean
  deleted?: boolean
  defaultReminders?: { method?: string; minutes?: number }[]
  conferenceProperties?: { allowedConferenceSolutionTypes?: string[] }
  timeZone?: string
}

interface GoogleLabels {
  labelProperties?: { eventLabels?: { id: string; name?: string; backgroundColor?: string }[] }
}

interface ListPage<T> {
  items?: T[]
  nextPageToken?: string
  nextSyncToken?: string
}

const DAY = 86_400_000
const WINDOW_PAST = 60 * DAY
const WINDOW_FUTURE = 365 * DAY
// A weekly full sync moves the window forward.
const REBASELINE = 7 * DAY

// Do not accept a partial page as a complete server snapshot.
function checkPage(page: ListPage<unknown>, seen: Set<string>): void {
  const token = page.nextPageToken
  if (!!token === !!page.nextSyncToken || (token && seen.has(token))) throw new Error('Invalid Google page')
  if (token) seen.add(token)
}

export async function syncGoogleAccount(
  deps: GoogleSyncDeps,
  accountId: number
): Promise<SyncCount> {
  const count = { calendars: 0, full: 0, changes: 0 }
  const calendars: GoogleCalendar[] = []
  const seen = new Set<string>()
  let pageToken: string | undefined
  do {
    const query = new URLSearchParams({ maxResults: '250', ...(pageToken && { pageToken }) })
    if (deps.server) query.set('showHidden', 'true')
    const page = await googleRequest<ListPage<GoogleCalendar>>(deps, `${GOOGLE_BASE}users/me/calendarList?${query}`)
    if (deps.server) checkPage(page, seen)
    calendars.push(...(page.items ?? []))
    pageToken = page.nextPageToken
  } while (pageToken)

  const live = calendars.filter((c) => !c.deleted)
  deps.signal?.throwIfAborted()
  if (deps.server && (!live.some((c) => c.primary) || live.some((c) => !c.id)))
    throw new Error('Incomplete calendar list')
  syncCalendarList(
    deps.db,
    accountId,
    live.map((c) => ({
      remoteId: c.id,
      name: c.summaryOverride ?? c.summary ?? c.id,
      color: c.backgroundColor ?? '#039BE5',
      canEdit: deps.server !== 'read' && (c.accessRole === 'owner' || c.accessRole === 'writer'),
      isPrimary: c.primary === true,
      defaultReminders: popups(c.defaultReminders),
      conference: c.conferenceProperties?.allowedConferenceSolutionTypes?.includes('hangoutsMeet') ? 'meet' : null,
      timeZone: c.timeZone
    }))
  )
  let failed: Error | undefined
  for (const calendar of listCalendarSyncStates(deps.db, accountId)) {
    // A renewal that fails hits every calendar, so it ends the sync here.
    await deps.getAccessToken()
    // Labels are Google's event colors, only needed where the user can pick one. A sign-in from before the labels scope
    // gets 403 insufficientPermissions: the classic colors then. Other errors keep the last labels; a token or network
    // error fails the events read next anyway.
    if (calendar.canEdit) {
      try {
        const url = `${GOOGLE_BASE}calendars/${encodeURIComponent(calendar.remoteId)}?fields=labelProperties`
        const labels = (await googleRequest<GoogleLabels>(deps, url)).labelProperties?.eventLabels ?? []
        // The color goes into CSS and textOn, so only #rrggbb. A label with no id would fail the insert, and so every sync.
        const valid = labels.filter((l) => typeof l.id === 'string' && /^#[0-9a-f]{6}$/i.test(l.backgroundColor ?? ''))
        saveLabels(deps.db, calendar.id, valid.map((l) => ({ id: l.id, name: l.name ?? '', color: l.backgroundColor! })))
      } catch (error) {
        if (!(error instanceof GoogleHttpError)) throw error
        if (error.status === 403 && error.reason === 'insufficientPermissions') saveLabels(deps.db, calendar.id, null)
      }
    }
    count.calendars++
    await syncCalendar(deps, calendar, count).catch((error) => {
      const stop = error instanceof GoogleAuthError || isRateLimit(error) || deps.signal?.aborted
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

async function syncCalendar(
  deps: GoogleSyncDeps,
  calendar: CalendarSyncState,
  count: SyncCount
): Promise<void> {
  const due = calendar.lastFullSync === null || deps.now() - calendar.lastFullSync > REBASELINE
  if (!calendar.cursor || due) return runSync(deps, calendar, true, count)
  try {
    await runSync(deps, calendar, false, count)
  } catch (error) {
    // 410: the sync token expired, so a full sync is required.
    if (!(error instanceof GoogleHttpError) || error.status !== 410) throw error
    // The token of a holiday calendar is as old as its last change. After some weeks Google refuses it, and a full sync
    // gives the same token again. One full sync a day is enough there.
    const isHoliday = calendar.remoteId.endsWith('#holiday@group.v.calendar.google.com')
    if (isHoliday && deps.now() - calendar.lastFullSync! < DAY) return
    log(`Calendar #${calendar.id}: the saved sync token is refused: ${cause(error)}. Reading it in full`)
    await runSync(deps, calendar, true, count)
  }
}

async function runSync(
  deps: GoogleSyncDeps,
  calendar: CalendarSyncState,
  full: boolean,
  count: SyncCount
): Promise<void> {
  // Before the first request: a local write after this may be newer than what we read.
  const writesAtStart = localWrites(calendar.id)
  const now = deps.now()
  const today = Math.floor(now / DAY) * DAY
  const windowStart = full ? today - WINDOW_PAST : calendar.windowStart!
  const windowEnd = full ? today + WINDOW_FUTURE : calendar.windowEnd!
  const generation = full ? calendar.generation + 1 : calendar.generation
  // A sync token cannot be combined with timeMin/timeMax, so incremental results can fall outside the window.
  // Google uses the calendar zone for date-only events. The server displays them in its own zone.
  const margin = deps.server ? 2 * ALL_DAY_SLACK : 0
  const base: Record<string, string> = full
    ? {
        timeMin: new Date(windowStart - margin).toISOString(),
        timeMax: new Date(windowEnd + margin).toISOString()
      }
    : { syncToken: calendar.cursor! }

  const latest = new Map<string, EventRecord | null>()
  const seen = new Set<string>()
  let pageToken: string | undefined
  let syncToken: string | undefined
  do {
    const query = new URLSearchParams({ singleEvents: 'true', maxResults: '2500', ...base, ...(pageToken && { pageToken }) })
    const page = await googleRequest<ListPage<GoogleEvent>>(
      deps,
      `${GOOGLE_BASE}calendars/${encodeURIComponent(calendar.remoteId)}/events?${query}`
    )
    if (deps.server) checkPage(page, seen)
    for (const event of page.items ?? []) {
      // Cancelled entries only promise an id. Deleting a series id also deletes its instances.
      const record = event.status === 'cancelled' ? null : toRecord(event)
      if (deps.server && (!event.id || (record && !(record.end >= record.start))))
        throw new Error('Invalid event')
      const slack = deps.server && record?.allDay ? ALL_DAY_SLACK : 0
      latest.set(
        event.id,
        record && record.end > windowStart - slack && record.start < windowEnd + slack
          ? record
          : null
      )
    }
    pageToken = page.nextPageToken
    syncToken = page.nextSyncToken
  } while (pageToken)
  if (!syncToken) throw new Error('Google events list has no sync token')

  deps.signal?.throwIfAborted()
  if (skipCommit(calendar.id, writesAtStart)) return
  count.changes += latest.size
  if (full) count.full++
  tx(deps.db, () => {
    upsertEvents(deps.db, calendar.id, [...latest.values()].filter((r) => r !== null), generation)
    deleteEvents(deps.db, calendar.id, [...latest].filter(([, r]) => r === null).map(([id]) => id))
    if (full) sweepEvents(deps.db, calendar.id, generation)
    saveCursor(deps.db, calendar.id, {
      cursor: syncToken,
      windowStart,
      windowEnd,
      lastFullSync: full ? now : calendar.lastFullSync,
      generation
    })
  })
}
