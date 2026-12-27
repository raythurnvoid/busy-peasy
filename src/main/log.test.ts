import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cause, firstSyncs, log, logTo, synced, syncName, trace } from './log'
import { GoogleHttpError } from './providers/google/client'
import { OutlookHttpError } from './providers/outlook/client'
import { Failure } from './server/store'

afterEach(() => vi.restoreAllMocks())

describe('cause', () => {
  it.each([
    [new Failure(409, 'wrong_permissions'), 'wrong_permissions'],
    [new Failure(409, 'needs-sign-in'), 'needs-sign-in'],
    [
      new Failure(502, 'provider_error', undefined, { cause: 'HTTP 503 server_error' }),
      'provider_error: HTTP 503 server_error'
    ],
    [
      new Failure(502, 'provider_error', undefined, {
        cause: new Failure(502, 'provider_error', undefined, { cause: 'HTTP 503' })
      }),
      'provider_error: HTTP 503'
    ],
    [new Error('No credential data-key'), 'No credential data-key'],
    [
      new OutlookHttpError(403, 'ErrorCalendarIsCancelledForDecline'),
      'Outlook 403 ErrorCalendarIsCancelledForDecline'
    ],
    [new OutlookHttpError(502, 'unknown'), 'Outlook 502 unknown'],
    [new GoogleHttpError(403, 'rateLimitExceeded'), 'Google 403 rateLimitExceeded'],
    [
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:41234'), {
          code: 'ECONNREFUSED'
        })
      }),
      'fetch failed: ECONNREFUSED'
    ],
    [
      Object.assign(new Error('database is locked'), { code: 'ERR_SQLITE_ERROR' }),
      'ERR_SQLITE_ERROR: database is locked'
    ],
    [
      new Error('net::ERR_NAME_NOT_RESOLVED at https://example.com/?code=private'),
      'ERR_NAME_NOT_RESOLVED'
    ],
    [
      new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      'The operation was aborted due to timeout'
    ]
  ])('explains %s', (error, text) => {
    expect(cause(error)).toBe(text)
  })

  // Shapes of real secrets in the messages that Node, jose and SQLite write.
  it.each([
    'Failed to parse URL from http://127.0.0.1:41234/callback?code=4/0AbCd&state=ab12',
    `Unexpected token 'y', "ya29.a0AfB_by"... is not valid JSON`,
    '1//0gAbCdEfGhIjKlMnOpQrStUvWxYz',
    'GOCSPX-AbCdEfGhIjKlMnOpQrStUvWxYz',
    'a1b2'.repeat(16),
    'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJvbmUifQ.c2ln',
    'No event named "Lunch with Ann"',
    'guest@example.com refused'
  ])('names only the place for %s', (message) => {
    expect(cause(new TypeError(message))).toMatch(/^TypeError at (?:[\w.]+ )?log\.test\.ts:\d+$/)
    expect(cause(message)).toBe('unknown error')
    expect(cause(new Failure(502, 'provider_error', undefined, { cause: message }))).toBe(
      'provider_error: unknown error'
    )
  })
})

it('names the place of an error that nothing caught, once', () => {
  expect(trace(new TypeError('fetch failed'))).toMatch(
    /^TypeError at .*log\.test\.ts:\d+: fetch failed$/
  )
  expect(trace(new Error('"Lunch"'))).toMatch(/^Error at \S*log\.test\.ts:\d+$/)
  expect(trace('stopped')).toBe('stopped')
})

describe('log', () => {
  it('keeps one line for each event, in the console and in a file of limited size', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const dir = mkdtempSync(join(tmpdir(), 'busy-peasy-log-'))
    const file = join(dir, 'busy-peasy.log')
    try {
      logTo(file)
      log('one\ntwo\u001b[31m')
      expect(info).toHaveBeenLastCalledWith('one two [31m')
      expect(readFileSync(file, 'utf8')).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z one two \[31m\n$/)
      writeFileSync(file, 'x'.repeat(2_000_001))
      log('next')
      expect(statSync(file + '.old').size).toBe(2_000_001)
      expect(readFileSync(file, 'utf8')).toMatch(/^\S+ next\n$/)
      logTo(join(dir, 'missing', 'busy-peasy.log'))
      expect(() => log('a full disk does not stop the app')).not.toThrow()
    } finally {
      logTo('')
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('gives the first sync after a login the ID of that login, once', () => {
    const account = { id: 7, email: 'one@example.com' }
    firstSyncs.set(7, 'abc123')
    expect(syncName(account)).toBe('Login abc123: first sync')
    expect(syncName(account)).toBe('Sync one@example.com:')
  })

  it.each([
    [{ calendars: 2, full: 0, changes: 0 }, 'ok in 0.0 s, partial, 0 changes'],
    [{ calendars: 2, full: 0, changes: 1 }, 'ok in 0.0 s, partial, 1 change'],
    [{ calendars: 2, full: 2, changes: 83 }, 'ok in 0.0 s, full, 83 events read'],
    [{ calendars: 4, full: 1, changes: 5 }, 'ok in 0.0 s, full for 1 of 4 calendars, 5 events read']
  ])('describes a sync of %o', (count, text) => {
    expect(synced(count, Date.now())).toBe(text)
  })
})
