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
const idToken = `x.${Buffer.from(JSON.stringify({ email: 'Me@Gmail.com' })).toString('base64url')}.sig`

// Plays the browser: opens the auth URL by calling our loopback redirect, like Google would.
function browser(respond: (auth: URL) => string): { openBrowser(url: string): void; auth: Promise<URL> } {
  let resolve: (u: URL) => void
  const auth = new Promise<URL>((r) => (resolve = r))
  return {
    auth,
    openBrowser(url) {
      const u = new URL(url)
      resolve(u)
      void (async () => {
        // A request with a wrong state must be ignored.
        const wrong = await fetch(`${u.searchParams.get('redirect_uri')}?code=evil&state=nope`)
        expect(wrong.status).toBe(404)
        await fetch(`${u.searchParams.get('redirect_uri')}?${respond(u)}`)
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
        { fetch: tokenEndpoint({}), openBrowser: b.openBrowser, now: Date.now },
        new AbortController().signal,
        hint
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
    const { searchParams } = await b.auth
    expect(searchParams.get('login_hint')).toBe(hint ?? null)
    expect(searchParams.get('prompt')).toBe(prompt)
  })

  it('uses PKCE and state, and returns the refresh token and email', async () => {
    const seen: URLSearchParams[] = []
    const b = browser((u) => `code=c1&state=${u.searchParams.get('state')}`)
    const fetchToken = tokenEndpoint(
      { access_token: 'at', refresh_token: 'rt', expires_in: 3600, id_token: idToken, scope: GOOGLE_SCOPES.join(' ') },
      seen
    )
    const tokens = await signInGoogle(client, { fetch: fetchToken, openBrowser: b.openBrowser, now: () => 0 }, new AbortController().signal)
    expect(tokens).toEqual({ refreshToken: 'rt', accessToken: 'at', expiresAt: 3600_000, email: 'me@gmail.com' })
    const auth = await b.auth
    expect(auth.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256')
    // The verifier sent to the token endpoint must hash to the challenge sent to the browser.
    const verifier = seen[0].get('code_verifier')!
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(auth.searchParams.get('code_challenge'))
    expect(seen[0].get('code')).toBe('c1')
  })

  it('asks for the labels scope, and signs in also when the user unticked it', async () => {
    const b = browser((u) => `code=c1&state=${u.searchParams.get('state')}`)
    const fetchToken = tokenEndpoint({ access_token: 'at', refresh_token: 'rt', id_token: idToken, scope: GOOGLE_SCOPES.join(' ') })
    await expect(
      signInGoogle(client, { fetch: fetchToken, openBrowser: b.openBrowser, now: () => 0 }, new AbortController().signal)
    ).resolves.toMatchObject({ refreshToken: 'rt' })
    const scopes = (await b.auth).searchParams.get('scope')!.split(' ')
    expect(scopes).toContain(LABELS_SCOPE)
  })

  it('refuses when the user unticked the calendar scope', async () => {
    const b = browser((u) => `code=c1&state=${u.searchParams.get('state')}`)
    const fetchToken = tokenEndpoint({ access_token: 'at', refresh_token: 'rt', id_token: idToken, scope: GOOGLE_SCOPES[1] })
    await expect(
      signInGoogle(client, { fetch: fetchToken, openBrowser: b.openBrowser, now: () => 0 }, new AbortController().signal)
    ).rejects.toThrow('Please allow access to your calendars')
  })

  it('does not tell the browser that a denied request succeeded', async () => {
    let response!: Promise<string>
    const openBrowser = (url: string): void => {
      const params = new URL(url).searchParams
      response = fetch(
        params.get('redirect_uri') + '?error=access_denied&state=' + params.get('state')
      ).then((res) => res.text())
    }
    await expect(
      signInGoogle(
        client,
        { openBrowser, fetch: tokenEndpoint({}), now: Date.now },
        new AbortController().signal
      )
    ).rejects.toMatchObject({ name: 'AbortError' })
    const page = await response
    expect(page).not.toContain('Signed in')
    expect(page).toContain('return to Busy Peasy')
  })

  it('reports a policy failure without exposing the redirect data', async () => {
    const b = browser((u) => `error=admin_policy_enforced&state=${u.searchParams.get('state')}`)
    await expect(
      signInGoogle(
        client,
        { fetch: tokenEndpoint({}), openBrowser: b.openBrowser, now: Date.now },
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
        { openBrowser, fetch: tokenEndpoint({}), now: Date.now },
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
      signInGoogle(client, { fetch: tokenEndpoint({}), openBrowser: b.openBrowser, now: () => 0 }, new AbortController().signal)
    ).rejects.toThrow('cancelled')
  })
})

describe('refreshGoogleToken', () => {
  it('asks for a new sign-in when the refresh token is no longer valid', async () => {
    const fetchToken = (async () => new Response('{"error":"invalid_grant"}', { status: 400 })) as unknown as typeof fetch
    await expect(refreshGoogleToken(client, 'rt', { fetch: fetchToken, now: () => 0 })).rejects.toBeInstanceOf(NeedsSignInError)
  })
})
