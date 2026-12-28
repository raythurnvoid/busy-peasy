import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { finishSync, getAccount, listAccounts, setAccountStatus } from '../db/accounts'
import type { Sessions } from '../event-writes'
import { cause, firstSyncs, log, stillSignedOut, synced, syncName } from '../log'
import { GoogleAuthError, type GoogleDeps } from '../providers/google/client'
import { GOOGLE_SCOPES, LABELS_SCOPE } from '../providers/google/oauth'
import { syncGoogleAccount } from '../providers/google/sync'
import { getGoogleSeries } from '../providers/google/write'
import { syncOutlookAccount } from '../providers/outlook/sync'
import { CalendarWriteError } from '../providers/write'
import { Failure, loginCommand, randomToken, type Grant, type Store } from './store'
import { withOutlook, type OutlookAccess } from './outlook'

const oldScopes = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
]
const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const challenge = (verifier: string): string =>
  createHash('sha256').update(verifier).digest('base64url')

export interface OAuthClient {
  clientId: string
  clientSecret: string
  windows?: boolean
}

const scopes = ['openid', 'email', ...GOOGLE_SCOPES, LABELS_SCOPE]

export function begin(
  config: OAuthClient,
  redirect: string,
  email?: string
): {
  url: string
  redirect: string
  nonce: string
  verifier: string
  state: string
} {
  const nonce = randomToken()
  const verifier = randomToken()
  const state = randomToken()
  const args = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirect,
    scope: scopes.join(' '),
    response_type: 'code',
    access_type: 'offline',
    prompt: 'select_account consent',
    // Google opens the login of this account.
    ...(email && { login_hint: email, prompt: 'consent' }),
    code_challenge_method: 'S256',
    code_challenge: challenge(verifier),
    nonce,
    state
  })
  return {
    url: 'https://accounts.google.com/o/oauth2/v2/auth?' + args,
    nonce,
    verifier,
    state,
    redirect
  }
}

interface Tokens {
  access_token: string
  expires_in: number
  refresh_token?: string
  id_token?: string
  scope?: string
  error?: string
}

async function tokens(
  config: OAuthClient,
  args: Record<string, string>,
  signal: AbortSignal,
  editable = true
): Promise<Tokens> {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    redirect: 'error',
    signal,
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      ...args
    })
  })
  const value = (await response.json().catch((error) => {
    throw error instanceof SyntaxError ? new Error(`HTTP ${response.status} without JSON`) : error
  })) as Tokens
  const status = `HTTP ${response.status} ${value.error ?? ''}`.trim()
  if (response.status === 400 && value.error === 'invalid_grant') throw new GoogleAuthError(status)
  if (
    !response.ok ||
    !value.access_token ||
    !Number.isFinite(value.expires_in) ||
    value.expires_in <= 0
  )
    throw new Failure(502, 'provider_error', undefined, { cause: status })
  if (value.scope !== undefined || args.grant_type === 'authorization_code') {
    const actual = new Set(
      (value.scope ?? '')
        .split(' ')
        .map((s) => (s === 'https://www.googleapis.com/auth/userinfo.email' ? 'email' : s))
    )
    const expected = editable ? scopes : oldScopes
    // Both apps can use the classic colors if the user declines labels.
    if (editable) actual.add(LABELS_SCOPE)
    const missing = expected.filter((s) => !actual.has(s)).map((s) => s.split('/').at(-1))
    if (missing.length || actual.size !== expected.length)
      throw new Failure(409, 'wrong_permissions', undefined, {
        cause: missing.length
          ? 'a box at Google was not ticked: ' + missing.join(', ')
          : 'Google gave more than Busy Peasy asked for'
      })
  }
  return value
}

export async function exchange(
  config: OAuthClient,
  code: string,
  attempt: ReturnType<typeof begin>
): Promise<Grant> {
  const value = await tokens(
    config,
    {
      grant_type: 'authorization_code',
      redirect_uri: attempt.redirect,
      code,
      code_verifier: attempt.verifier
    },
    AbortSignal.timeout(20_000)
  )
  if (!value.refresh_token || !value.id_token) throw new Failure(409, 'missing_grant')
  const identity = await verify(config, value.id_token, attempt.nonce)
  return { ...identity, refresh: value.refresh_token, editable: true }
}

async function verify(
  config: OAuthClient,
  token: string,
  nonce?: string
): Promise<Pick<Grant, 'sub' | 'email'>> {
  const { payload } = await jwtVerify(token, keys, {
    issuer: ['https://accounts.google.com', 'accounts.google.com'],
    audience: config.clientId,
    algorithms: ['RS256'],
    requiredClaims: ['sub', 'exp', 'iat'],
    maxTokenAge: '10m',
    clockTolerance: 30
  })
  if (
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    payload.aud !== config.clientId ||
    (nonce !== undefined && payload.nonce !== nonce) ||
    payload.email_verified !== true ||
    typeof payload.email !== 'string' ||
    !payload.email ||
    (payload.azp && payload.azp !== config.clientId)
  )
    throw new Failure(409, 'identity_failed')
  const email = payload.email.toLowerCase()
  return { sub: payload.sub, email }
}

export interface Renewal {
  grant: Grant
  access: { token: string; until: number }
}

function needsSignIn(error: unknown): boolean {
  return (
    error instanceof GoogleAuthError ||
    (error instanceof Failure &&
      ['wrong_permissions', 'wrong_account', 'identity_failed', 'needs_sign_in'].includes(error.code))
  )
}

export async function renew(
  config: OAuthClient,
  grant: Grant,
  signal: AbortSignal
): Promise<Renewal> {
  const result = await tokens(
    config,
    { grant_type: 'refresh_token', refresh_token: grant.refresh },
    signal,
    !!(config.windows || grant.editable)
  )
  if (result.id_token) {
    const identity = await verify(config, result.id_token)
    if (identity.sub !== grant.sub || identity.email !== grant.email)
      throw new Failure(409, 'wrong_account')
  }
  signal.throwIfAborted()
  return {
    grant: result.refresh_token ? { ...grant, refresh: result.refresh_token } : grant,
    access: { token: result.access_token, until: Date.now() + result.expires_in * 1000 - 120_000 }
  }
}

// renew takes two minutes off the time Google gave.
export function lifetime({ until }: Renewal['access']): string {
  return `token lasts ${Math.round((until - Date.now()) / 1000) + 120} s`
}

interface Session {
  controller: AbortController
  retryAt?: number
  access?: Renewal['access']
  outlook?: OutlookAccess
  renewing?: Promise<OutlookAccess>
  refreshing?: Promise<string>
  syncing?: Promise<void>
  queued?: boolean
  confirmed?: boolean
}

// One session per account, shared by sync and agent requests.
export class Google {
  private sessions = new Map<number, Session>()
  // When the log last said that an account must sign in again.
  private signedOut = new Map<number, number>()
  constructor(
    private store: Store,
    private config: OAuthClient
  ) {}

  invalidate(id: number, reason?: string): void {
    this.sessions.get(id)?.controller.abort(reason)
    this.sessions.delete(id)
  }

  stop(): void {
    for (const id of this.sessions.keys()) this.invalidate(id)
  }

  current(id: number): boolean {
    return this.sessions.get(id)?.confirmed === true
  }

  private email(id: number): string | undefined {
    return getAccount(this.store.db, id)?.email
  }

  private session(id: number): Session {
    if (!this.sessions.has(id)) this.sessions.set(id, { controller: new AbortController() })
    return this.sessions.get(id)!
  }

  connect(id: number, access: Renewal['access'] | OutlookAccess, login: string): void {
    this.invalidate(id, 'replaced')
    firstSyncs.set(id, login)
    const session = this.session(id)
    if ('renewAt' in access) session.outlook = access
    else session.access = access
    this.sync(id)
  }

  private async refresh(id: number, session: Session): Promise<string> {
    const grant = this.store.grant(id)
    const signal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(20_000)])
    const result = await renew(this.config, grant, signal).catch((error) => {
      log(`Renewal ${grant.email}: failed: ${cause(error)}`)
      throw error
    })
    signal.throwIfAborted()
    log(`Renewal ${grant.email}: ok, ${lifetime(result.access)}`)
    if (result.grant.refresh !== grant.refresh) this.store.rotate(id, result.grant)
    session.access = result.access
    return result.access.token
  }

  private async request<T>(
    id: number,
    action: (deps: GoogleDeps, signal: AbortSignal) => Promise<T>,
    timeout = 120_000,
    beforeWrite?: () => void
  ): Promise<T> {
    if (getAccount(this.store.db, id)?.status === 'needs-sign-in')
      throw new Failure(409, 'needs-sign-in')
    const session = this.session(id)
    const signal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(timeout)])
    const deps: GoogleDeps = {
      getAccessToken: async () => {
        signal.throwIfAborted()
        if (session.access && session.access.until > Date.now()) return session.access.token
        session.refreshing ??= this.refresh(id, session).finally(() => {
          session.refreshing = undefined
        })
        return session.refreshing
      },
      sleep: (ms) => sleep(ms, undefined, { signal }),
      fetch: async (url, init) => {
        if (session.retryAt && Date.now() < session.retryAt) throw new Failure(429, 'rate_limited')
        if (init?.method !== 'GET') beforeWrite?.()
        const reply = await fetch(url, {
          ...init,
          redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)])
        })
        const delay = reply.headers.get('retry-after')
        if (delay && (reply.status === 429 || reply.status === 503)) {
          const until = /^\d+$/.test(delay) ? Date.now() + Number(delay) * 1000 : Date.parse(delay)
          if (until > Date.now()) {
            session.retryAt = until
            await reply.body?.cancel()
            throw new Failure(429, 'rate_limited')
          }
        }
        return reply
      }
    }
    for (let retry = 0; ; retry++) {
      try {
        const value = await action(deps, signal)
        signal.throwIfAborted()
        return value
      } catch (error) {
        const { aborted, reason } = session.controller.signal
        if (aborted) throw new Failure(409, 'account_changed', undefined, { cause: reason })
        if (
          error instanceof GoogleAuthError &&
          session.access &&
          session.access.until > Date.now() &&
          !retry
        ) {
          log(`Renewal ${this.email(id)}: Google refused the current token. Asking for a new one`)
          session.access = undefined
          continue
        }
        if (needsSignIn(error)) {
          this.invalidate(id)
          log(`Account #${id} ${this.email(id)}: must sign in again: ${cause(error)}`)
          this.signedOut.set(id, Date.now())
          const { provider, email } = getAccount(this.store.db, id)!
          const how = 'Sign in again: ' + loginCommand(provider, email)
          setAccountStatus(this.store.db, id, 'needs-sign-in', how)
          throw new Failure(409, 'needs-sign-in', undefined, { cause: error })
        }
        if (error instanceof CalendarWriteError) throw error
        if (!session.access || session.access.until <= Date.now()) session.confirmed = false
        throw new Failure(502, 'provider_error', 'The calendar provider did not complete the request.', { cause: error })
      }
    }
  }

  series(id: number, calendar: string, series: string): Promise<unknown> {
    return this.request(id, (deps) => getGoogleSeries(deps, calendar, series))
  }

  calendarSessions(beforeWrite?: () => void): Sessions {
    return {
      db: this.store.db,
      withGoogle: (_, id, action) => this.request(id, action, undefined, beforeWrite),
      withOutlook: (_, account, action) =>
        this.request(account.id, (deps, signal) =>
          withOutlook(this.store, account, this.session(account.id), deps, signal, action),
          undefined, beforeWrite
        )
    }
  }

  async syncAccount(id: number): Promise<void> {
    const session = this.session(id)
    this.sync(id)
    const current = session.syncing
    await current
    if (session.syncing !== current) await session.syncing
  }

  // Keep one follow-up when a request arrives after a running sync has already read some events.
  sync(only?: number): void {
    const db = this.store.db
    for (const account of listAccounts(db)) {
      const id = account.id
      if (only !== undefined && id !== only) continue
      if (account.status === 'needs-sign-in') {
        // Once a day, so the log of today also shows why a calendar is old.
        if (Date.now() - (this.signedOut.get(id) ?? 0) >= 86_400_000) {
          log(stillSignedOut(account))
          this.signedOut.set(id, Date.now())
        }
        continue
      }
      const session = this.session(id)
      if (session.syncing) {
        session.queued = true
        continue
      }
      if (session.retryAt && Date.now() < session.retryAt) continue
      setAccountStatus(db, id, 'syncing', null)
      const name = syncName(account)
      const start = Date.now()
      session.syncing = (
        account.provider === 'outlook'
          ? // The first sync of a big calendar has many requests. Each one has its own limit.
            this.request(
              id,
              (deps, signal) =>
                withOutlook(this.store, account, session, deps, signal, (outlook) =>
                  syncOutlookAccount({ ...outlook, db, now: Date.now }, id)
                ),
              30 * 60_000
            )
          : this.request(id, (deps, signal) => {
              const server = this.store.grant(id).editable ? 'full' : 'read'
              return syncGoogleAccount({ ...deps, signal, server, db, now: Date.now }, id)
            })
      )
        .then((count) => {
          if (session.controller.signal.aborted) return
          session.confirmed = finishSync(db, id, 'ok', null, Date.now())
          log(`${name} ${synced(count, start)}`)
        })
        .catch((error) => {
          const { code } = error as Failure
          if (code === 'account_changed') return log(`${name} stopped: ${cause(error)}`)
          const wait = session.retryAt && session.retryAt > Date.now()
          const next =
            code === 'needs-sign-in'
              ? 'after a new sign-in'
              : wait
                ? 'after ' + new Date(session.retryAt!).toISOString()
                : 'in two minutes'
          log(`${name} failed: ${cause(error)}. Next try ${next}`)
          if (session.controller.signal.aborted) return
          session.confirmed = false
          finishSync(db, id, 'error', 'Sync failed. Retrying.')
        })
        .finally(() => {
          session.syncing = undefined
          if (session.queued && !session.controller.signal.aborted) {
            session.queued = false
            this.sync(id)
          }
        })
    }
  }
}
