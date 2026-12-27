import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { finishSync, getAccount, listAccounts, setAccountStatus } from '../db/accounts'
import { GoogleAuthError, type GoogleDeps } from '../providers/google/client'
import { GOOGLE_SCOPES, LABELS_SCOPE } from '../providers/google/oauth'
import { syncGoogleAccount } from '../providers/google/sync'
import { getGoogleSeries } from '../providers/google/write'
import { Failure, randomToken, type Grant, type Store } from './store'
import { renewHosted } from './hosted'

const scopes = [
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
  ownerOnly?: boolean
}

export interface Config extends OAuthClient {
  origin: string
}

function permissions(config: OAuthClient): string[] {
  if (config.ownerOnly) return ['openid', 'email']
  if (!config.windows) return scopes
  return ['openid', 'email', ...GOOGLE_SCOPES, LABELS_SCOPE]
}

export function begin(
  config: OAuthClient,
  redirect: string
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
    scope: permissions(config).join(' '),
    response_type: 'code',
    access_type: config.ownerOnly ? 'online' : 'offline',
    prompt: config.ownerOnly ? 'select_account' : 'select_account consent',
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
  signal: AbortSignal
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
  const value = (await response.json()) as Tokens
  if (response.status === 400 && value.error === 'invalid_grant') throw new GoogleAuthError()
  if (
    !response.ok ||
    !value.access_token ||
    !Number.isFinite(value.expires_in) ||
    value.expires_in <= 0
  )
    throw new Failure(502, 'provider_error')
  if (value.scope !== undefined || args.grant_type === 'authorization_code') {
    const actual = new Set(
      (value.scope ?? '')
        .split(' ')
        .map((s) => (s === 'https://www.googleapis.com/auth/userinfo.email' ? 'email' : s))
    )
    const expected = permissions(config)
    // Windows can use the classic colors if the user declines labels.
    if (config.windows && !config.ownerOnly) actual.add(LABELS_SCOPE)
    if (actual.size !== expected.length || expected.some((s) => !actual.has(s)))
      throw new Failure(409, 'wrong_permissions')
  }
  return value
}

async function redeem(
  config: OAuthClient,
  code: string,
  attempt: ReturnType<typeof begin>
): Promise<Tokens> {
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
  return value
}

export async function verifyOwner(
  config: OAuthClient,
  code: string,
  attempt: ReturnType<typeof begin>,
  owner: string | undefined
): Promise<Pick<Grant, 'sub' | 'email'>> {
  const client = { ...config, ownerOnly: true }
  const value = await redeem(client, code, attempt)
  if (!value.id_token) throw new Failure(403, 'wrong_owner')
  const user = await verify(client, value.id_token, attempt.nonce)
  if (owner !== undefined && user.sub !== owner) throw new Failure(403, 'wrong_owner')
  return user
}

export async function exchange(
  config: OAuthClient,
  code: string,
  attempt: ReturnType<typeof begin>
): Promise<Grant> {
  const value = await redeem(config, code, attempt)
  if (!value.refresh_token || !value.id_token) throw new Failure(409, 'missing_grant')
  const identity = await verify(config, value.id_token, attempt.nonce)
  return { ...identity, refresh: value.refresh_token }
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

export function needsSignIn(error: unknown): boolean {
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
  if (grant.webClient) return renewHosted(grant, !!config.windows, signal)
  const result = await tokens(
    config,
    { grant_type: 'refresh_token', refresh_token: grant.refresh },
    signal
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

interface Session {
  controller: AbortController
  retryAt?: number
  access?: Renewal['access']
  refreshing?: Promise<string>
  syncing?: Promise<void>
  queued?: boolean
  confirmed?: boolean
}

export class Google {
  private sessions = new Map<number, Session>()
  constructor(
    private store: Store,
    private config: Config
  ) {}

  invalidate(id: number): void {
    this.sessions.get(id)?.controller.abort()
    this.sessions.delete(id)
  }

  stop(): void {
    for (const id of this.sessions.keys()) this.invalidate(id)
  }

  current(id: number): boolean {
    return this.sessions.get(id)?.confirmed === true
  }

  private session(id: number): Session {
    if (!this.sessions.has(id)) this.sessions.set(id, { controller: new AbortController() })
    return this.sessions.get(id)!
  }

  connect(id: number, access: Renewal['access']): void {
    this.invalidate(id)
    this.session(id).access = access
    this.sync(id)
  }

  private async refresh(id: number, session: Session): Promise<string> {
    const grant = this.store.grant(id)
    const signal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(20_000)])
    const result = await renew(this.config, grant, signal)
    signal.throwIfAborted()
    if (result.grant.refresh !== grant.refresh) this.store.rotate(id, result.grant)
    session.access = result.access
    return result.access.token
  }

  private async read<T>(
    id: number,
    action: (deps: GoogleDeps, signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const session = this.session(id)
    const signal = AbortSignal.any([session.controller.signal, AbortSignal.timeout(120_000)])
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
        if (session.controller.signal.aborted) throw new Failure(409, 'account_changed')
        if (
          error instanceof GoogleAuthError &&
          session.access &&
          session.access.until > Date.now() &&
          !retry
        ) {
          session.access = undefined
          continue
        }
        if (needsSignIn(error)) {
          this.invalidate(id)
          setAccountStatus(this.store.db, id, 'needs-sign-in', 'Sign in again.')
          throw new Failure(409, 'needs-sign-in')
        }
        if (!session.access || session.access.until <= Date.now()) session.confirmed = false
        throw new Failure(502, 'provider_error')
      }
    }
  }

  series(id: number, calendar: string, series: string): Promise<unknown> {
    if (getAccount(this.store.db, id)?.status === 'needs-sign-in')
      throw new Failure(409, 'needs-sign-in')
    return this.read(id, (deps) => getGoogleSeries(deps, calendar, series))
  }

  // Keep one follow-up when a request arrives after a running sync has already read some events.
  sync(only?: number): void {
    const db = this.store.db
    for (const account of listAccounts(db)) {
      const id = account.id
      if ((only !== undefined && id !== only) || account.status === 'needs-sign-in') continue
      const session = this.session(id)
      if (session.syncing) {
        session.queued = true
        continue
      }
      if (session.retryAt && Date.now() < session.retryAt) continue
      setAccountStatus(db, id, 'syncing', null)
      session.syncing = this.read(id, (deps, signal) =>
        syncGoogleAccount({ ...deps, signal, readOnly: true, db, now: Date.now }, id)
      )
        .then(() => {
          if (!session.controller.signal.aborted)
            session.confirmed = finishSync(db, id, 'ok', null, Date.now())
        })
        .catch(() => {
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
