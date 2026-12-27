import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { NeedsSignInError } from '../../sync/scheduler'
import {
  GOOGLE_SCOPES,
  LABELS_SCOPE,
  refreshGoogleToken,
  revokeGoogleToken,
  signInGoogle
} from './oauth'

const client = { id: 'cid', secret: 'secret' }
const idToken = `x.${Buffer.from(JSON.stringify({ email: 'Me@Gmail.com', sub: 'one' })).toString('base64url')}.sig`

// Plays the browser: opens the auth URL by calling our loopback redirect, like Google would.
function browser(respond: (auth: URL) => string): {
  openBrowser(url: string): void
  auth: Promise<URL>
  page: Promise<string>
  save(): Promise<void>
  note(text: string): void
} {
  const page = Promise.withResolvers<string>()
  let resolve: (u: URL) => void
  const auth = new Promise<URL>((r) => (resolve = r))
  return {
    auth,
    page: page.promise,
    save: vi.fn(async () => {}),
    note: vi.fn(),
    openBrowser(url: string) {
      const u = new URL(url)
      resolve(u)
      void (async () => {
        // A request with a wrong state must be ignored.
        const wrong = await fetch(`${u.searchParams.get('redirect_uri')}?code=evil&state=nope`)
        expect(wrong.status).toBe(404)
        const result = await fetch(`${u.searchParams.get('redirect_uri')}?${respond(u)}`)
        page.resolve(await result.text())
      })()
    }
  }
}

function tokenEndpoint(body: object, seen: URLSearchParams[] = []): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    seen.push(new URLSearchParams(init.body as URLSearchParams))
    return new Response(JSON.stringify(body))
  }) as typeof fetch
}

describe('signInGoogle', () => {
  it.each([
    ['me@gmail.com', 'consent'],
    [undefined, 'consent select_account']
  ])('sets the Google prompt and login hint for %s', async (hint, prompt) => {
    const b = browser((u) => `error=access_denied&state=${u.searchParams.get('state')}`)
    await expect(
      signInGoogle(
        client,
        { fetch: tokenEndpoint({}), ...b, now: Date.now },
        new AbortController().signal,
        hint
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
    const { searchParams } = await b.auth
    expect(searchParams.get('login_hint')).toBe(hint ?? null)
    expect(searchParams.get('prompt')).toBe(prompt)
  })

  it('uses PKCE and state, and saves the refresh token and email', async () => {
    const seen: URLSearchParams[] = []
    const b = browser((u) => `code=c1&state=${u.searchParams.get('state')}`)
    const fetchToken = tokenEndpoint(
      { access_token: 'at', refresh_token: 'rt', expires_in: 3600, id_token: idToken, scope: GOOGLE_SCOPES.join(' ') },
      seen
    )
    await signInGoogle(
      client,
      { fetch: fetchToken, ...b, now: () => 0 },
      new AbortController().signal
    )
    expect(b.save).toHaveBeenCalledWith(
      { refreshToken: 'rt', accessToken: 'at', expiresAt: 3600_000, email: 'me@gmail.com', sub: 'one' },
      expect.any(AbortSignal)
    )
    const auth = await b.auth
    expect(auth.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256')
    // The verifier sent to the token endpoint must hash to the challenge sent to the browser.
    const verifier = seen[0].get('code_verifier')!
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(auth.searchParams.get('code_challenge'))
    expect(seen[0].get('code')).toBe('c1')
    expect(vi.mocked(b.note).mock.calls.map(([line]) => line.replace(/\d+, open.*/, 'N'))).toEqual([
      'link ready on port N',
      'address refused: old_address. The login stays open',
      'Google replied with a code',
      'code exchange ok, Google account me@gmail.com'
    ])
  })

  it('asks for the labels scope, and signs in also when the user unticked it', async () => {
    const b = browser((u) => `code=c1&state=${u.searchParams.get('state')}`)
    const fetchToken = tokenEndpoint({ access_token: 'at', refresh_token: 'rt', id_token: idToken, scope: GOOGLE_SCOPES.join(' ') })
    await expect(
      signInGoogle(client, { fetch: fetchToken, ...b, now: () => 0 }, new AbortController().signal)
    ).resolves.toBeUndefined()
    const scopes = (await b.auth).searchParams.get('scope')!.split(' ')
    expect(scopes).toContain(LABELS_SCOPE)
  })

  it('refuses when the user unticked the calendar scope', async () => {
    const b = browser((u) => `code=c1&state=${u.searchParams.get('state')}`)
    const fetchToken = tokenEndpoint({ access_token: 'at', refresh_token: 'rt', id_token: idToken, scope: GOOGLE_SCOPES[1] })
    await expect(
      signInGoogle(client, { fetch: fetchToken, ...b, now: () => 0 }, new AbortController().signal)
    ).rejects.toThrow('Please allow access to your calendars')
    expect(await b.page).toContain('Please allow access to your calendars.')
    expect(b.save).not.toHaveBeenCalled()
  })

  it('reports a policy failure without exposing the redirect data', async () => {
    const b = browser((u) => `error=admin_policy_enforced&state=${u.searchParams.get('state')}`)
    await expect(
      signInGoogle(
        client,
        { fetch: tokenEndpoint({}), ...b, now: Date.now },
        new AbortController().signal
      )
    ).rejects.toMatchObject({
      message: 'Sign-in failed. Try again.',
      reason: 'Google administrator policy'
    })
  })

  it('reports a browser launch failure and closes the listener', async () => {
    let callback = ''
    const openBrowser = async (url: string): Promise<void> => {
      callback = new URL(url).searchParams.get('redirect_uri')!
      throw new Error('offline')
    }
    await expect(
      signInGoogle(
        client,
        { openBrowser, save: vi.fn(), note: vi.fn(), fetch: tokenEndpoint({}), now: Date.now },
        new AbortController().signal
      )
    ).rejects.toThrow('open your browser')
    await expect(fetch(callback)).rejects.toThrow()
  })

  it('bounds remote cleanup to five seconds even when offline', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    try {
      const fetch = vi.fn(async () => new Response())
      await revokeGoogleToken('fixture', { fetch })
      expect(timeout).toHaveBeenCalledWith(5000)
      expect(fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ signal: timeout.mock.results[0].value })
      )
    } finally {
      timeout.mockRestore()
    }
  })

  it('stops when the user denies access', async () => {
    const b = browser((u) => `error=access_denied&state=${u.searchParams.get('state')}`)
    await expect(
      signInGoogle(
        client,
        { fetch: tokenEndpoint({}), ...b, now: () => 0 },
        new AbortController().signal
      )
    ).rejects.toThrow('Access was not allowed at Google')
    expect(await b.page).toContain('Sign-in was cancelled.')
    expect(await b.page).toContain('You can close this tab.')
  })
})

describe('refreshGoogleToken', () => {
  it('asks for a new sign-in when the refresh token is no longer valid', async () => {
    const fetchToken = (async () => new Response('{"error":"invalid_grant"}', { status: 400 })) as unknown as typeof fetch
    await expect(refreshGoogleToken(client, 'rt', { fetch: fetchToken, now: () => 0 })).rejects.toBeInstanceOf(NeedsSignInError)
  })

  it('keeps the reason when the reply of Google breaks off', async () => {
    const late = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    const reply = { status: 200, json: () => Promise.reject(late) }
    const fetchToken = (async () => reply) as unknown as typeof fetch
    await expect(
      refreshGoogleToken(client, 'rt', { fetch: fetchToken, now: () => 0 })
    ).rejects.toBe(late)
  })
})
