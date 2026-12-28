import { createHmac } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { hostname } from 'node:os'
import type { Range } from '../../shared/api'
import { allDayFireAt } from '../../shared/reminders'
import { calendarMethods, cleanName, freeName, MAX_AGENTS, MAX_PENDING, withLocalTimes } from '../agent'
import { calendarApi } from '../calendar-api'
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
import { agentName, log } from '../log'
import { outlookSeries } from '../providers/outlook/write'
import type { Google } from './google'
import { command, Failure, hash, label, loginCommand, randomToken, requireValid, type Client, type Store } from './store'

export type Body = Record<string, unknown>

const guide = 'https://github.com/raythurnvoid/busy-peasy/blob/main/docs/linux-server.md#read-it-from-a-script'
// An app shows this text to the user. An agent must pass the command on.
const waiting = ({ name, program }: Client): string =>
  program
    ? `Allow "${name}" first. Run this in a terminal on the server ${hostname()}: ${command} allow`
    : `Busy Peasy is waiting for the user to allow "${name}".\n` +
      `Show the user this command now, then stop. The user runs it in a terminal on the server ${hostname()}, not you:\n` +
      `${command} allow\n` +
      'Ask the user to tell you when it is done. Then call again.'
const denied = (name: string): string =>
  `The user did not allow "${name}". Respect that. The user can change it with: ${command} allow "${name}"`

const time = { type: ['string', 'number'], about: 'Epoch ms or ISO time. Include the UTC offset.' }
const eventId = { type: 'integer', about: 'Event ID.' }
const accountId = { type: 'integer', about: 'Account ID.' }
const method = (about: string, params = {}): object => ({ about, params, write: false })
const methods = {
  listAccounts: method('Check account IDs, status and last successful sync.'),
  listCalendars: method('List calendars, canEdit and synced date ranges.'),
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
  syncNow: method('Request a sync. Check listAccounts for completion.')
}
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

function id(value: unknown): number {
  requireValid(typeof value === 'number' && Number.isSafeInteger(value) && value > 0)
  return value
}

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
  for (const { id, provider, email, status, lastSyncAt } of accounts) {
    const warn = (code: string, tell?: string): void => {
      result.push({ accountId: id, code, lastSyncAt, tell })
    }
    if (status === 'needs-sign-in')
      warn(
        'needs-sign-in',
        `The login of ${email} has ended, so its events are old. Tell the user to run this on the server ${hostname()}: ` +
          loginCommand(provider, email)
      )
    else if (status === 'error') warn('sync-error')
    else if (lastSyncAt === null) warn('never-synced')
    else if (!google.current(id) || status === 'syncing') warn('sync-pending')
    else if (Date.now() - lastSyncAt > 3600_000 || lastSyncAt > Date.now()) warn('stale')
    const visible = calendars.filter((c) => c.accountId === id && c.visible)
    if (missing.includes(id)) warn('calendar-unavailable')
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

export function agentApi(store: Store, google: Google, registration: string) {
  const db = store.db
  const actions = (beforeWrite?: () => void): ReturnType<typeof calendarMethods> => calendarMethods({
    listAccounts: async () => listAccounts(db),
    ...calendarApi(google.calendarSessions(beforeWrite), {
      syncNow: () => google.sync(),
      syncAccount: (id) => google.syncAccount(id)
    })
  })
  const calendar = actions()
  function register(body: Body, program: boolean): object {
    const wanted = cleanName(body.name)
    requireValid(wanted)
    const refuse = (why: string): never => {
      log(`${program ? 'App' : 'Agent'} ${wanted}: refused, registration_limit`)
      throw new Failure(429, 'registration_limit', why)
    }
    const { clients } = store.policy
    if (clients.filter((c) => c.level === 'pending').length >= MAX_PENDING)
      refuse(`Three agents are waiting already. Ask the user to run: ${command} allow`)
    if (clients.length >= MAX_AGENTS)
      refuse(
        `Busy Peasy has ${MAX_AGENTS} agents. The user must remove one: ${command} status, then ${command} remove "<name>"`
      )
    const token = randomToken()
    const client: Client = {
      id: randomToken(6),
      name: freeName(wanted, clients),
      program,
      digest: hash(token),
      level: 'pending'
    }
    store.change((policy) => {
      policy.clients.push(client)
    })
    log(label(client) + ': asked for access')
    return { result: { token, name: client.name } }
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
    if (token === registration && name === 'register' && post) return register(body, program)
    const method = Object.hasOwn(calendar, name) ? calendar[name] : undefined
    const check = (): Client => {
      // Up to 0.5.23 this token was enough to read.
      if (token === registration)
        throw new Failure(
          403,
          'not_registered',
          `This client is older than Busy Peasy. Restart the agent, then try again. A script must register first: ${guide}`
        )
      const client = store.policy.clients.find((c) => c.digest === hash(token))
      if (!client) throw new Failure(401, 'unauthorized')
      if (program !== client.program) throw new Failure(403, 'forbidden')
      if (client.level === 'pending') throw new Failure(403, 'waiting', waiting(client))
      if (client.level === 'off') throw new Failure(403, 'denied', denied(client.name))
      if (method?.write && client.level !== 'full')
        throw new Failure(
          403,
          'read_only',
          `"${client.name}" has read-only access. Only the user can change it on ${hostname()}: ${command} allow "${client.name}"`
        )
      return client
    }
    // An agent lists its tools before the user has allowed it.
    if (!program && name === 'help' && req.method === 'GET') {
      if (token !== registration && !store.policy.clients.some((c) => c.digest === hash(token)))
        throw new Failure(401, 'unauthorized')
      return {
        result: {
          methods: { ...methods, ...calendar },
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          about:
            'Changing events needs full access. Warnings mean the cached schedule may be incomplete. Never confirm free time with a warning.'
        }
      }
    }
    const client = check()
    if (!post || (program && name !== 'listEvents') || name === 'register')
      throw new Failure(403, 'forbidden')
    if (desktop.includes(name)) throw new Failure(400, 'no_window', 'This service has no window.')
    if (name === 'startSignIn' || name === 'addAccount')
      throw new Failure(
        400,
        'use_login',
        `Run this on the server: ${command} login google, or for Outlook: ${command} login outlook`
      )
    let result: unknown
    let range: Range | undefined
    let only: number | undefined
    switch (name) {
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
      default: {
        if (!method) throw new Failure(404, 'unknown_method')
        let sent = false
        // A 401 makes the CLI register again and retry. Never replay a write after access changes.
        const checkAccess = (): void => {
          if (!method.write) {
            check()
            return
          }
          if (!store.policy.clients.some((c) => c.digest === client.digest && c.level === 'full'))
            throw new Failure(409, 'access_changed', sent
              ? 'Access changed. The event may have changed. Check the calendar before trying again.'
              : 'Access changed before the request was sent. No change was made.')
        }
        const operation = method.write ? actions(() => {
          checkAccess()
          sent = true
        })[name] : method
        if (method.write && name !== 'setCalendarVisible') {
          const calendarId = name === 'createEvent'
            ? id((body.input as Body)?.calendarId)
            : getEvent(db, id(body.eventId))?.calendarId
          const target = calendarId && getCalendarAccount(db, calendarId)
          if (target && target.provider === 'google' && !store.grant(target.accountId).editable)
            throw new Failure(409, 'read_only_login',
              `Google has read-only access. Ask the user to sign in again to allow changes: ${loginCommand('google', target.email)}`)
        }
        try {
          result = await agentName.run(client.name, () =>
            operation.run(body, client.level === 'full' ? 'full' : 'read', client.id)
          )
        } catch (error) {
          checkAccess()
          if (error instanceof Failure) throw error
          throw new Failure(400, 'invalid_request', (error as Error).message)
        }
        checkAccess()
      }
    }
    const issues = warnings(store, google, range, only)
    return { result: withLocalTimes(result ?? null), ...(issues.length && { warnings: issues }) }
  }
}
