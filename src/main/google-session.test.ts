import { net, safeStorage, shell } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { listAccounts, upsertAccount } from './db/accounts'
import { openDb } from './db/db'
import { addGoogle, forgetGoogle, withGoogle } from './google-session'
import { firstSyncs } from './log'
import { watchLog } from './log-lines'
import { GoogleAuthError } from './providers/google/client'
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
    const logged = watchLog()
    const error = await addGoogle(db, new AbortController().signal, email, 'abc123').catch((e) => e)
    expect(signInFailure('Google', error, 'abc123')).toBe(message)
    expect(logged()).toEqual([
      'Login ID: link ready on port N, open until TIME',
      'Login ID: Google replied with a code',
      'Login ID: code exchange ok, Google account two@example.com, but this login is for one@example.com',
      'Login ID: failed: Different account'
    ])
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

  it('logs a good login, then each renewal with its lifetime or its reason', async () => {
    const lines = watchLog()
    const db = openDb(':memory:')
    browser()
    vi.mocked(safeStorage.encryptStringAsync).mockResolvedValueOnce(Buffer.from('example'))
    await addGoogle(db, new AbortController().signal, email)
    expect(firstSyncs.get(1), 'its first sync gets the same ID').toMatch(/^[0-9a-f]{6}$/)
    const renew = async (body: object, status = 200): Promise<unknown> => {
      vi.mocked(net.fetch).mockResolvedValueOnce(Response.json(body, { status }))
      return withGoogle(db, 1, (deps) => deps.getAccessToken()).catch(() => {})
    }
    await renew({ error: 'server_error', error_description: 'private-text' }, 503)
    await renew({ error: 'invalid_grant' }, 400)
    expect(await renew({ access_token: 'private-access', expires_in: 3599 })).toBe('private-access')
    const read = vi.fn().mockRejectedValueOnce(new GoogleAuthError()).mockResolvedValueOnce('read')
    expect(await withGoogle(db, 1, read)).toBe('read')
    expect(lines()).toEqual([
      'Login ID: link ready on port N, open until TIME',
      'Login ID: Google replied with a code',
      'Login ID: code exchange ok, Google account one@example.com, the email matches',
      'Login ID: saved account #1 one@example.com',
      'Renewal one@example.com: failed: Google token request failed: server_error: HTTP 503',
      'Renewal one@example.com: failed: Google sign-in needed: HTTP 400 invalid_grant',
      'Renewal one@example.com: ok, token lasts 3599 s',
      'Renewal one@example.com: Google refused the current token. Asking for a new one'
    ])
  })

  it('never logs a secret, also not from the error of a library', async () => {
    const lines = watchLog()
    const secrets = {
      code: '4/0AVMBsJgAbCdEfGh',
      access: 'ya29.a0AfB_byAbCdEfGh',
      refresh: '1//0gAbCdEfGhIjKl',
      id: `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ email, sub: 'one' })).toString('base64url')}.c2lnbmF0dXJl`
    }
    const seen: string[] = Object.values(secrets)
    const reply = {
      access_token: secrets.access,
      refresh_token: secrets.refresh,
      id_token: secrets.id,
      scope: GOOGLE_SCOPES.join(' ')
    }
    const body = JSON.stringify(reply)
    // How Google's answer goes wrong, and which library then throws.
    const failures = {
      none: async () => Response.json(reply),
      'refused with an echo': async () =>
        Response.json({ error: secrets.code, error_description: body }, { status: 400 }),
      'the reply is not JSON': async () => new Response(secrets.access + body),
      'fetch shows the address': async (_: unknown, init?: RequestInit) => {
        throw new TypeError(
          'Failed to parse URL from https://oauth2.googleapis.com/token?' + init!.body
        )
      },
      'the save shows the grant': async () => {
        vi.mocked(safeStorage.encryptStringAsync).mockRejectedValueOnce(
          new Error('Cannot encrypt ' + body)
        )
        return Response.json(reply)
      }
    }
    for (const [name, answer] of Object.entries(failures)) {
      const db = openDb(':memory:')
      vi.mocked(safeStorage.encryptStringAsync)
        .mockReset()
        .mockResolvedValueOnce(Buffer.from('example'))
      if (name === 'the save shows the grant') vi.mocked(safeStorage.encryptStringAsync).mockReset()
      vi.mocked(net.fetch).mockImplementationOnce((async (url: string, init: RequestInit) => {
        seen.push((init.body as URLSearchParams).get('code_verifier')!)
        return answer(url, init)
      }) as never)
      vi.mocked(shell.openExternal).mockImplementationOnce(async (url) => {
        const auth = new URL(url).searchParams
        const callback = auth.get('redirect_uri')!
        seen.push(callback, auth.get('state')!, auth.get('code_challenge')!)
        void fetch(
          callback + '?' + new URLSearchParams({ code: secrets.code, state: auth.get('state')! })
        )
      })
      const result = await addGoogle(db, new AbortController().signal, email, 'abc123').then(
        () => 'saved',
        (error) => signInFailure('Google', error, 'abc123')
      )
      expect(result, name).toBe(name === 'none' ? 'saved' : 'Sign-in failed. Try again.')
    }
    const text = lines().join('\n')
    expect(seen).toHaveLength(4 + 5 * 4)
    for (const secret of seen) {
      expect(text).not.toContain(secret)
      expect(text).not.toContain(encodeURIComponent(secret))
    }
    expect(lines().filter((line) => line.includes('failed'))).toEqual([
      'Login ID: failed: Google rejected token request (HTTP 400): unknown error',
      'Login ID: failed: HTTP 200 without JSON',
      expect.stringMatching(/^Login ID: failed: TypeError at \S+ \S+:\d+$/),
      expect.stringMatching(/^Login ID: failed: Error at \S+ \S+:\d+$/)
    ])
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
