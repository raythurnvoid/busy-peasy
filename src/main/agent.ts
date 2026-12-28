import { execFileSync } from 'node:child_process'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import type { Api, CalendarEvent, Range } from '../shared/api'
import { ASKING, baseName, levelsOf, type AccessLevel, type AgentAccess, type ApprovalAnswer, type ApprovalRequest } from '../shared/approval'
import { parseGuests } from '../shared/events'
import type { ProgramEvent } from './db/events'
import { findFreeSlots } from './free-slots'
import { agentName, append, cause, log } from './log'

// The local agent API: agents and scripts use the calendar and the app's screen over HTTP on 127.0.0.1. The CLI and MCP
// server in resources/busy-peasy.mjs read the address and the register token from agent-api.json. The register token
// only registers an agent by name: each agent gets its own token, and the user allows it once in a prompt in the app
// window or in the tray. The app keeps only a hash of each token, in agents.bin (encrypted). Only the prompt and the
// tray change levels, and agents cannot answer the prompt (the gate below, the prompt's own checks, and ipc.ts). The
// tray's access is the upper limit for every agent's level. Names are labels, not identity: a program running as the
// user can use an allowed agent's name or token, or edit agent-access.json.
// Programs (normal code, no AI) are in the same list and register the same way, but call /api/v1, where they get only
// titles, times and guest names of events (programMethods).
// pending: Waiting for the user's answer. It gives nothing.
export type AgentLevel = AccessLevel | 'pending'

export interface Agent {
  id: string
  name: string
  level: AgentLevel
  program?: true
}

// In agents.bin: never the token.
interface SavedAgent extends Agent {
  tokenHash: string
}

export const AGENT_ACCESS_LABELS: Record<AgentAccess, string> = { off: 'Off', read: 'Read only', full: 'Full access' }
export const AGENT_LEVEL_LABELS: Record<AgentLevel, string> = { ...AGENT_ACCESS_LABELS, calendar: 'Read events', pending: 'Waiting' }

const ACCESS_FILE = 'agent-access.json'
const API_FILE = 'agent-api.json'
const AGENTS_FILE = 'agents.bin'
const LOG_FILE = 'agent-log.jsonl'
const MAX_BODY = 1_000_000
// Also the limits of the Linux server (server/api.ts).
export const MAX_AGENTS = 20
export const MAX_PENDING = 3
const ACCESS_ORDER: AgentAccess[] = ['off', 'read', 'full']
// Methods that send input to the page or change what it shows. No agent may use them while the prompt is open: the
// prompt is in the page.
const PAGE_INPUT = new Set(['click', 'fill', 'press', 'navigate', 'openEvent', 'search', 'openSettings', 'addAccount', 'openNewEvent', 'editEvent'])
const waiting = (name: string): string =>
  `Busy Peasy is waiting for the user to allow "${name}". Answer the prompt in the Busy Peasy window, then try again.`
const turnedOff = (name: string): string =>
  `The user turned off "${name}" in Busy Peasy. The user can change it in the tray menu: Agents and apps > ${name}.`
const readOnly = (name: string): string =>
  `Busy Peasy gives "${name}" Read only access. The change was blocked.`
const TOO_OLD =
  'This Busy Peasy client is too old: Busy Peasy now gives each agent its own token. Restart the agent or its MCP ' +
  'server, so it loads the new busy-peasy.mjs (path: "cli" in agent-api.json).'

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')
// Names are the same in any case: "claude code" is "Claude Code".
export const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

// Another agent has the same name, apart from " (2)": the question warns.
export const isTwin = (name: string, others: { name: string }[]): boolean =>
  others.some((a) => sameName(baseName(a.name), baseName(name)))

// A second agent with the same name gets " (2)". Also for "Claude Code (2)" sent on purpose.
export function freeName(name: string, agents: { name: string }[]): string {
  if (!isTwin(name, agents)) return name
  const base = baseName(name)
  let k = 2
  while (agents.some((a) => sameName(a.name, `${base} (${k})`))) k++
  return `${base} (${k})`
}

// Letters with their accents, digits, space and . _ ( ) + -. Characters that show nothing go, anything else becomes a
// space: no quotes, no control characters. '' if nothing is left.
export function cleanName(name: unknown): string {
  if (typeof name !== 'string') return ''
  return (
    name
      // e + a separate accent mark becomes one letter, so the same name typed two ways stays the same.
      .normalize('NFC')
      // Characters that show nothing, also those that count as letters or marks: Hangul fillers, variation selectors.
      .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
      .replace(/[^\p{L}\p{M}\p{N} ._()+-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40)
  )
}

// type: a JSON Schema type, for MCP tools.
interface Param {
  type: string | string[]
  about: string
  optional?: true
}

interface Method {
  about: string
  params: Record<string, Param>
  // Changes calendars, or presses things on screen: Full access only.
  write: boolean
  // access: the agent's effective access.
  run(body: Record<string, unknown>, access: AgentAccess, caller: string): Promise<unknown>
}

export interface AgentOptions {
  api: Api
  login?: {
    call(method: string, caller: string, body: Record<string, unknown>): Promise<object>
    cancel(caller?: string): void
  }
  // userData: the access, address and log files.
  dir: string
  // Path of resources/busy-peasy.mjs, written into agent-api.json.
  cli: string
  version: string
  getEvent(eventId: number): CalendarEvent | null
  // Events as programs get them (db/events.ts).
  programEvents(range: Range): ProgramEvent[]
  // Runs an app command in the main window's page (App.svelte). show: bring the window up first. The commands that open
  // something for the user pass true for an agent with Full access; a Read only agent only looks.
  command(name: string, args: Record<string, unknown>, show?: boolean): Promise<unknown>
  // A trusted key press in the main window, like the user's: "Escape", "Enter", "Tab", "c", "Control+z".
  press(key: string): Promise<void>
  // JPEG, base64.
  screenshot(): Promise<string>
  // Quit waits for these, like for the page's writes (ipc.ts, writesDone).
  track(write: Promise<unknown>): void
  // agents.bin: safeStorage in the app, plain text in tests.
  encrypt(text: string): Promise<Buffer>
  decrypt(data: Buffer): Promise<string>
  // Asks the user to allow a new agent, in a prompt in the main window (index.ts, ipc.ts askApproval). null: it
  // closed without an answer. signal: closes the prompt.
  ask(request: Omit<ApprovalRequest, 'id'>, signal: AbortSignal): Promise<ApprovalAnswer>
  askingUser(): boolean
  // The agent list or a level changed, or the list loaded: the tray rebuilds its menu.
  agentsChanged(): void
}

const TIME: Param['type'] = ['string', 'number']
const TIME_ABOUT = 'Epoch ms, or an ISO date-time. A date without a time ("2026-11-09") is UTC midnight; add a time ("2026-11-09T00:00") for local.'

// Epoch ms. Strings go through Date.parse; a bad one becomes NaN, which the Api refuses.
const time = (value: unknown): unknown => (typeof value === 'string' ? Date.parse(value) : value)

// An event from an agent: times may be ISO strings, text fields may be left out, all-day times may come from the dates.
// startLocal and endLocal (from withLocalTimes) count as start and end, so an event sent back with a new startLocal does
// not silently keep its old time.
function eventFields(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null) return {}
  const input: Record<string, unknown> = { ...raw }
  for (const key of ['start', 'end']) {
    const local = input[key + 'Local']
    delete input[key + 'Local']
    if (input[key] !== undefined) input[key] = time(input[key])
    if (local === undefined) continue
    if (input[key] === undefined) input[key] = time(local)
    else if (time(local) !== input[key]) throw new Error(`${key} and ${key}Local differ. Send only ${key}.`)
  }
  // All-day times are UTC midnight of the dates. A timed event has no dates, also when it was all-day before.
  if (typeof input.startDate === 'string' && typeof input.endDate === 'string') {
    input.start ??= Date.parse(input.startDate + 'T00:00:00Z')
    input.end ??= Date.parse(input.endDate + 'T00:00:00Z')
  }
  if (input.allDay === false) {
    input.startDate ??= null
    input.endDate ??= null
  }
  return input
}

// A new event: the Api needs every text field and both dates.
function newEvent(raw: unknown): Record<string, unknown> {
  const input = eventFields(raw)
  return {
    title: '',
    location: '',
    description: '',
    startDate: null,
    endDate: null,
    allDay: false,
    ...input
  }
}

// "2026-11-09T14:30:00+01:00": this PC's time with its offset.
function localIso(ms: number): string {
  const offset = -new Date(ms).getTimezoneOffset()
  const abs = Math.abs(offset)
  const zone = `${offset < 0 ? '-' : '+'}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`
  return new Date(ms + offset * 60_000).toISOString().slice(0, 19) + zone
}

// Adds startLocal and endLocal next to the epoch ms of timed events, so an agent can read them. The Api ignores the
// extra keys if an agent sends the object back.
export function withLocalTimes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withLocalTimes)
  if (typeof value !== 'object' || value === null) return value
  // The target belongs only to the internal event API.
  const out: Record<string, unknown> = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withLocalTimes(v)]))
  if ('calendarId' in out && 'id' in out) delete out.target
  if (typeof out.start === 'number' && typeof out.end === 'number' && out.allDay !== true) {
    out.startLocal = localIso(out.start)
    out.endLocal = localIso(out.end)
  }
  return out
}

const id = (about: string): Param => ({ type: 'integer', about })

export function calendarMethods(
  api: Pick<Api, 'listAccounts' | 'getFreeBusy' | 'setCalendarVisible' | 'createEvent' | 'updateEvent' | 'deleteEvent' | 'respondEvent'>
): Record<string, Method> {
  const notify: Param = { type: 'boolean', about: 'false: guests get no email (Google only; Outlook always emails them).', optional: true }
  const scope: Param = {
    type: 'string',
    about: 'Repeating events: "event" (default), "following" (this and later) or "series" (all).',
    optional: true
  }
  const emails: Param = { type: 'string', about: 'Emails, separated by commas.' }
  const emailList = (text: unknown): string[] => {
    const { emails, invalid } = parseGuests(typeof text === 'string' ? text : '')
    if (invalid.length > 0 || emails.length === 0) throw new Error('Invalid arguments')
    return emails
  }
  return {
    getFreeBusy: {
      about:
        'When colleagues are busy (no titles) and their working hours, read now from a Microsoft 365 account. ' +
        'At most 20 people and 62 days.',
      params: { accountId: id('Microsoft 365 account id.'), emails, start: { type: TIME, about: TIME_ABOUT }, end: { type: TIME, about: TIME_ABOUT } },
      write: false,
      run: (b) => api.getFreeBusy(b.accountId as number, emailList(b.emails), { start: time(b.start), end: time(b.end) } as never)
    },
    findFreeSlots: {
      about:
        'Start times (on the hour or half hour) when the account\'s user and the people are all free and inside their ' +
        'working hours, from getFreeBusy. people: each one\'s working hours and time zone, or why Outlook could not ' +
        'read them (left out of the check). Without working hours: Monday to Friday, 09:00 to 17:00 on this PC. 100 at most.',
      params: {
        accountId: id('Microsoft 365 account id.'),
        emails,
        start: { type: TIME, about: TIME_ABOUT },
        end: { type: TIME, about: TIME_ABOUT },
        minutes: { type: 'integer', about: 'Length of the meeting. Default 30.', optional: true }
      },
      write: false,
      run: async (b) => {
        const minutes = b.minutes ?? 30
        if (!Number.isSafeInteger(minutes) || (minutes as number) < 5 || (minutes as number) > 480) throw new Error('Invalid arguments')
        const own = (await api.listAccounts()).find((a) => a.id === b.accountId)?.email
        const list = emailList(b.emails)
        if (own && !list.some((email) => email.toLowerCase() === own.toLowerCase())) list.unshift(own)
        const range = { start: time(b.start), end: time(b.end) } as Range
        const people = await api.getFreeBusy(b.accountId as number, list, range)
        return {
          slots: findFreeSlots(people, range, minutes as number, Intl.DateTimeFormat().resolvedOptions().timeZone),
          people: people.map(({ email, workingHours, error }) => ({ email, workingHours, error }))
        }
      }
    },
    setCalendarVisible: {
      about: 'Shows or hides a calendar.',
      params: { calendarId: id('Calendar id.'), visible: { type: 'boolean', about: 'true: show.' } },
      write: true,
      run: (b) => api.setCalendarVisible(b.calendarId as number, b.visible as boolean)
    },
    createEvent: {
      about:
        'Creates an event in a calendar with canEdit. Guests get an invite. Timed: start and end. All-day: allDay true, ' +
        'startDate and endDate (YYYY-MM-DD, end exclusive). Optional: title, location, description, guests ' +
        '([{ email, optional }]), reminders ([{ minutes, alarm }]), conference (true: Teams or Meet), timeZone (IANA), ' +
        'repeat ({ freq, interval, days, monthly, until, count }; a timed one needs timeZone), colorKey.',
      params: { input: { type: 'object', about: 'The event: calendarId and the fields above.' }, notify },
      write: true,
      run: (b) => api.createEvent(newEvent(b.input) as never, b.notify as boolean | undefined)
    },
    updateEvent: {
      about:
        'Changes an event. patch: only the fields to change (title, start, end, allDay, startDate, endDate, location, ' +
        'description, reminders, conference, timeZone, repeat, colorKey). Times change together: send start and end. ' +
        'guests: { add: [{ email, optional }], set: [], remove: [emails] }. Returns the event, or null after a series change.',
      params: { eventId: id('Event id.'), patch: { type: 'object', about: 'The fields to change.' }, notify, scope },
      write: true,
      run: (b) =>
        api.updateEvent(b.eventId as number, eventFields(b.patch) as never, { notify: b.notify, scope: b.scope } as never)
    },
    deleteEvent: {
      about: 'Deletes an event. An invite is declined (Outlook) or removed from the calendar (Google).',
      params: { eventId: id('Event id.'), notify, scope },
      write: true,
      run: (b) => api.deleteEvent(b.eventId as number, { notify: b.notify, scope: b.scope } as never)
    },
    respondEvent: {
      about: 'Answers an invite: "accepted", "tentative" or "declined".',
      params: {
        eventId: id('Event id.'),
        answer: { type: 'string', about: '"accepted", "tentative" or "declined".' },
        scope: { type: 'string', about: '"event" (default) or "series".', optional: true }
      },
      write: true,
      run: (b) => api.respondEvent(b.eventId as number, b.answer as never, (b.scope ?? 'event') as never)
    }
  }
}

function methods(o: AgentOptions): Record<string, Method> {
  const { api } = o
  const login = (name: string): Method['run'] => async (body, _, caller) => {
    if (!o.login) throw new Error('Sign-in is not configured.')
    return o.login.call(name, caller, body)
  }
  const requestId: Param = { type: 'string', about: 'ID from startSignIn.' }
  const event = (eventId: unknown): CalendarEvent => {
    const found = Number.isSafeInteger(eventId) ? o.getEvent(eventId as number) : null
    if (!found) throw new Error('No event with this id.')
    return found
  }
  return {
    listAccounts: { about: 'Signed-in Microsoft 365 and Google accounts.', params: {}, write: false, run: () => api.listAccounts() },
    listCalendars: {
      about: 'Calendars with their ids, colors, canEdit, visible and synced dates (windowStart, windowEnd).',
      params: {},
      write: false,
      run: () => api.listCalendars()
    },
    listEvents: {
      about: 'Events of visible calendars that overlap a time range (at most 430 days), from the local copy.',
      params: { start: { type: TIME, about: TIME_ABOUT }, end: { type: TIME, about: TIME_ABOUT } },
      write: false,
      run: (b) => api.listEvents({ start: time(b.start), end: time(b.end) } as never)
    },
    searchEvents: {
      about: 'Events with every word in the title, location, description, organizer or a guest. 200 at most.',
      params: { text: { type: 'string', about: 'Words to find.' } },
      write: false,
      run: (b) => api.searchEvents(b.text as string)
    },
    getEventDetails: {
      about: 'Guests, rooms, full body, web link and time zone of one event.',
      params: { eventId: id('Event id.') },
      write: false,
      run: (b) => api.getEventDetails(b.eventId as number)
    },
    getSeries: {
      about: 'The repeat rule of a repeating event. null: not repeating.',
      params: { eventId: id('Event id.') },
      write: false,
      run: (b) => api.getSeries(b.eventId as number)
    },
    listPeople: {
      about: 'People seen in an account\'s events, newest first, to find guest emails.',
      params: { accountId: id('Account id.') },
      write: false,
      run: (b) => api.listPeople(b.accountId as number)
    },
    ...calendarMethods(api),
    listReminders: { about: 'Reminders showing now.', params: {}, write: false, run: () => api.listReminders() },
    getSettings: { about: 'The app settings.', params: {}, write: false, run: () => api.getSettings() },
    syncNow: { about: 'Syncs every account now and waits for it.', params: {}, write: false, run: () => api.syncNow() },
    getState: {
      about: 'What the app shows: view, date, title, open event, open dialog, search, toast.',
      params: {},
      write: false,
      run: () => o.command('getState', {})
    },
    navigate: {
      about: 'Shows a date and/or a view in the app. Fails while a dialog is open.',
      params: {
        date: { type: 'string', about: 'YYYY-MM-DD.', optional: true },
        view: { type: 'string', about: '"day", "week", "month" or "schedule".', optional: true }
      },
      write: false,
      run: (b) => o.command('navigate', { date: b.date, view: b.view })
    },
    openEvent: {
      about: 'Brings the app up on an event\'s day with its popover open. Fails while a dialog is open.',
      params: { eventId: id('Event id.') },
      write: false,
      run: async (b, access) => o.command('openEvent', { event: event(b.eventId) }, access === 'full')
    },
    search: {
      about: 'Runs a search in the app, like typing in its search bar.',
      params: { text: { type: 'string', about: 'Words to find.' } },
      write: false,
      run: (b) => o.command('search', { text: b.text })
    },
    openSettings: { about: 'Opens the Settings dialog.', params: {}, write: false, run: (_, access) => o.command('openSettings', {}, access === 'full') },
    startSignIn: {
      about: 'Starts one Google sign-in and returns its link. Local also opens the browser on this PC. The user picks the account. Poll getSignIn.',
      params: {
        via: { type: 'string', about: 'local or ssh.' },
        provider: { type: 'string', about: 'google for Add.', optional: true },
        accountId: { ...id('Google account to reconnect.'), optional: true }
      },
      write: true, run: login('startSignIn')
    },
    getSignIn: { about: 'Done means saved. Check sync separately.', params: { requestId }, write: true, run: login('getSignIn') },
    cancelSignIn: { about: 'Cancel your pending login.', params: { requestId }, write: true, run: login('cancelSignIn') },
    addAccount: {
      about:
        'Starts sign-in without the Add account dialog. The user signs in with Google in the browser or Microsoft 365 ' +
        'in a Busy Peasy window. Check getState signIn for progress or errors and listAccounts for the new account.',
      params: { provider: { type: 'string', about: '"google" or "outlook" (Microsoft 365).' } },
      // Adds an account: Full access only.
      write: true,
      run: (b) => o.command('addAccount', { provider: b.provider }, true)
    },
    snapshot: {
      about:
        'The controls on screen, like a screen reader: ref, role, name, value, state and shortcut. Inside an open ' +
        'modal dialog, only its controls. In an open list, Enter picks the option with active: true. Refs are valid ' +
        'until the next snapshot or action.',
      params: {},
      write: false,
      run: () => o.command('snapshot', {})
    },
    screenshot: {
      about: 'A picture of the app window (JPEG), also while it is hidden in the tray.',
      params: {},
      write: false,
      run: async () => ({ mimeType: 'image/jpeg', data: await o.screenshot() })
    },
    openNewEvent: {
      about:
        'Opens the new-event dialog filled in, for the user (or click) to save. input: calendarId (optional), title, start, ' +
        'end, allDay, startDate, endDate, location, description, reminders, colorKey. Add guests, a video call, a repeat ' +
        'or a time zone in the dialog (fill, click), or use createEvent.',
      params: { input: { type: 'object', about: 'The event.' } },
      write: true,
      run: (b, access) => o.command('openNewEvent', { input: newEvent(b.input) }, access === 'full')
    },
    editEvent: {
      about: 'Opens an event\'s edit dialog.',
      params: { eventId: id('Event id.') },
      write: true,
      run: async (b, access) => o.command('editEvent', { event: event(b.eventId) }, access === 'full')
    },
    click: {
      about: 'Clicks a control: by ref from the last snapshot, or by its name (and role). Returns a new snapshot.',
      params: {
        ref: { type: 'integer', about: 'From snapshot.', optional: true },
        name: { type: 'string', about: 'The exact name, any case.', optional: true },
        role: { type: 'string', about: 'With name, when two controls share it.', optional: true }
      },
      write: true,
      run: (b) => o.command('click', { ref: b.ref, name: b.name, role: b.role })
    },
    fill: {
      about: 'Sets a text field, select or checkbox ("true"/"false"): by ref, or by its name. Returns a new snapshot.',
      params: {
        ref: { type: 'integer', about: 'From snapshot.', optional: true },
        name: { type: 'string', about: 'The field\'s name, any case.', optional: true },
        value: { type: 'string', about: 'The new value. A select takes an option\'s value or text.' }
      },
      write: true,
      run: (b) => o.command('fill', { ref: b.ref, name: b.name, value: b.value })
    },
    press: {
      about: 'Presses a key in the app like the user: "Escape", "Enter", "Tab", "Delete", "c", "Control+z". Returns a new snapshot.',
      params: { key: { type: 'string', about: 'A key, with modifiers joined by "+".' } },
      write: true,
      run: async (b) => {
        if (typeof b.key !== 'string' || b.key === '') throw new Error('Invalid arguments')
        await o.press(b.key)
        return o.command('snapshot', {})
      }
    }
  }
}

// 32 days: a month and a clock change. It keeps one answer small: the read runs in the main process.
const MAX_PROGRAM_RANGE = 32 * 24 * 3600_000

// What programs can call, under /api/v1. Their contract is resources/app-api.md.
function programMethods(o: AgentOptions): Record<string, Pick<Method, 'write' | 'run'>> {
  return {
    listEvents: {
      write: false,
      run: async (b) => {
        const { start, end } = b as unknown as Range
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start || end - start > MAX_PROGRAM_RANGE) {
          throw new Error('Send start and end in epoch ms: end after start, at most 32 days later.')
        }
        return { events: o.programEvents({ start, end }) }
      }
    }
  }
}

export function readAgentAccess(dir: string): AgentAccess {
  try {
    const { access } = JSON.parse(readFileSync(join(dir, ACCESS_FILE), 'utf8'))
    return access === 'read' || access === 'full' ? access : 'off'
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'full' : 'off'
  }
}

export function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
      // Stops reading too: a stream without end would fill the main process's memory.
      if (body.length > MAX_BODY) {
        request.destroy()
        reject(new Error('Body too large'))
      }
    })
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(body))
}

// Windows: only this user may open the file. Throws if that fails. By SID, not by user name: if the PC has the same name
// as the user, icacls gives the right to the PC.
// /reset first: in a folder that passes nothing down, a new file gets its own entries (Administrators, SYSTEM), and
// /inheritance:r keeps those.
function allowOnlyThisUser(path: string): void {
  if (process.platform !== 'win32') return
  const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  const sid = execFileSync(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).match(/S-1-[\d-]+/)![0]
  execFileSync(join(system, 'icacls.exe'), [path, '/reset'], { stdio: 'ignore' })
  execFileSync(join(system, 'icacls.exe'), [path, '/inheritance:r', '/grant:r', `*${sid}:F`], { stdio: 'ignore' })
}

// Windows ignores the mode, and %APPDATA% can let other accounts read (seen: CodexSandboxUsers), so the file gets its
// ACL before the secret is in it. Throws if that fails.
// An old file is emptied first: /reset lets others read it for a moment.
function writePrivate(path: string, data: string | Buffer): void {
  try {
    writeFileSync(path, '', { mode: 0o600 })
  } catch {
    // Up to 0.5.0, the PC could get the right to the file (see above). It is empty then, and this user can only change
    // its ACL.
  }
  allowOnlyThisUser(path)
  writeFileSync(path, data)
}

// Starts the server if the saved access is on. setAccess saves a tray pick and starts or stops it. stop: at quit; the
// saved access stays. The agent list loads at start; the tray changes levels with setAgentLevel and removeAgent.
export function startAgent(o: AgentOptions): {
  access(): AgentAccess
  setAccess(access: AgentAccess): void
  stop(): void
  agents(): Agent[]
  setAgentLevel(id: string, level: AccessLevel): void
  removeAgent(id: string): void
} {
  const table = methods(o)
  const programTable = programMethods(o)
  const agentsFile = join(o.dir, AGENTS_FILE)
  let access = readAgentAccess(o.dir)
  let server: ReturnType<typeof createServer> | null = null
  // The register token: it only registers agents and reads help.
  let token = ''
  let port = 0
  let agents: SavedAgent[] = []
  let saving = Promise.resolve()
  // One prompt at a time. While one is open (asking is set), no agent may send input to the page (PAGE_INPUT).
  const toAsk: { id: string; level: 'pending' | 'read' }[] = []
  let asking: { id: string; abort: AbortController } | null = null

  const help = (): unknown => ({
    about:
      'Busy Peasy, a local calendar for Microsoft 365 and Google. Each agent needs its own token: POST /v1/register with ' +
      '{"name"} and the token from agent-api.json, then the user allows the agent once in Busy Peasy. Then POST ' +
      '/v1/<method> with the agent token and a JSON object of params. Times are epoch ms; timed events also get ' +
      'startLocal and endLocal. Write methods need Full access for the agent and in the tray menu.',
    access,
    now: Date.now(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    methods: Object.fromEntries(Object.entries(table).map(([name, { about, params, write }]) => [name, { about, params, write }]))
  })

  const apiFile = join(o.dir, API_FILE)

  // Never throws: that would crash the app at start. A file that this user may not open needs its ACL first (see
  // writePrivate).
  const removeApiFile = (): void => {
    try {
      rmSync(apiFile, { force: true })
    } catch {
      try {
        allowOnlyThisUser(apiFile)
        rmSync(apiFile)
      } catch {
        // It stays, but gives no access: its server is gone, or this user cannot open it.
      }
    }
  }

  // If the ACL cannot be set, no file: no access.
  const writeApiFile = (): void => {
    const file = { url: `http://127.0.0.1:${port}`, token, access, pid: process.pid, version: o.version, cli: o.cli }
    try {
      writePrivate(apiFile, JSON.stringify(file, null, 2))
    } catch {
      removeApiFile()
    }
  }

  // Every write, so the user can see what agents did, and a failed save of the agent list. Never a token. A full disk
  // must not fail a write that is done.
  const logWrite = (line: Record<string, unknown>): void => {
    try {
      append(join(o.dir, LOG_FILE), JSON.stringify({ at: new Date().toISOString(), ...line }))
    } catch {
      // Ignore.
    }
  }
  const label = (agent: Agent): string =>
    `${agent.program ? 'App' : 'Agent'} ${agent.name} (${agent.id})`

  const loaded = (async (): Promise<void> => {
    try {
      // Waiting agents are not kept: after a restart they register again, and the user is asked again.
      const saved: SavedAgent[] = JSON.parse(await o.decrypt(readFileSync(agentsFile)))
      agents = saved.filter((a) => a.level !== 'pending')
    } catch {
      // No file yet, or it cannot be read or was changed: every agent asks again.
    }
    // The tray was built before the list loaded.
    o.agentsChanged()
  })()

  // Fails closed: without the file, after a restart every agent asks again, so a removed or turned-off agent does not
  // come back. Never throws, so the save chain goes on.
  const failed = (e: unknown): void => {
    try {
      rmSync(agentsFile, { force: true })
    } catch {
      // Another program holds it open: the old list can come back after a restart. The log line says so.
    }
    logWrite({ error: `Could not save the agent list: ${e instanceof Error ? e.message : String(e)}` })
  }

  // Saves in order, each time the list as it is then. Returns this save, so register can answer 500 if it fails.
  const save = (): Promise<void> => {
    const write = saving.then(async () => {
      const data = await o.encrypt(JSON.stringify(agents))
      // The temp file gets the ACL; rename keeps it.
      writePrivate(agentsFile + '.tmp', data)
      renameSync(agentsFile + '.tmp', agentsFile)
    })
    saving = write.catch(failed)
    return write
  }

  // Tokens are 256-bit random values: a timing difference in the lookup cannot help guess one.
  const byHash = (sent: string): SavedAgent | undefined => {
    const hash = sha256(sent)
    return agents.find((a) => a.tokenHash === hash)
  }

  // What the agent can do: nothing while it waits or as a program, else the lower of the tray access and its own level.
  const effectiveAccess = (agent: Agent): AgentAccess =>
    agent.level === 'pending' || agent.level === 'calendar'
      ? 'off'
      : ACCESS_ORDER[Math.min(ACCESS_ORDER.indexOf(access), ACCESS_ORDER.indexOf(agent.level))]

  // The list in memory has changed already, and that protects at once; the file follows. A prompt still open for this
  // agent closes.
  const changed = (id: string): void => {
    o.login?.cancel(id)
    const queued = toAsk.findIndex((a) => a.id === id)
    if (queued >= 0) toAsk.splice(queued, 1)
    void save()
    o.agentsChanged()
    if (asking?.id === id) asking.abort.abort()
  }

  const setAgentLevel = (id: string, level: AccessLevel): void => {
    const agent = agents.find((a) => a.id === id)
    if (!agent || !levelsOf(agent).includes(level)) return
    const off = agent.level === 'pending' ? 'denied' : 'turned off'
    agent.level = level
    log(`${label(agent)}: ${level === 'off' ? off : 'allowed, ' + AGENT_LEVEL_LABELS[level]}`)
    changed(id)
  }

  const removeAgent = (id: string): void => {
    const agent = agents.find((a) => a.id === id)
    if (agent) log(label(agent) + ': removed')
    agents = agents.filter((a) => a.id !== id)
    changed(id)
  }

  const askNext = (): void => {
    if (asking || !server) return
    const next = toAsk.shift()
    if (!next) return
    const agent = agents.find((a) => a.id === next.id)
    if (!agent || agent.level !== next.level || (next.level === 'read' && access !== 'full')) return askNext()
    asking = { id: agent.id, abort: new AbortController() }
    const signal = asking.abort.signal
    void o
      .ask({
        name: agent.name, twin: isTwin(agent.name, agents.filter((a) => a !== agent)), trayAccess: access,
        ...(next.level === 'read' && { upgrade: true }),
        ...(agent.program && { program: true })
      }, signal)
      .catch(() => null)
      .then((answer) => {
        // First, so setAgentLevel does not close this prompt: it is answered already.
        asking = null
        // The user may have answered in the tray, or removed the agent, while the prompt was open.
        if (answer && !signal.aborted && agents.includes(agent) && agent.level === next.level) setAgentLevel(agent.id, answer)
        askNext()
      })
  }

  const isWaiting = (id: string): boolean => asking?.id === id || toAsk.some((a) => a.id === id)
  const askAgain = (agent: SavedAgent): void => {
    if (isWaiting(agent.id) || (agent.level !== 'pending' && agent.level !== 'read')) return
    toAsk.push({ id: agent.id, level: agent.level })
    askNext()
  }

  // Lets a client check that it talks to the real app before it sends a token: only the app knows the register token.
  // Needs no token.
  const hello = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let nonce: unknown
    try {
      nonce = JSON.parse(await readBody(request)).nonce
    } catch {
      // A bad body: no nonce.
    }
    if (typeof nonce !== 'string' || !/^[0-9a-f]{64}$/.test(nonce)) {
      return send(response, 400, { error: 'Send {"nonce"}: 64 hex characters.' })
    }
    send(response, 200, { result: { proof: createHmac('sha256', token).update(nonce).digest('hex') } })
  }

  const register = async (request: IncomingMessage, response: ServerResponse, program: boolean): Promise<void> => {
    let name = ''
    try {
      name = cleanName(JSON.parse(await readBody(request)).name)
    } catch {
      // A bad body: no name.
    }
    if (!name) return send(response, 400, { error: `Give the ${program ? 'app' : 'agent'} a name.` })
    // A denied program cannot ask again under its name: one that registers in a loop would open prompt after prompt.
    const denied = program && agents.find((a) => a.program && a.level === 'off' && sameName(baseName(a.name), baseName(name)))
    const refused = (why: string): void =>
      log(`${program ? 'App' : 'Agent'} ${name}: refused, ${why}`)
    if (denied) {
      refused('it is turned off')
      return send(response, 429, {
        error: `"${denied.name}" is off in Busy Peasy. Remove it in the tray menu: Agents and apps. Then connect again.`
      })
    }
    // From here to the push, no await: two registers at once cannot both pass a limit.
    if (agents.filter((a) => a.level === 'pending').length >= MAX_PENDING) {
      refused('too many wait for an answer')
      return send(response, 429, {
        error: 'Too many agents or apps are waiting to be allowed in Busy Peasy. The user must answer them first, in the prompt or in the tray menu: Agents and apps.'
      })
    }
    if (agents.length >= MAX_AGENTS) {
      refused('too many are connected')
      return send(response, 429, { error: `Busy Peasy has ${MAX_AGENTS} agents and apps. The user must remove one first, in the tray menu: Agents and apps.` })
    }
    name = freeName(name, agents)
    // Always a new token: register never gives out an existing agent's token.
    const agentToken = randomBytes(32).toString('hex')
    const agent: SavedAgent = {
      id: randomBytes(6).toString('hex'), name, tokenHash: sha256(agentToken), level: 'pending',
      ...(program && { program: true })
    }
    agents.push(agent)
    try {
      await save()
    } catch {
      agents = agents.filter((a) => a !== agent)
      return send(response, 500, { error: 'Could not save the entry.' })
    }
    log(label(agent) + ': asked for access')
    o.agentsChanged()
    askAgain(agent)
    send(response, 200, { result: { token: agentToken, name } })
  }

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    // The Host check stops DNS rebinding. Browsers always send Origin on a POST and a cross-site GET: no web page may call.
    if (request.headers.host !== `127.0.0.1:${port}` || request.headers.origin !== undefined) {
      return send(response, 403, { error: 'Forbidden' })
    }
    // Two doors: /v1 for agents (the CLI and the MCP server), /api/v1 for programs.
    const [, api, name] = (request.url ?? '').match(/^(\/api)?\/v1\/(\w+)$/) ?? []
    const program = api !== undefined
    if (name === 'hello' && request.method === 'POST') return hello(request, response)
    await loaded
    const header = Buffer.from(request.headers.authorization ?? '')
    const wanted = Buffer.from(`Bearer ${token}`)
    const isRegisterToken = header.length === wanted.length && timingSafeEqual(header, wanted)
    const sent = (request.headers.authorization ?? '').replace(/^Bearer /, '')
    const caller = byHash(sent)
    if (!isRegisterToken && !caller) return send(response, 401, { error: 'Wrong token' })
    // A token works on its own door only: a program must not reach the agent methods.
    if (caller && !!caller.program !== program) return send(response, 403, { error: 'Forbidden' })
    if (name === 'help' && !program && request.method === 'GET') return send(response, 200, { result: help() })
    if (name === 'register' && request.method === 'POST') {
      return isRegisterToken ? register(request, response, program) : send(response, 403, { error: 'Forbidden' })
    }
    // A client from before per-agent tokens sends the register token.
    if (isRegisterToken) return send(response, 403, { error: program ? 'Register first: POST /api/v1/register.' : TOO_OLD })
    const allowed = program ? programTable : table
    if (!name || !Object.hasOwn(allowed, name) || request.method !== 'POST') return send(response, 404, { error: 'Unknown method' })
    const method = allowed[name]
    // Looks the agent up again each time: the user may remove it or lower its level while the body comes.
    // code: for programs, which must not read the text.
    const refused = (): { status: number; error: string; code?: string } | null => {
      const agent = byHash(sent)
      if (!agent) return { status: 401, error: 'Wrong token' }
      if (program && agent.level === 'calendar') return null
      const effective = effectiveAccess(agent)
      if (effective !== 'full' && (effective !== 'read' || method.write)) {
        if (agent.level === 'pending') {
          askAgain(agent)
          return { status: 403, error: waiting(agent.name), code: 'waiting' }
        }
        if (agent.level === 'read' && access === 'full') {
          if (request.headers['x-busy-peasy-ask'] === 'true') askAgain(agent)
          if (isWaiting(agent.id)) return { status: 403, error: waiting(agent.name), code: 'waiting' }
        }
        if (agent.level === 'off') return { status: 403, error: turnedOff(agent.name), code: 'denied' }
        return { status: 403, error: readOnly(agent.name) }
      }
      // The prompt is in the page: while it is open, no agent may send input to the page.
      if ((asking || o.askingUser()) && PAGE_INPUT.has(name)) return { status: 409, error: ASKING }
      return null
    }
    let refusal = refused()
    if (refusal) return send(response, refusal.status, { error: refusal.error, code: refusal.code })
    let body: Record<string, unknown>
    try {
      const text = await readBody(request)
      body = text.trim() === '' ? {} : JSON.parse(text)
      if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('Not an object')
    } catch {
      return send(response, 400, { error: 'The body must be a JSON object.' })
    }
    // Again: the user may have lowered the access while the body came.
    refusal = refused()
    if (refusal) return send(response, refusal.status, { error: refusal.error, code: refusal.code })
    const agent = byHash(sent)!
    const effective = effectiveAccess(agent)
    const running = Promise.resolve().then(() => {
      // Once more, first thing before the run: another request may have opened a prompt since the check above.
      if ((asking || o.askingUser()) && PAGE_INPUT.has(name)) throw new Error(ASKING)
      if (refused()) throw new Error('Access changed.')
      return agentName.run(agent.name, () => method.run(body, effective, agent.id))
    })
    if (method.write) o.track(running)
    const logLine = { agent: agent.name, agentId: agent.id, method: name, body: name.endsWith('SignIn') ? {} : body }
    try {
      const result = await running
      if (method.write) logWrite(logLine)
      // Programs get exactly the fields of their contract.
      send(response, 200, { result: program ? result : withLocalTimes(result ?? null) })
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      if (method.write) logWrite({ ...logLine, error })
      if (name === 'startSignIn' || name === 'addAccount')
        log(`Login refused for ${label(agent)}: ${cause(e)}`)
      send(response, error === ASKING ? 409 : 400, { error })
    }
  }

  const start = (): void => {
    if (server) return writeApiFile()
    token = randomBytes(32).toString('hex')
    server = createServer((request, response) => void handle(request, response))
    server.listen(0, '127.0.0.1', () => {
      port = (server!.address() as AddressInfo).port
      writeApiFile()
    })
  }

  // Also ends open connections, so a request whose body is still coming cannot run after Off. An open prompt closes.
  const stop = (): void => {
    o.login?.cancel()
    server?.closeAllConnections()
    server?.close()
    server = null
    removeApiFile()
    toAsk.length = 0
    asking?.abort.abort()
  }

  // Off also removes a file left by a crash: it points to a dead port.
  if (access === 'off') stop()
  else start()

  return {
    access: () => access,
    setAccess(next) {
      if (next !== 'full') o.login?.cancel()
      access = next
      log('Access for all agents and apps: ' + AGENT_ACCESS_LABELS[next])
      writeFileSync(join(o.dir, ACCESS_FILE), JSON.stringify({ access }))
      if (access === 'off') stop()
      else start()
    },
    stop,
    // No hashes.
    agents: () => agents.map(({ id, name, level, program }) => ({ id, name, level, program })),
    setAgentLevel,
    removeAgent
  }
}
