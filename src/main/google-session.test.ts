import { safeStorage } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { listAccounts, upsertAccount } from './db/accounts'
import { openDb } from './db/db'
import { addGoogle, forgetGoogle } from './google-session'
import { revokeGoogleToken, signInGoogle } from './providers/google/oauth'

vi.hoisted(() => vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_ID', 'fixture'))
vi.mock('./providers/google/oauth', () => ({ signInGoogle: vi.fn(), revokeGoogleToken: vi.fn() }))
vi.mock('electron', () => ({
  net: {},
  shell: {},
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: vi.fn(),
    decryptStringAsync: async () => ({ result: 'fixture' })
  }
}))

describe('Google sign-in', () => {
  const email = 'one@example.com'
  const result = { email, accessToken: 'example', refreshToken: 'fixture', expiresAt: 0 }

  it.each([email, undefined])('passes the account hint to Google when given %s', async (hint) => {
    const db = openDb(':memory:')
    const { signal } = new AbortController()
    vi.mocked(signInGoogle).mockResolvedValueOnce(result)
    vi.mocked(safeStorage.encryptStringAsync).mockResolvedValueOnce(Buffer.from('example'))
    await addGoogle(db, signal, hint)
    expect(vi.mocked(signInGoogle).mock.lastCall![3]).toBe(hint)
  })

  it('refuses another address on a card', async () => {
    const db = openDb(':memory:')
    upsertAccount(db, 'google', email, null, 0)
    vi.mocked(signInGoogle).mockResolvedValueOnce({ ...result, email: 'two@example.com' })
    await expect(addGoogle(db, new AbortController().signal, email)).rejects.toThrow(
      'different account'
    )
    expect(listAccounts(db).map((a) => a.email)).toEqual([email])
  })

  it('does not save a result replaced while secure storage was busy', async () => {
    const db = openDb(':memory:')
    const attempt = new AbortController()
    vi.mocked(signInGoogle).mockResolvedValueOnce(result)
    vi.mocked(safeStorage.encryptStringAsync).mockImplementationOnce(async () => {
      attempt.abort()
      return Buffer.from('example')
    })
    await expect(addGoogle(db, attempt.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(listAccounts(db)).toEqual([])
  })

  it('allows removal to finish offline', async () => {
    vi.mocked(revokeGoogleToken).mockRejectedValueOnce(new Error('offline'))
    await expect(forgetGoogle(1, Buffer.from('example'))).resolves.toBeUndefined()
    expect(revokeGoogleToken).toHaveBeenCalledOnce()
  })
})
