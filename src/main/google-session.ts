import { app, net, safeStorage, shell } from 'electron'
import { existsSync, readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import type { Account } from '../shared/api'
import { findAccount, getAccount, upsertAccount } from './db/accounts'
import type { Db } from './db/db'
import { cause, firstSyncs, log, loginId, type SyncCount } from './log'
import { GoogleAuthError, type GoogleDeps } from './providers/google/client'
import { refreshGoogleToken, revokeGoogleToken, signInGoogle, type GoogleClient } from './providers/google/oauth'
import { syncGoogleAccount } from './providers/google/sync'
import { checkSignInEmail, SignInError } from './sign-in'
import { NeedsSignInError } from './sync/scheduler'
import { Failure, type Grant } from './server/store'
import type { Renewal } from './server/google'

// An installed app cannot keep its client secret secret; Google knows this and relies on PKCE instead.
export const client: GoogleClient = {
  id: import.meta.env.MAIN_VITE_GOOGLE_CLIENT_ID,
  secret: import.meta.env.MAIN_VITE_GOOGLE_CLIENT_SECRET
}

// Access tokens live in memory only. The refresh token is stored encrypted in the DB.
const accessTokens = new Map<number, { token: string; expiresAt: number }>()

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const fetchFn = net.fetch as typeof fetch

export interface LoginSettings {
  name: string
  server?: string
  public?: string
  key?: string
}

// Local and SSH sign-in need no file. Only the user edits it.
export function loginSettings(): LoginSettings {
  try {
    const file = join(app.getPath('userData'), 'login.json')
    const config = {
      name: hostname().replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 48),
      ...(existsSync(file) && JSON.parse(readFileSync(file, 'utf8')))
    }
    if (typeof config.name === 'string' && /^[A-Za-z0-9 ._-]{1,48}$/.test(config.name)) return config
  } catch { /* Do not include file contents in errors. */ }
  throw new Failure(409, 'login_not_configured')
}

// Only the enrolled PC calls these paths. Never follow a redirect with credentials.
export async function serverLogin<T>(
  settings: LoginSettings,
  action: 'start' | 'poll' | 'ack' | 'cancel' | 'renew',
  body: object
): Promise<T> {
  const { server, key } = settings
  if (!server || !key || !/^[a-f0-9]{64}$/.test(key) || !server.startsWith('https://') || new URL(server).origin !== server)
    throw new Failure(409, 'login_not_configured')
  const res = await fetch(server + '/windows/' + action, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(25_000),
    headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  const data = await res.json().catch(() => {
    throw new Failure(res.status, 'login_server_unavailable')
  })
  if (!res.ok) {
    if (data.error === 'needs_sign_in') throw new NeedsSignInError('Google sign-in needed')
    throw new Failure(res.status, 'login_server_unavailable')
  }
  return data as T
}

interface LoginGrant extends Grant { server?: string }
const prefix = 'busy-peasy-login:'

async function sameGoogleId(previous: Uint8Array, sub: string): Promise<boolean> {
  const { result } = await safeStorage.decryptStringAsync(Buffer.from(previous))
  // Old installations stored only the refresh token. The first reconnect checks the email.
  return !result.startsWith(prefix) || JSON.parse(result.slice(prefix.length)).sub === sub
}

export async function saveLogin(
  db: Db,
  target: number | undefined,
  previous: Uint8Array | undefined,
  result: Renewal,
  settings: LoginSettings,
  check: () => void
): Promise<number> {
  const { grant, access } = result
  if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Failure(409, 'storage_unavailable')
  if (previous && !(await sameGoogleId(previous, grant.sub)))
    throw new Failure(409, 'wrong_account', undefined, { cause: 'another Google user ID' })
  const record: LoginGrant = { ...grant, server: grant.webClient ? settings.server : undefined }
  const secret = await safeStorage.encryptStringAsync(prefix + JSON.stringify(record))
  check()
  const existing = findAccount(db, 'google', grant.email)
  if (target === undefined && existing) throw new Failure(409, 'already_connected')
  if (target !== undefined) {
    const current = getAccount(db, target)
    if (existing?.id !== target || !previous || !current?.secret || !Buffer.from(previous).equals(current.secret))
      throw new Failure(409, 'wrong_account')
  }
  const id = upsertAccount(db, 'google', grant.email, secret, Date.now())
  accessTokens.set(id, { token: access.token, expiresAt: access.until })
  return id
}

export async function addGoogle(
  db: Db,
  signal: AbortSignal,
  email?: string,
  login = loginId()
): Promise<void> {
  if (!client.id) throw new SignInError('Google sign-in is not set up in this build.')
  if (!(await safeStorage.isAsyncEncryptionAvailable()))
    throw new SignInError('Secure storage is not available on this system.')
  const note = (text: string): void => log(`Login ${login}: ${text}`)
  await signInGoogle(
    client,
    {
      note,
      fetch: fetchFn,
      openBrowser: shell.openExternal,
      now: Date.now,
      async save(tokens, attempt) {
        checkSignInEmail(email, tokens.email)
        const existing = findAccount(db, 'google', tokens.email)
        const old = existing && getAccount(db, existing.id)?.secret
        if (old && !(await sameGoogleId(old, tokens.sub)))
          throw new SignInError('Sign in with the original Google account.', 'Different account', {
            cause: 'another Google user ID'
          })
        const record: Grant = { email: tokens.email, sub: tokens.sub, refresh: tokens.refreshToken }
        const secret = await safeStorage.encryptStringAsync(prefix + JSON.stringify(record))
        attempt.throwIfAborted()
        if (findAccount(db, 'google', tokens.email)?.id !== existing?.id)
          throw new SignInError('The account changed. Please start again.')
        const id = upsertAccount(db, 'google', tokens.email, secret, Date.now())
        accessTokens.set(id, { token: tokens.accessToken, expiresAt: tokens.expiresAt })
        note(`saved account #${id} ${tokens.email}`)
        firstSyncs.set(id, login)
      }
    },
    signal,
    email
  )
}

export function syncGoogle(db: Db, account: Account): Promise<SyncCount> {
  return withGoogle(db, account.id, (deps) => syncGoogleAccount({ ...deps, db, now: Date.now }, account.id))
}

// Runs fn with the account's access token. A rejected token is dropped once and fn runs again.
export async function withGoogle<T>(db: Db, accountId: number, fn: (deps: GoogleDeps) => Promise<T>): Promise<T> {
  const deps: GoogleDeps = { fetch: fetchFn, sleep, getAccessToken: () => accessToken(db, accountId) }
  try {
    return await fn(deps)
  } catch (error) {
    if (!(error instanceof GoogleAuthError)) throw error
    log(
      `Renewal ${getAccount(db, accountId)?.email}: Google refused the current token. Asking for a new one`
    )
    accessTokens.delete(accountId)
    return await fn(deps)
  }
}

export async function forgetGoogle(accountId: number, secret: Uint8Array | null): Promise<void> {
  accessTokens.delete(accountId)
  if (!secret) return
  // Best effort: the account is removed locally even if Google cannot be reached.
  try {
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(secret))
    const record = result.startsWith(prefix) ? JSON.parse(result.slice(prefix.length)) as LoginGrant : null
    // The Web grant is sealed on the server. Never send that envelope to Google.
    if (!record?.webClient) await revokeGoogleToken(record?.refresh ?? result, { fetch: fetchFn })
  } catch {
    // Ignore.
  }
}

async function accessToken(db: Db, accountId: number): Promise<string> {
  const cached = accessTokens.get(accountId)
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token
  const { secret, email } = getAccount(db, accountId) ?? {}
  if (!secret) throw new NeedsSignInError('Google sign-in needed')
  const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(secret))
  if (shouldReEncrypt) {
    const encrypted = await safeStorage.encryptStringAsync(result)
    db.prepare('UPDATE accounts SET secret = ? WHERE id = ? AND secret = ?').run(
      encrypted,
      accountId,
      secret
    )
  }
  const record = result.startsWith(prefix) ? JSON.parse(result.slice(prefix.length)) as LoginGrant : null
  if (record?.webClient) {
    const settings = loginSettings()
    if (record.server !== settings.server) throw new Error('Google sign-in server changed')
    const fresh = await serverLogin<Renewal>(settings, 'renew', record)
    if (fresh.grant.sub !== record.sub || fresh.grant.email !== record.email || fresh.grant.webClient !== record.webClient)
      throw new NeedsSignInError('Google sign-in needed')
    if (fresh.grant.refresh !== record.refresh) {
      const encrypted = await safeStorage.encryptStringAsync(prefix + JSON.stringify({ ...record, refresh: fresh.grant.refresh }))
      if (accessTokens.get(accountId) === cached)
        db.prepare('UPDATE accounts SET secret = ? WHERE id = ?').run(encrypted, accountId)
    }
    if (accessTokens.get(accountId) === cached)
      accessTokens.set(accountId, { token: fresh.access.token, expiresAt: fresh.access.until })
    return fresh.access.token
  }
  const fresh = await refreshGoogleToken(client, record?.refresh ?? result, {
    fetch: fetchFn,
    now: Date.now
  }).catch((error) => {
    log(`Renewal ${email}: failed: ${cause(error)}`)
    throw error
  })
  log(`Renewal ${email}: ok, token lasts ${Math.round((fresh.expiresAt - Date.now()) / 1000)} s`)
  // A new sign-in may have installed a different token during the refresh.
  if (accessTokens.get(accountId) === cached)
    accessTokens.set(accountId, { token: fresh.accessToken, expiresAt: fresh.expiresAt })
  return fresh.accessToken
}
