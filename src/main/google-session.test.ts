import { net, safeStorage, shell } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { listAccounts, upsertAccount } from './db/accounts'
import { openDb } from './db/db'
import { addGoogle, forgetGoogle } from './google-session'
import { GOOGLE_SCOPES } from './providers/google/oauth'
import { signInFailure } from './sign-in'

vi.hoisted(() => vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_ID', 'fixture'))
vi.mock('electron', () => ({
  net: { fetch: vi.fn() },
  shell: { openExternal: vi.fn() },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: vi.fn(),
    decryptStringAsync: async () => ({ result: 'fixture' })
  }
}))

describe('Google sign-in', () => {
  const email = 'one@example.com'
  function browser(
    address = email,
    tokenError = false
  ): {
    page: Promise<Response>
    callback(): string
  } {
    const page = Promise.withResolvers<Response>()
    let callback = ''
    vi.mocked(shell.openExternal).mockImplementationOnce(async (url) => {
      const auth = new URL(url).searchParams
      callback = auth.get('redirect_uri') + '?code=private-code&state=' + auth.get('state')
      page.resolve(fetch(callback))
    })
    vi.mocked(net.fetch).mockResolvedValueOnce(
      tokenError
        ? Response.json({ error: 'private-error' }, { status: 400 })
        : Response.json({
            access_token: 'private-access',
            refresh_token: 'private-refresh',
            id_token: `x.${Buffer.from(JSON.stringify({ email: address, sub: 'one' })).toString('base64url')}.sig`,
            scope: GOOGLE_SCOPES.join(' ')
          })
    )
    return { page: page.promise, callback: () => callback }
  }

  it.each([email, undefined])('passes the account hint to Google when given %s', async (hint) => {
    const db = openDb(':memory:')
    const { page } = browser()
    vi.mocked(safeStorage.encryptStringAsync).mockResolvedValueOnce(Buffer.from('example'))
    await addGoogle(db, new AbortController().signal, hint)
    expect(
      new URL(vi.mocked(shell.openExternal).mock.lastCall![0]).searchParams.get('login_hint')
    ).toBe(hint ?? null)
    expect(await (await page).text()).toContain(email + ' is connected.')
  })

  it('only reports success after saving and escapes the address', async () => {
    const db = openDb(':memory:')
    const { page, callback } = browser('a<&>@example.com')
    const saving = Promise.withResolvers<Buffer>()
    const started = Promise.withResolvers<void>()
    vi.mocked(safeStorage.encryptStringAsync).mockImplementationOnce(() => {
      started.resolve()
      return saving.promise
    })
    const pending = addGoogle(db, new AbortController().signal)
    let answered = false
    void page.then(() => {
      answered = true
    })
    await started.promise
    // A second callback makes a round trip while the first one waits for the save.
    expect((await fetch(callback())).status).toBe(404)
    expect(answered).toBe(false)
    expect(listAccounts(db)).toEqual([])
    saving.resolve(Buffer.from('example'))
    await pending
    expect(listAccounts(db)[0].email).toBe('a<&>@example.com')
    const response = await page
    expect(response.headers.get('content-security-policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'"
    )
    const html = await response.text()
    expect(html).toContain('a&lt;&amp;&gt;@example.com is connected.')
    expect(html).toContain('You can close this tab.')
    expect(html).not.toMatch(/private-|<script|<img|a<&/)
    await expect(fetch(callback())).rejects.toThrow()
  })

  it('refuses another address on a card', async () => {
    const db = openDb(':memory:')
    upsertAccount(db, 'google', email, null, 0)
    const { page } = browser('two@example.com')
    const message = 'That’s a different account. Sign in with one@example.com.'
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const error = await addGoogle(db, new AbortController().signal, email).catch((e) => e)
      expect(signInFailure('Google', error)).toBe(message)
      expect(log.mock.calls).toEqual([['Google', 'sign-in failed:', 'Different account']])
    } finally {
      log.mockRestore()
    }
    expect(listAccounts(db).map((a) => a.email)).toEqual([email])
    const html = await (await page).text()
    expect(html).toContain(message)
    expect(html).toContain('Go back to Busy Peasy to try again.')
    expect(html).not.toMatch(/is connected|two@example/)
  })

  it.each(['token', 'save', 'network'])('shows a safe %s error', async (step) => {
    const db = openDb(':memory:')
    const { page } = browser(email, step === 'token')
    if (step !== 'token')
      vi.mocked(safeStorage.encryptStringAsync).mockRejectedValueOnce(
        new Error(step === 'network' ? 'net::ERR_CONNECTION_RESET private-url' : 'private-data')
      )
    await expect(addGoogle(db, new AbortController().signal)).rejects.toThrow()
    const html = await (await page).text()
    expect(html).toContain(
      step === 'network'
        ? 'Can’t reach Google. Check your connection and try again.'
        : 'Sign-in failed. Try again.'
    )
    expect(html).toContain('Go back to Busy Peasy to try again.')
    expect(html).not.toMatch(/is connected|private-/)
    expect(listAccounts(db)).toEqual([])
  })

  it.each(['app cancel', 'timeout'])('ends the page and stops a late save on %s', async (cause) => {
    const db = openDb(':memory:')
    const attempt = new AbortController()
    const { page, callback } = browser()
    const saving = Promise.withResolvers<Buffer>()
    const started = Promise.withResolvers<void>()
    vi.mocked(safeStorage.encryptStringAsync).mockImplementationOnce(() => {
      started.resolve()
      return saving.promise
    })
    const timers = vi.spyOn(globalThis, 'setTimeout')
    try {
      const pending = addGoogle(db, attempt.signal)
      await started.promise
      if (cause === 'app cancel') attempt.abort()
      else timers.mock.calls.find(([, ms]) => ms === 300_000)![0]()
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      expect(await (await page).text()).toContain('Sign-in was cancelled.')
      await expect(fetch(callback())).rejects.toThrow()
    } finally {
      timers.mockRestore()
      saving.resolve(Buffer.from('example'))
    }
    await saving.promise
    expect(listAccounts(db)).toEqual([])
  })

  it('allows removal to finish offline', async () => {
    vi.mocked(net.fetch).mockRejectedValueOnce(new Error('offline'))
    await expect(forgetGoogle(1, Buffer.from('example'))).resolves.toBeUndefined()
    expect(net.fetch).toHaveBeenLastCalledWith(
      'https://oauth2.googleapis.com/revoke',
      expect.anything()
    )
  })
})
