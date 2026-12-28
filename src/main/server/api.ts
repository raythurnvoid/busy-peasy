import { createHmac } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Range } from '../../shared/api'
import { allDayFireAt } from '../../shared/reminders'
import { cleanName, withLocalTimes } from '../agent'
import { getAccount, getCalendarAccount, listAccounts, listCalendars } from '../db/accounts'
import {
  getEvent,
  getEventDetails,
  getRecord,
  listEventsInRange,
  listPeople,
  listProgramEvents,
  MAX_WORDS,
  searchEvents
} from '../db/events'
import { getSettings } from '../db/settings'
import { cause, log } from '../log'
import { outlookSeries } from '../providers/outlook/write'
import type { Google } from './google'
import { id, type Body, type SignIns } from './sign-in'
import { command, Failure, hash, own, randomToken, requireValid, type Client, type Store } from './store'

const time = { type: ['string', 'number'], about: 'Epoch ms or ISO time. Include the UTC offset.' }
const eventId = { type: 'integer', about: 'Event ID.' }
const accountId = { type: 'integer', about: 'Account ID.' }
const requestId = { type: 'string', about: 'ID from startSignIn.' }
const provider = { type: 'string', about: 'google' }
const via = {
  type: 'string',
  optional: true,
  about: 'Use ssh for a sign-in over SSH. Omit for the paired Linux page. Legacy private, public and local need extra settings.'
}
const method = (about: string, params = {}): object => ({ about, params, write: false })
const methods = {
  listAccounts: method('Check account IDs, status and last successful sync.'),
  listCalendars: method('List read-only calendars and their synced date ranges.'),
  listEvents: method(
    'Visible events overlapping [start,end), up to 430 days. Warnings mean availability is unknown.',
    { start: time, end: time }
  ),
  searchEvents: method(
    'Search cached events. If more is true, only the closest 200 matches are shown.',
    {
      text: { type: 'string', about: 'Up to 10 words and 200 characters.' }
    }
  ),
  getEventDetails: method('Read guests, body, link and time zone.', { eventId }),
  getSeries: method('Read the repeat rule.', { eventId }),
  listPeople: method('Find people in cached events.', { accountId }),
  getSettings: method('Read calendar settings.'),
  syncNow: method('Request a sync. Check listAccounts for completion.'),
  startSignIn: method(
    'Another way to add Google (provider) or reconnect (accountId). Easier: run busy-peasy login name@gmail.com on this server. ' +
      'Outlook has only the command busy-peasy login outlook. ' +
      'With via ssh run login.mjs request over SSH from the laptop with the request ID. Poll getSignIn for the link. ' +
      'Command: https://github.com/raythurnvoid/busy-peasy/blob/main/docs/google-login.md',
    { provider: { ...provider, optional: true }, accountId: { ...accountId, optional: true }, via }
  ),
  addAccount: method('Add Google, the same as startSignIn.', { provider, via }),
  getSignIn: method('Check every five seconds. Done means saved. Check sync separately.', {
    requestId
  }),
  cancelSignIn: method('Cancel your waiting request or an unfinished remote login.', { requestId })
}
// They need the private page or SSH as an administrator.
const pageOnly = ['startSignIn', 'addAccount', 'getSignIn', 'cancelSignIn']
const offered = Object.entries(methods).filter(([name]) => !own || !pageOnly.includes(name))
const writes = ['createEvent', 'updateEvent', 'deleteEvent', 'respondEvent', 'setCalendarVisible']
const desktop = [
  'getState',
  'navigate',
  'openEvent',
  'search',
  'openSettings',
  'snapshot',
  'screenshot',
  'openNewEvent',
  'editEvent',
  'click',
  'fill',
  'press',
  'listReminders'
]

function rangeOf(body: Body, program: boolean): Range {
  const ms = (v: unknown): number => {
    if (!program && typeof v === 'string' && /^\d{4}-\d\d-\d\d(?:T.*)?$/.test(v)) {
      const date = v.slice(0, 10)
      requireValid(
        Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date)
      )
      v = Date.parse(v)
    }
    requireValid(typeof v === 'number' && Number.isSafeInteger(v) && Math.abs(v) <= 8.64e15)
    return v
  }
  const start = ms(body.start)
  const end = ms(body.end)
  requireValid(end > start && end - start <= (program ? 32 : 430) * 86_400_000)
  return { start, end }
}

export function warnings(store: Store, google: Google, range?: Range, only?: number): object[] {
  const accounts = listAccounts(store.db).filter((a) => only === undefined || a.id === only)
  if (!accounts.length) return [{ code: 'no-accounts' }]
  const calendars = listCalendars(store.db)
  const missing = store.missing()
  const result: object[] = []
  for (const { id, status, lastSyncAt } of accounts) {
    const warn = (code: string): void => {
      result.push({ accountId: id, code, lastSyncAt })
    }
    if (status === 'needs-sign-in') warn('needs-sign-in')
    else if (status === 'error') warn('sync-error')
    else if (lastSyncAt === null) warn('never-synced')
    else if (!google.current(id) || status === 'syncing') warn('sync-pending')
    else if (Date.now() - lastSyncAt > 3600_000 || lastSyncAt > Date.now()) warn('stale')
    const visible = calendars.filter((c) => c.accountId === id && c.visible)
    if (missing.some((c) => c.accountId === id)) warn('calendar-unavailable')
    if (!visible.length) warn('no-visible-calendar')
    else if (
      visible.some(
        (c) =>
          c.windowStart === null ||
          c.windowEnd === null ||
          (range && (range.start < c.windowStart || range.end > c.windowEnd))
      )
    )
      warn('outside-sync-window')
  }
  return result
}

export function agentApi(
  store: Store,
  google: Google,
  signs: SignIns,
  registration: string,
  origin: string
) {
  const db = store.db
  function register(body: Body, program: boolean): object {
    const name = cleanName(body.name)
    requireValid(name)
    const token = randomToken()
    const id = randomToken(6)
    store.change(({ clients }) => {
      if (
        clients.length >= 20 ||
        clients.filter((c) => c.level === 'pending').length >= 3 ||
        (program && clients.some((c) => c.program && c.name.toLowerCase() === name.toLowerCase()))
      ) {
        log(`${program ? 'App' : 'Agent'} ${name}: refused, registration_limit`)
        throw new Failure(429, 'registration_limit')
      }
      clients.push({ name, program, id, digest: hash(token), level: 'pending' })
    })
    log(`${program ? 'App' : 'Agent'} ${name} (${id}): asked for access`)
    return { result: { token, name, id } }
  }

  return async (req: IncomingMessage, body: Body): Promise<object> => {
    const [, api, name] = (req.url ?? '').match(/^(\/api)?\/v1\/(\w+)$/) ?? []
    const program = !!api
    const post = req.method === 'POST'
    if (name === 'hello' && post) {
      requireValid(typeof body.nonce === 'string' && /^[a-f0-9]{64}$/.test(body.nonce))
      return {
        result: { proof: createHmac('sha256', registration).update(body.nonce).digest('hex') }
      }
    }
    const token = req.headers.authorization?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]
    if (!token) throw new Failure(401, 'unauthorized')
    const check = (): Client => {
      if (own && token === registration)
        return { id: 'own', name: 'this user', program, digest: '', level: 'read' }
      const client = store.policy.clients.find((c) => c.digest === hash(token!))
      if (!client) throw new Failure(401, 'unauthorized')
      if (program !== client.program) throw new Failure(403, 'forbidden')
      if (store.policy.access !== 'read') throw new Failure(403, 'denied')
      if (client.level === 'pending')
        throw new Failure(
          403,
          'waiting',
          'Request ' +
            client.id +
            '. Verify the private .id file and use the dashboard bookmark for ' +
            origin +
            '/.'
        )
      if (client.level !== (program ? 'calendar' : 'read')) throw new Failure(403, 'denied')
      return client
    }
    const client = token === registration && !own ? null : check()
    if (!program && name === 'help' && req.method === 'GET')
      return {
        result: {
          methods: Object.fromEntries(offered),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          about:
            'Read only. Warnings mean the cached schedule may be incomplete. Never confirm free time with a warning.'
        }
      }
    if (!client) {
      if (post && name === 'register' && store.policy.access === 'read')
        return register(body, program)
      throw new Failure(403, 'forbidden')
    }
    if (!post || (program && name !== 'listEvents') || writes.includes(name) || name === 'register')
      throw new Failure(403, 'forbidden')
    if (desktop.includes(name)) throw new Failure(400, 'no_window', 'This service has no window.')
    if (own && pageOnly.includes(name))
      throw new Failure(400, 'use_login', `Run this on the server: ${command} login name@gmail.com, or for Outlook: ${command} login outlook`)
    if (name === 'findFreeSlots' || name === 'getFreeBusy')
      throw new Failure(409, 'availability_unknown')
    let result: unknown
    let range: Range | undefined
    let only: number | undefined
    switch (name) {
      case 'startSignIn':
      case 'addAccount':
        return {
          result: await signs.agent(client.id, name, body).catch((error) => {
            log(`Login refused for agent ${client.name} (${client.id}): ${cause(error)}`)
            throw error
          })
        }
      case 'getSignIn':
      case 'cancelSignIn':
        return { result: await signs.agent(client.id, name, body) }
      case 'listAccounts':
        result = listAccounts(db)
        break
      case 'listCalendars':
        result = listCalendars(db)
        break
      case 'getSettings':
        result = getSettings(db)
        break
      case 'syncNow':
        google.sync()
        result = null
        break
      case 'listEvents':
        range = rangeOf(body, program)
        if (program) {
          const incomplete = warnings(store, google, range).length > 0
          return {
            result: { events: listProgramEvents(db, range), ...(incomplete && { incomplete }) }
          }
        }
        result = listEventsInRange(db, range).filter((event) => {
          const start = event.allDay ? allDayFireAt(event.startDate!, 0) : event.start
          const end = event.allDay ? allDayFireAt(event.endDate!, 0) : event.end
          return start < range!.end && (start >= range!.start || end > range!.start)
        })
        break
      case 'searchEvents':
        requireValid(typeof body.text === 'string' && body.text.trim() && body.text.length <= 200)
        if (body.text.trim().split(/\s+/).length > MAX_WORDS)
          throw new Failure(400, 'too_many_words', 'Use up to 10 search words.')
        result = searchEvents(db, body.text, Date.now(), 200)
        break
      case 'listPeople': {
        only = id(body.accountId)
        const account = getAccount(db, only)
        if (!account) throw new Failure(404, 'account_not_found')
        result = listPeople(db, only, account.email)
        break
      }
      case 'getEventDetails':
      case 'getSeries': {
        const event = getEvent(db, id(body.eventId))
        if (!event) throw new Failure(404, 'event_not_found')
        const calendar = getCalendarAccount(db, event.calendarId)!
        only = calendar.accountId
        if (name === 'getEventDetails') result = getEventDetails(db, event.id)
        else if (!event.seriesRemoteId) result = null
        else
          result =
            calendar.provider === 'outlook'
              ? outlookSeries(getRecord(db, calendar.id, event.seriesRemoteId))
              : await google.series(only, calendar.remoteId, event.seriesRemoteId)
        check()
        break
      }
      default:
        throw new Failure(404, 'unknown_method')
    }
    const issues = warnings(store, google, range, only)
    return { result: withLocalTimes(result), ...(issues.length && { warnings: issues }) }
  }
}
