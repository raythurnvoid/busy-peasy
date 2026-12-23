import { net, safeStorage, shell } from 'electron'
import type { Account } from '../shared/api'
import { getAccount, upsertAccount } from './db/accounts'
import type { Db } from './db/db'
import { GoogleAuthError, type GoogleDeps } from './providers/google/client'
import { refreshGoogleToken, revokeGoogleToken, signInGoogle, type GoogleClient } from './providers/google/oauth'
import { syncGoogleAccount } from './providers/google/sync'
import { checkSignInEmail, SignInError } from './sign-in'
import { NeedsSignInError } from './sync/scheduler'

// An installed app cannot keep its client secret secret; Google knows this and relies on PKCE instead.
const client: GoogleClient = {
  id: import.meta.env.MAIN_VITE_GOOGLE_CLIENT_ID,
  secret: import.meta.env.MAIN_VITE_GOOGLE_CLIENT_SECRET
}

// Access tokens live in memory only. The refresh token is stored encrypted in the DB.
const accessTokens = new Map<number, { token: string; expiresAt: number }>()

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const fetchFn = net.fetch as typeof fetch

export async function addGoogle(db: Db, signal: AbortSignal, email?: string): Promise<void> {
  if (!client.id) throw new SignInError('Google sign-in is not set up in this build.')
  if (!(await safeStorage.isAsyncEncryptionAvailable()))
    throw new SignInError('Secure storage is not available on this system.')
  await signInGoogle(
    client,
    {
      fetch: fetchFn,
      openBrowser: shell.openExternal,
      now: Date.now,
      async save(tokens, attempt) {
        checkSignInEmail(email, tokens.email)
        const secret = await safeStorage.encryptStringAsync(tokens.refreshToken)
        attempt.throwIfAborted()
        const id = upsertAccount(db, 'google', tokens.email, secret, Date.now())
        accessTokens.set(id, { token: tokens.accessToken, expiresAt: tokens.expiresAt })
      }
    },
    signal,
    email
  )
}

export function syncGoogle(db: Db, account: Account): Promise<void> {
  return withGoogle(db, account.id, (deps) => syncGoogleAccount({ ...deps, db, now: Date.now }, account.id))
}

// Runs fn with the account's access token. A rejected token is dropped once and fn runs again.
export async function withGoogle<T>(db: Db, accountId: number, fn: (deps: GoogleDeps) => Promise<T>): Promise<T> {
  const deps: GoogleDeps = { fetch: fetchFn, sleep, getAccessToken: () => accessToken(db, accountId) }
  try {
    return await fn(deps)
  } catch (error) {
    if (!(error instanceof GoogleAuthError)) throw error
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
    await revokeGoogleToken(result, { fetch: fetchFn })
  } catch {
    // Ignore.
  }
}

async function accessToken(db: Db, accountId: number): Promise<string> {
  const cached = accessTokens.get(accountId)
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token
  const secret = getAccount(db, accountId)?.secret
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
  const fresh = await refreshGoogleToken(client, result, { fetch: fetchFn, now: Date.now })
  // A new sign-in may have installed a different token during the refresh.
  if (accessTokens.get(accountId) === cached)
    accessTokens.set(accountId, { token: fresh.accessToken, expiresAt: fresh.expiresAt })
  return fresh.accessToken
}
