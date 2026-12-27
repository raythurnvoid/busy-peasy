import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { appendFileSync, renameSync, statSync } from 'node:fs'
import type { Account } from '../shared/api'

// One line for each event, to see later what happened and why. Never log a token, a code, the address of a login page
// or the text of an event. IDs, emails and counts are enough.

const MAX_FILE = 2_000_000
let file: string | undefined

// Linux keeps the console in the journal. The installed Windows app has no console, so it needs a file.
export function logTo(path: string): void {
  file = path
}

export function log(text: string): void {
  const line = text.replace(/\p{Cc}+/gu, ' ')
  console.info(line)
  if (file) append(file, new Date().toISOString() + ' ' + line)
}

// At 2 MB the file becomes <name>.old and replaces the one before it.
export function append(path: string, line: string): void {
  try {
    if ((statSync(path, { throwIfNoEntry: false })?.size ?? 0) > MAX_FILE)
      renameSync(path, path + '.old')
  } catch {
    // Another program holds it open. Try again at the next line.
  }
  try {
    appendFileSync(path, line + '\n')
  } catch {
    // A full disk must not stop the app.
  }
}

// Short words and small numbers only. A URL, a quoted reply, a token or an email address does not pass.
const isPlain = (text: string): boolean =>
  text.length < 200 &&
  text
    .split(/[ .,:()]+/)
    .every((word) =>
      /^(?:sign-in|data-key|google-client-secret|[a-z_'’]{0,40}|\d{1,3})$/i.test(word)
    )

// The kind of error and the first place in our code.
export function place(error: Error): string {
  const stack = (error.stack ?? '').replace(error.message, '')
  const at = /^ {4}at (?:async |new )?([\w.$<>]{1,60} )?.*?([\w.-]*\.\w+:\d+):\d+\)?$/m.exec(stack)
  return error.constructor.name + (at ? ` at ${at[1] ?? ''}${at[2]}` : '')
}

// For an error that nothing caught.
export function trace(error: unknown): string {
  const why = cause(error)
  const where = error instanceof Error ? place(error) : why
  return why.startsWith(where) ? why : where + ': ' + why
}

// Why something failed. The message of a library error can hold a URL, a reply or a token, so never log it unchecked.
export function cause(error: unknown): string {
  // A set, because an error and its cause often have the same code.
  const parts = new Set<string>()
  for (let depth = 0; depth < 4 && (error !== undefined || !depth); depth++) {
    if (!(error instanceof Error)) {
      parts.add(typeof error === 'string' && isPlain(error) ? error : 'unknown error')
      break
    }
    const { code } = error as { code?: unknown }
    // Our own codes say enough. Their messages are written for the person who signs in.
    // An Outlook message already ends with its code, after the HTTP status.
    const own =
      typeof code === 'string' &&
      /^[a-z_-]{1,40}$/.test(code) &&
      !error.message.endsWith(' ' + code)
    const system = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,60}$/.test(code)
    // Chromium puts the address behind the name of a network error.
    const network = /^(?:net::)?(ERR_[A-Z_]{3,40})\b/.exec(error.message)?.[1]
    if (own || system) parts.add(code as string)
    else if (network) parts.add(network)
    if (!own && !network && error.message && isPlain(error.message)) parts.add(error.message)
    else if (!own && !system && !network) parts.add(place(error))
    error = error.cause
  }
  return [...parts].join(': ')
}

// The end of a line about the account that someone chose. wanted: the account this login is for.
export function emailMatch(email: string, wanted?: string): string {
  if (!wanted) return ''
  return email === wanted ? ', the email matches' : ', but this login is for ' + wanted
}

// Tells the lines of one login apart from those of another. Random, and used nowhere else.
export const loginId = (): string => randomBytes(3).toString('hex')

// The login that saved an account and still waits for its first sync, by account ID.
export const firstSyncs = new Map<number, string>()

// Call it when the sync starts. A sync from before the login can still end after it.
export function syncName(account: { id: number; email: string }): string {
  const login = firstSyncs.get(account.id)
  firstSyncs.delete(account.id)
  return login ? `Login ${login}: first sync` : `Sync ${account.email}:`
}

// An account that nobody signed in again. Its syncs are skipped, so they write no line.
export function stillSignedOut(account: Pick<Account, 'id' | 'email' | 'lastSyncAt'>): string {
  const last = account.lastSyncAt ? new Date(account.lastSyncAt).toISOString() : 'never'
  return `Account #${account.id} ${account.email}: still must sign in again. Last sync: ${last}`
}

export interface SyncCount {
  calendars: number
  full: number
  changes: number
}

export function synced(count: SyncCount | void, start: number): string {
  const text = `ok in ${((Date.now() - start) / 1000).toFixed(1)} s`
  if (!count) return text
  const { calendars, full, changes } = count
  if (!full) return `${text}, partial, ${changes} change${changes === 1 ? '' : 's'}`
  const which = full === calendars ? 'full' : `full for ${full} of ${calendars} calendars`
  return `${text}, ${which}, ${changes} event${changes === 1 ? '' : 's'} read`
}

// The agent whose call runs now. Without one, the change comes from the app window.
export const agentName = new AsyncLocalStorage<string>()
