import type { Api, EventInput, EventRef, EventReminder, GuestEdit, GuestInput, Repeat, Scope } from '../shared/api'
import { GOOGLE_COLORS } from '../shared/colors'
import { GUEST_FLAGS, MAX_GUESTS, canChangeTime, hasOwnCall, isEmail, isInvite, isOwnSeries } from '../shared/events'
import { MAX_REMINDERS, MAX_REMINDER_MINUTES, MIN_ALL_DAY_MINUTES } from '../shared/reminders'
import { MAX_COUNT, MAX_INTERVAL, dayOf, fitsDate } from '../shared/repeat'
import { isZone } from '../shared/zones'
import { getAccount, getCalendarAccount, listCalendars, setCalendarVisible } from './db/accounts'
import type { Db } from './db/db'
import { getEvent, getEventDetails, getRecord, type EventRecord } from './db/events'
import { createEvent, deleteEvent, respondEvent, updateEvent, type Sessions } from './event-writes'
import { agentName, cause, log } from './log'
import { getOutlookSchedule } from './providers/outlook/schedule'
import { OWN_KEYS, type EventChange } from './providers/write'
import type { ReminderScheduler } from './reminders'

const EVENTS = { accounts: false, calendars: false, events: true, reminders: false, settings: false }
const DATE = /^\d{4}-\d{2}-\d{2}$/
const TIME_KEYS = ['start', 'end', 'allDay', 'startDate', 'endDate'] as const
// For the log: the only words of a change that it may show.
const LOGGED_FIELDS: (keyof EventInput)[] = [
  'title',
  ...TIME_KEYS,
  'location',
  'description',
  'reminders',
  'guests',
  'guestsCanModify',
  'guestsCanInviteOthers',
  'guestsCanSeeOtherGuests',
  'conference',
  'timeZone',
  'endTimeZone',
  'repeat',
  'colorKey'
]
const FREQS = ['daily', 'weekly', 'monthly', 'yearly']
const MONTHLY = ['day', 'weekday', 'last']
const SCOPES = ['event', 'following', 'series']
// A series write waits this long at most for the sync that brings its new rows.
const SERIES_WAIT_MS = 20_000
// Free/busy: people and days in one read. Microsoft Graph takes at most 62 days.
const MAX_SCHEDULES = 20
const MAX_SCHEDULE_RANGE = 62 * 24 * 3600_000

// The renderer is trusted less than main: check every argument before it reaches the DB or a provider.
export function validEvent(ref: number | EventRef): boolean {
  return Number.isSafeInteger(typeof ref === 'number' ? ref : ref?.id)
}

export function check(ok: boolean): void {
  if (!ok) throw new Error('Invalid arguments')
}

// All-day events carry their dates; start and end must be UTC midnight of those dates.
function checkEvent(e: Omit<EventInput, 'calendarId' | 'guests'>): void {
  check(typeof e.title === 'string' && typeof e.location === 'string' && typeof e.description === 'string')
  check(Number.isSafeInteger(e.start) && Number.isSafeInteger(e.end) && e.end > e.start && typeof e.allDay === 'boolean')
  if (e.allDay) {
    check(DATE.test(e.startDate ?? '') && DATE.test(e.endDate ?? ''))
    check(e.start === Date.parse(e.startDate + 'T00:00:00Z') && e.end === Date.parse(e.endDate + 'T00:00:00Z'))
  } else {
    check(e.startDate === null && e.endDate === null)
  }
}

// Returns clean copies, so nothing else the renderer sent gets stored. Only all-day events take "on the same day" (below 0).
export function cleanReminders(list: unknown, allDay = false): EventReminder[] {
  check(Array.isArray(list) && list.length <= MAX_REMINDERS)
  return (list as EventReminder[]).map((r) => {
    check(typeof r === 'object' && r !== null && typeof r.alarm === 'boolean')
    check(Number.isSafeInteger(r.minutes) && r.minutes >= (allDay ? MIN_ALL_DAY_MINUTES : 0) && r.minutes <= MAX_REMINDER_MINUTES)
    return { minutes: r.minutes, alarm: r.alarm }
  })
}

// A clean copy of a rule that can start on the date (YYYY-MM-DD in the series' zone).
function cleanRepeat(r: unknown, date: string): Repeat {
  check(typeof r === 'object' && r !== null)
  const { freq, interval, days, monthly, until, count } = r as Repeat
  check(FREQS.includes(freq) && MONTHLY.includes(monthly))
  check(Number.isSafeInteger(interval) && interval >= 1 && interval <= MAX_INTERVAL)
  check(Array.isArray(days) && days.every((d) => Number.isSafeInteger(d) && d >= 0 && d <= 6))
  check(until === null || (typeof until === 'string' && DATE.test(until)))
  check(count === null || (Number.isSafeInteger(count) && count >= 1 && count <= MAX_COUNT))
  check(until === null || count === null)
  const clean: Repeat = {
    freq,
    interval,
    days: freq === 'weekly' ? [...new Set(days)].sort((a, b) => a - b) : [],
    monthly: freq === 'monthly' ? monthly : 'day',
    until,
    count
  }
  check(fitsDate(clean, date))
  return clean
}

// Only the user's own series takes "This and following" and "All events".
function checkScope(scope: unknown, event: NonNullable<ReturnType<typeof getEvent>>): Scope {
  check(scope === undefined || SCOPES.includes(scope as Scope))
  if (scope === undefined || scope === 'event') return 'event'
  check(isOwnSeries(event))
  return scope as Scope
}

// Providers compare emails in any case, so each one may come only once.
function checkOnce(emails: string[]): void {
  check(new Set(emails.map((email) => email.toLowerCase())).size === emails.length)
}

// A guest the event already has keeps the address the provider stored: Outlook can store none ('') or a non-email one
// (an X500 address). The providers only compare it, so any short string is safe.
const isStored = (email: string): boolean => email.length <= 320

// own: the organizer and the user, lower case. They are never guests, so they are left out. valid: isEmail for new
// guests, isStored for guests the event has.
function cleanGuests(list: unknown, own: string[], valid: (email: string) => boolean): GuestInput[] {
  check(Array.isArray(list) && list.length <= MAX_GUESTS)
  const guests = (list as GuestInput[]).map((g) => {
    check(typeof g === 'object' && g !== null && typeof g.email === 'string' && valid(g.email) && typeof g.optional === 'boolean')
    return { email: g.email, optional: g.optional }
  })
  checkOnce(guests.map((g) => g.email))
  return guests.filter((g) => !own.includes(g.email.toLowerCase()))
}

function cleanGuestEdit(edit: unknown, own: string[]): GuestEdit {
  check(typeof edit === 'object' && edit !== null)
  const { add, set, remove } = edit as GuestEdit
  check(Array.isArray(remove) && remove.every((email) => typeof email === 'string' && isStored(email)))
  const clean = {
    add: cleanGuests(add, own, isEmail),
    set: cleanGuests(set, own, isStored),
    remove: remove.filter((email) => !own.includes(email.toLowerCase()))
  }
  checkOnce([...clean.add, ...clean.set].map((g) => g.email).concat(clean.remove))
  return clean
}

// The provider fields for a color the user picked: a key of the calendar's colors, or null for the calendar's own.
// record: the event as stored, null for a new one. Google's Default also takes off a classic color; Outlook's
// takes off only the categories that have a color, from Outlook's latest list. series: "This and following" or
// "All events". Google's stored series master is not kept up to date (the sync reads single events), so then nothing is
// compared with stored data and the fields are always sent.
function colorChange(db: Db, calendarId: number, key: unknown, record: EventRecord | null, series = false): EventChange {
  const calendar = listCalendars(db).find((c) => c.id === calendarId)
  check(!!calendar && calendar.colors.length > 0 && (key === null || calendar.colors.some((c) => c.key === key)))
  const color = key as string | null
  if (getCalendarAccount(db, calendarId)!.provider === 'outlook') {
    return { categories: { first: color, remove: color === null ? calendar!.colors.map((c) => c.key) : [] } }
  }
  // The key passed the check above, so it is a label unless it is a classic id: label ids are long, never '1'-'11'.
  if (color !== null && GOOGLE_COLORS[color] === undefined) return !series && record?.eventLabelId === color ? {} : { label: color }
  // A classic color id or Default: the label comes off too, as it would win over the id.
  if (series) return { label: '', colorId: color }
  const change: EventChange = record?.eventLabelId ? { label: '' } : {}
  if (record?.eventLabelId || (record?.colorId ?? null) !== color) change.colorId = color
  return change
}

type CalendarApi = Pick<Api<number | EventRef>,
  'getFreeBusy' | 'setCalendarVisible' | 'createEvent' | 'updateEvent' | 'deleteEvent' | 'respondEvent'
>

export function calendarApi(
  sessions: Sessions,
  scheduler: { syncNow(): void; syncAccount(id: number): Promise<void> },
  reminders?: Pick<ReminderScheduler, 'check'>,
  notifyDataChanged?: typeof import('./ipc').notifyDataChanged
): CalendarApi {
  const { db, withOutlook } = sessions
  // One line for each change, from an agent or the app window. Never the text of the event.
  function logged<A extends [number | EventRef | EventInput, ...unknown[]], T>(
    name: string,
    run: (...args: A) => Promise<T>
  ): (...args: A) => Promise<T> {
    return async (...args) => {
      const [target, detail] = args
      const isNew = name === 'createEvent'
      const id =
        !isNew && validEvent(target as EventRef)
          ? typeof target === 'number'
            ? target
            : (target as EventRef).id
          : null
      const calendarId = isNew
        ? (target as EventInput)?.calendarId
        : id !== null && getEvent(db, id)?.calendarId
      const calendar = Number.isSafeInteger(calendarId)
        ? getCalendarAccount(db, calendarId as number)
        : null
      // Only the names of the fields, or the answer to an invite.
      const names =
        name === 'updateEvent'
          ? LOGGED_FIELDS.filter((field) => Object.hasOwn(detail ?? {}, field)).join(', ')
          : ['accepted', 'declined', 'tentative'].find((answer) => answer === detail)
      const line =
        `Change by ${agentName.getStore() ?? 'the app window'}: ${name}${id === null ? '' : ' #' + id}${names ? ` (${names})` : ''}` +
        (calendar ? `, calendar #${calendarId} of ${calendar.email}` : '')
      try {
        const result = await run(...args)
        log(line + ': ok')
        return result
      } catch (error) {
        log(`${line}: failed: ${cause(error)}`)
        throw error
      }
    }
  }

  const api: CalendarApi = {
    getFreeBusy: async (accountId, emails, range) => {
      check(Number.isSafeInteger(accountId) && Array.isArray(emails) && emails.length >= 1 && emails.length <= MAX_SCHEDULES)
      check(emails.every((email) => typeof email === 'string' && isEmail(email)))
      checkOnce(emails)
      check(Number.isSafeInteger(range?.start) && Number.isSafeInteger(range?.end))
      check(range.end > range.start && range.end - range.start <= MAX_SCHEDULE_RANGE)
      const account = getAccount(db, accountId)
      check(account !== null)
      if (account!.provider !== 'outlook') throw new Error('Free/busy needs a Microsoft 365 account.')
      return withOutlook(db, account!, (deps) => getOutlookSchedule(deps, emails, range.start, range.end))
    },
    setCalendarVisible: async (calendarId, visible) => {
      check(Number.isSafeInteger(calendarId) && typeof visible === 'boolean')
      setCalendarVisible(db, calendarId, visible)
      notifyDataChanged?.({ accounts: false, calendars: true, events: true, reminders: false, settings: false })
    },
    createEvent: async (input, notify) => {
      check(typeof input === 'object' && input !== null && Number.isSafeInteger(input.calendarId))
      check(notify === undefined || typeof notify === 'boolean')
      const { calendarId, title, start, end, allDay, startDate, endDate, location, description, conference, timeZone, endTimeZone } = input
      const wanted = input.reminders === undefined ? undefined : cleanReminders(input.reminders, allDay === true)
      const clean: EventInput = { calendarId, title, start, end, allDay, startDate, endDate, location, description, reminders: wanted }
      checkEvent(clean)
      // A missing calendar fails in createEvent, with its own message.
      const calendar = getCalendarAccount(db, calendarId)
      if (input.guests !== undefined) clean.guests = cleanGuests(input.guests, [calendar?.email.toLowerCase() ?? ''], isEmail)
      for (const key of GUEST_FLAGS) {
        if (input[key] === undefined) continue
        check(typeof input[key] === 'boolean' && calendar?.provider === 'google')
        clean[key] = input[key]
      }
      if (conference !== undefined) {
        check(typeof conference === 'boolean' && (!conference || !!calendar?.conference))
        clean.conference = conference
      }
      if (timeZone !== undefined || endTimeZone !== undefined) {
        check(isZone(timeZone) && (endTimeZone === undefined || isZone(endTimeZone)) && !allDay)
        clean.timeZone = timeZone
        clean.endTimeZone = endTimeZone ?? timeZone
      }
      if (input.repeat !== undefined) {
        // Google needs a zone for a timed series, and Outlook must not get UTC for one, so the dialog always sends it.
        check(allDay || clean.timeZone !== undefined)
        clean.repeat = cleanRepeat(input.repeat, dayOf(clean, clean.timeZone ?? 'UTC').date)
      }
      const color = input.colorKey === undefined ? {} : colorChange(db, calendarId, input.colorKey, null)
      const event = await createEvent(sessions, clean, notify, color).finally(() => {
        notifyDataChanged?.(EVENTS)
        // Fills in what the create answer lacks, e.g. Google's default reminder. Also on failure: a write counted
        // before an error makes a running sync skip.
        void scheduler.syncNow()
      })
      if (wanted) reminders?.check()
      return event
    },
    updateEvent: async (eventId, patch, options = {}) => {
      check(
        validEvent(eventId) &&
          typeof patch === 'object' &&
          patch !== null &&
          typeof options === 'object' &&
          options !== null
      )
      const { notify } = options
      check(notify === undefined || typeof notify === 'boolean')
      // A partial text edit merges into the current row. A move or series decision needs its original version.
      const current = getEvent(
        db,
        eventId,
        patch.start !== undefined || patch.end !== undefined || (options.scope ?? 'event') !== 'event'
          ? 'version'
          : undefined
      )
      // A sync can remove it while a drag's Undo or the send-updates question waits.
      if (current === null) throw new Error('This event no longer exists.')
      // A canceled meeting can only be removed. A sync can cancel it while the edit dialog is open, so say why.
      if (current.cancelled) throw new Error('This event was canceled.')
      const scope = checkScope(options.scope, current)
      const next = { ...current, ...patch }
      checkEvent(next)
      // Send only what changed. Times always go together.
      const change: EventChange = {}
      if (next.title !== current.title) change.title = next.title
      if (next.location !== current.location) change.location = next.location
      if (next.description !== current.description) change.description = next.description
      if (TIME_KEYS.some((k) => next[k] !== current[k])) change.times = next
      // A picked zone keeps the wall time, so it travels with the times, also when the moment did not change.
      if (patch.timeZone !== undefined || patch.endTimeZone !== undefined) {
        check(isZone(patch.timeZone) && (patch.endTimeZone === undefined || isZone(patch.endTimeZone)) && !next.allDay)
        change.times = next
        change.timeZone = patch.timeZone
        change.endTimeZone = patch.endTimeZone ?? patch.timeZone
      }
      if (change.times && !canChangeTime(current)) throw new Error('Only the organizer can change the time.')
      if (patch.guests !== undefined || GUEST_FLAGS.some((k) => patch[k] !== undefined) || patch.conference !== undefined) {
        if (!current.isOrganizer) throw new Error('Only the organizer can change the guests.')
        const record = getRecord(db, current.calendarId, current.remoteId)!
        const calendar = getCalendarAccount(db, current.calendarId)!
        // The dialog sends its own edit, not the whole list: the stored list may be older or newer than the one it showed.
        if (patch.guests !== undefined) {
          const own = [calendar.email, record.organizerEmail ?? ''].filter((email) => email !== '').map((email) => email.toLowerCase())
          const edit = cleanGuestEdit(patch.guests, own)
          if (edit.add.length + edit.set.length + edit.remove.length > 0) change.guests = edit
        }
        for (const key of GUEST_FLAGS) {
          if (patch[key] === undefined) continue
          check(typeof patch[key] === 'boolean' && calendar.provider === 'google')
          if (patch[key] !== record[key]) change[key] = patch[key]
        }
        if (patch.conference !== undefined) {
          check(typeof patch.conference === 'boolean' && (patch.conference ? calendar.conference !== null : calendar.provider === 'google'))
          // A link in the text is not a call the provider can remove: saying "saved" would be wrong.
          if (!patch.conference && current.joinUrl !== null && !hasOwnCall(current)) {
            throw new Error('This video call link is in the description or location. Remove it there.')
          }
          // Added only to an event without a link, removed only from one with a link.
          if (patch.conference === (current.joinUrl === null)) change.conference = patch.conference
        }
      }
      if (patch.repeat !== undefined) {
        // A new rule is for this and later events, or all of them. Never null ("Does not repeat"): Google would delete
        // every other event of the series, past ones too.
        check(scope !== 'event')
        const zone = change.timeZone ?? getEventDetails(db, eventId)!.timeZone ?? 'UTC'
        change.repeat = cleanRepeat(patch.repeat, dayOf(next, zone).date)
      }
      if (patch.colorKey !== undefined) {
        const record = getRecord(db, current.calendarId, current.remoteId)
        Object.assign(change, colorChange(db, current.calendarId, patch.colorKey, record, scope !== 'event'))
      }
      // Reminders and colors alone never split a series: the new one would invite every guest again.
      check(scope !== 'following' || Object.keys(change).some((k) => !OWN_KEYS.includes(k)))
      // After the other keys, so the flag alone never makes a provider call.
      if (notify === false && Object.keys(change).length > 0) change.notify = false
      const wanted = patch.reminders === undefined ? undefined : cleanReminders(patch.reminders, next.allDay === true)
      const accountId = getCalendarAccount(db, current.calendarId)!.accountId
      let synced: Promise<void> | undefined
      const event = await updateEvent(sessions, eventId, change, wanted, scope).finally(() => {
        notifyDataChanged?.(EVENTS)
        // Also on failure: a conflict stores the server's version, which makes a running sync skip. A series write waits
        // for this account's sync below, so it starts that one and not a run that may take the account too soon.
        if (scope === 'event') void scheduler.syncNow()
        else synced = scheduler.syncAccount(accountId)
      })
      if (wanted) reminders?.check()
      if (scope === 'event') return event
      // Google gives every event new ids after a series time change, and a split ends this one, so the rows come from the
      // sync of this account. null: the event has another id now.
      await Promise.race([synced, new Promise((resolve) => setTimeout(resolve, SERIES_WAIT_MS))])
      const saved = getEvent(db, current.id)
      return saved?.target.key === current.target.key ? saved : null
    },
    deleteEvent: async (eventId, options = {}) => {
      check(validEvent(eventId) && typeof options === 'object' && options !== null)
      const { notify } = options
      check(notify === undefined || typeof notify === 'boolean')
      const current = getEvent(db, eventId, 'time')
      if (current === null) throw new Error('This event no longer exists.')
      await deleteEvent(sessions, eventId, notify, checkScope(options.scope, current)).finally(() => {
        notifyDataChanged?.(EVENTS)
        // Also on failure: a write counted before an error makes a running sync skip.
        void scheduler.syncNow()
      })
    },
    respondEvent: async (eventId, answer, scope) => {
      check(
        validEvent(eventId) &&
          (answer === 'accepted' || answer === 'declined' || answer === 'tentative')
      )
      check(scope === 'event' || scope === 'series')
      const current = getEvent(db, eventId, 'time')
      // A sync can remove or cancel the meeting while the popover or the Undo toast is open, so say why.
      if (current === null) throw new Error('This event no longer exists.')
      if (current.cancelled) throw new Error('This event was canceled.')
      check(isInvite(current) && (scope === 'event' || current.seriesRemoteId !== null))
      await respondEvent(sessions, eventId, answer, scope).finally(() => {
        notifyDataChanged?.(EVENTS)
        // Brings a series answer, and also runs on failure: a write counted before an error makes a running sync skip.
        void scheduler.syncNow()
      })
      // A declined meeting stops ringing now, not at the next check.
      reminders?.check()
    }
  }
  api.createEvent = logged('createEvent', api.createEvent)
  api.updateEvent = logged('updateEvent', api.updateEvent)
  api.deleteEvent = logged('deleteEvent', api.deleteEvent)
  api.respondEvent = logged('respondEvent', api.respondEvent)
  return api
}
