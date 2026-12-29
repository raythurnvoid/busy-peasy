import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import type { Provider } from '../../shared/api'
import { deleteAccount, findAccount, getAccount, listAccounts, setAccountStatus } from '../db/accounts'
import { tx, type Db } from '../db/db'
import { cause, log } from '../log'
import type { Cookie } from './browser'

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('hex')
}

// The short name can be missing in the shell of an agent.
export const command = '~/.local/bin/busy-peasy'
export const loginCommand = (provider: Provider, email: string): string =>
  `${command} login ${provider} ${email}`.trimEnd()

export function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

const ended = 'This sign-in has ended. Links last ten minutes. Start again for a new one.'
const unclear = 'Google did not finish the sign-in. Nothing changed. Start again.'
// What a person reads next to the code of a failed sign-in.
const texts: Record<string, string | undefined> = {
  already_connected:
    'This Google account is already saved. Nothing changed. To sign in to it again, start with its account ID.',
  consent_failed: 'Access was not allowed at Google. Nothing changed. Start again.',
  wrong_permissions:
    'Not every calendar box was ticked at Google. Nothing changed. Start again and tick them all.',
  wrong_account:
    'This is not the Google account you want to reconnect. Nothing changed. Start again and choose that account.',
  account_not_found: 'No saved Google account has this number.',
  storage_error: 'Busy Peasy could not save this. Is the disk full? Nothing changed.',
  invalid_email: `This is not an email address. Use: ${command} login google`,
  callback_unavailable: 'The server could not start the sign-in. Try again.',
  browser_unavailable:
    'The browser for the sign-in did not start on this server. The log of Busy Peasy has the reason.',
  empty_address: 'Nothing was pasted. Copy the address of the last page and try again.',
  google_address:
    'This is still a Google page. Finish the login there. The address of the last page starts with http://127.0.0.1. Copy that one and try again.',
  other_address:
    'This is not the address of the last page. That one starts with http://127.0.0.1. Copy it and try again.',
  cut_address:
    'This address is not complete. Copy the whole address of the last page and try again.',
  old_address:
    'This address belongs to another link. Open the newest link and sign in. If the last page does not load, copy its address and paste it into the terminal.',
  refused_address:
    'Google did not accept this address. Check that you copied all of it from the last page and try again.',
  busy_address: 'This sign-in is being finished right now.',
  used_address:
    'This address was already used, and the account is saved. An address works only once.',
  replaced: 'A newer command made a new link. Use that one.',
  stale_request: ended,
  expired: ended,
  cancelled: ended,
  provider_error: unclear,
  missing_grant: unclear,
  identity_failed: unclear,
  verification_failed: unclear
}

export function explain(code: string): string | undefined {
  return texts[code]
}

export class Failure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message = explain(code) ?? code,
    // For the log only.
    options?: ErrorOptions
  ) {
    super(message, options)
  }
}

export function requireValid(valid: unknown): asserts valid {
  if (!valid) throw new Failure(400, 'invalid_request')
}

export interface Client {
  id: string
  name: string
  program: boolean
  digest: string
  level: 'pending' | 'off' | 'read' | 'full' | 'calendar'
}

// For the log.
export const label = ({ program, name, id }: Client): string =>
  `${program ? 'App' : 'Agent'} ${name} (${id})`

interface Policy {
  clients: Client[]
  outlookAccount?: number
}

export interface Grant {
  sub: string
  email: string
  refresh: string
  editable?: true
}

export class Store {
  policy: Policy
  constructor(
    readonly db: Db,
    private key: Buffer,
    private clientId: string,
    initialize: boolean
  ) {
    if (key.length !== 32) throw new Error('Invalid data key')
    db.exec('PRAGMA synchronous = FULL; PRAGMA secure_delete = ON')
    if (initialize) {
      db.exec(
        'CREATE TABLE server (id INTEGER PRIMARY KEY, policy BLOB NOT NULL, last_id INTEGER NOT NULL)'
      )
      db.prepare('INSERT INTO server VALUES (1, ?, 0)').run(this.seal('policy', { clients: [] }))
    }
    // Older versions kept more here. It is ignored.
    const row = db.prepare('SELECT policy FROM server WHERE id=1').get()
    this.policy = this.open('policy', row!.policy as Uint8Array)
    for (const account of listAccounts(db)) this.secret(account.id, account.provider)
    // Drop inaccessible events immediately. Remember the gap until the calendar is back or its account is removed.
    db.exec(`
      -- SQLite can reuse the largest ID after a deletion. An old agent link must stay invalid.
      CREATE TABLE IF NOT EXISTS event_sequence (id INTEGER PRIMARY KEY, last_id INTEGER NOT NULL);
      INSERT OR IGNORE INTO event_sequence SELECT 1, coalesce(max(id), 0) FROM events;
      CREATE TRIGGER IF NOT EXISTS assign_event_id AFTER INSERT ON events
        BEGIN
          UPDATE event_sequence SET last_id=max(last_id+1, new.id) WHERE id=1;
          UPDATE events SET id=(SELECT last_id FROM event_sequence WHERE id=1)
            WHERE id=new.id AND new.id < (SELECT last_id FROM event_sequence WHERE id=1);
        END;
      CREATE TABLE IF NOT EXISTS calendar_sequence (id INTEGER PRIMARY KEY, last_id INTEGER NOT NULL);
      INSERT OR IGNORE INTO calendar_sequence SELECT 1, coalesce(max(id), 0) FROM calendars;
      CREATE TRIGGER IF NOT EXISTS assign_calendar_id AFTER INSERT ON calendars
        BEGIN
          UPDATE calendar_sequence SET last_id=max(last_id+1, new.id) WHERE id=1;
          UPDATE calendars SET id=(SELECT last_id FROM calendar_sequence WHERE id=1)
            WHERE id=new.id AND new.id < (SELECT last_id FROM calendar_sequence WHERE id=1);
        END;
      CREATE TABLE IF NOT EXISTS missing_calendars (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        remote_id TEXT NOT NULL, name TEXT NOT NULL, UNIQUE(account_id, remote_id)
      );
      CREATE TRIGGER IF NOT EXISTS remember_calendar AFTER DELETE ON calendars
        WHEN EXISTS (SELECT 1 FROM accounts WHERE id=old.account_id)
        BEGIN
          INSERT INTO missing_calendars(account_id,remote_id,name)
          VALUES(old.account_id,old.remote_id,old.name);
        END;
      CREATE TRIGGER IF NOT EXISTS restored_calendar AFTER INSERT ON calendars
        BEGIN
          DELETE FROM missing_calendars WHERE account_id=new.account_id AND remote_id=new.remote_id;
        END;
      -- Rebuild guest suggestions only from calendars the account still has.
      CREATE TRIGGER IF NOT EXISTS forget_calendar_guests AFTER DELETE ON calendars
        WHEN EXISTS (SELECT 1 FROM accounts WHERE id=old.account_id)
        BEGIN
          DELETE FROM people WHERE account_id=old.account_id;
          INSERT INTO people
            SELECT old.account_id, email, max(name), max(seen) FROM (
              SELECT lower(g.value ->> 'email') AS email, g.value ->> 'name' AS name, e.start_utc AS seen
                FROM events e JOIN calendars c ON c.id=e.calendar_id, json_each(e.attendees) g
                WHERE c.account_id=old.account_id AND NOT coalesce(g.value ->> 'resource', 0)
              UNION ALL
              SELECT lower(e.organizer_email), e.organizer_name, e.start_utc
                FROM events e JOIN calendars c ON c.id=e.calendar_id
                WHERE c.account_id=old.account_id AND e.attendees != '[]'
            ) WHERE email != '' AND is_person(email) GROUP BY email;
        END;
    `)
    this.change((policy) => {
      // As on Windows, an agent that waits at a restart asks again.
      policy.clients = policy.clients.filter((c) => c.level !== 'pending')
    })
  }

  private seal(type: string, value: unknown): Buffer {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    cipher.setAAD(Buffer.from(JSON.stringify(['BPK1', this.clientId, type])))
    const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
    return Buffer.concat([Buffer.from('BPK1'), nonce, cipher.getAuthTag(), data])
  }

  private open<T>(type: string, input: Uint8Array): T {
    const data = Buffer.from(input)
    if (data.toString('hex', 0, 4) !== '42504b31') throw new Error('Unknown record')
    const cipher = createDecipheriv('aes-256-gcm', this.key, data.subarray(4, 16))
    cipher.setAAD(Buffer.from(JSON.stringify(['BPK1', this.clientId, type])))
    cipher.setAuthTag(data.subarray(16, 32))
    try {
      return JSON.parse(
        Buffer.concat([cipher.update(data.subarray(32)), cipher.final()]).toString()
      )
    } catch {
      throw new Error('The data key does not fit the saved data')
    }
  }

  change(mutate: (policy: Policy) => void): void {
    const next = structuredClone(this.policy)
    mutate(next)
    try {
      if (
        !this.db.prepare('UPDATE server SET policy=? WHERE id=1').run(this.seal('policy', next))
          .changes
      )
        throw new Error('No settings row')
      this.policy = next
    } catch (error) {
      log('The settings could not be saved: ' + cause(error))
      throw new Failure(503, 'storage_error')
    }
  }

  private secret<T>(id: number, provider: Provider): T {
    const account = getAccount(this.db, id)
    if (!account?.secret || account.provider !== provider)
      throw new Failure(404, 'account_not_found')
    return this.open(provider + ':' + id + ':' + account.email, account.secret)
  }

  grant(id: number): Grant {
    return this.secret(id, 'google')
  }

  // An Outlook account keeps the cookies of its Microsoft session.
  cookies(id: number): Cookie[] {
    return this.secret(id, 'outlook')
  }

  check(grant: Grant, target?: number): void {
    if (target !== undefined) {
      const current = this.grant(target)
      if (current.sub !== grant.sub || current.email !== grant.email)
        throw new Failure(409, 'wrong_account', undefined, {
          cause: current.email === grant.email ? 'another Google user ID' : 'another email'
        })
    } else {
      for (const account of listAccounts(this.db)) {
        if (account.provider !== 'google') continue
        // Google can change the address of an account.
        if (account.email === grant.email || this.grant(account.id).sub === grant.sub)
          throw new Failure(
            409,
            'already_connected',
            `This Google account is already saved as ${account.email}. Nothing changed. To save it with the new address, first run: ${command} disconnect ${account.email}`
          )
      }
    }
  }

  private add(provider: Provider, email: string): number {
    const row = this.db
      .prepare('UPDATE server SET last_id=last_id+1 WHERE id=1 RETURNING last_id')
      .get()
    const id = Number(row!.last_id)
    this.db
      .prepare('INSERT INTO accounts (id,provider,email,created_at) VALUES (?,?,?,?)')
      .run(id, provider, email, Date.now())
    return id
  }

  save(grant: Grant, target?: number): number {
    return tx(this.db, () => {
      this.check(grant, target)
      const id = target ?? this.add('google', grant.email)
      this.rotate(id, grant)
      setAccountStatus(this.db, id, 'syncing', null)
      return id
    })
  }

  // A known account keeps its ID and its calendars.
  saveOutlook(email: string, cookies: Cookie[]): number {
    return tx(this.db, () => {
      const id = findAccount(this.db, 'outlook', email)?.id ?? this.add('outlook', email)
      this.keep(id, 'outlook', email, cookies)
      setAccountStatus(this.db, id, 'syncing', null)
      return id
    })
  }

  rotate(id: number, grant: Grant): void {
    this.keep(id, 'google', grant.email, grant)
  }

  keep(id: number, provider: Provider, email: string, value: Grant | Cookie[]): void {
    const secret = this.seal(provider + ':' + id + ':' + email, value)
    if (
      !this.db.prepare('UPDATE accounts SET secret=? WHERE id=? AND email=?').run(secret, id, email)
        .changes
    )
      throw new Failure(409, 'account_changed')
  }

  remove(id: number): void {
    if (!getAccount(this.db, id)) throw new Failure(404, 'account_not_found')
    deleteAccount(this.db, id)
  }

  // Accounts that lost a calendar.
  missing(): number[] {
    const rows = this.db.prepare('SELECT DISTINCT account_id FROM missing_calendars').all()
    return rows.map((row) => Number(row.account_id))
  }
}
