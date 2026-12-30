import { createHash, randomBytes } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { emailMatch } from '../../log'
import { logo } from '../../logo'
import { safeSignInError, SignInError } from '../../sign-in'
import { NeedsSignInError } from '../../sync/scheduler'

// Google sign-in for installed apps: system browser + loopback redirect + PKCE.
// https://developers.google.com/identity/protocols/oauth2/native-app

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly'
]
// Reads event labels (Google's colors). Asked, not required: without it the app shows the classic colors only.
export const LABELS_SCOPE = 'https://www.googleapis.com/auth/calendar.calendars.readonly'
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const SIGN_IN_TIMEOUT = 5 * 60_000

function resultPage(message: string, retry: boolean): string {
  const text = message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Busy Peasy</title>
<style>
body { margin:0; min-height:100vh; display:grid; place-items:center; background:#f6efe3; color:#2a1e16; font:18px/1.5 Georgia,serif }
main { max-width:32rem; margin:2rem; text-align:center; overflow-wrap:anywhere }
.logo { width:17rem; max-width:100% }
h1 { font-size:26px; line-height:1.3; margin:1rem 0 .5rem }
@media (prefers-color-scheme:dark) {
  body { background:#1c150f; color:#f1e6d3 }
  .logo { --logo-mark:#f1e6d3; --logo-accent:#f08b2e; --logo-tie:#1c150f }
}
</style>
<main>${logo}<h1>${text}</h1>
${retry ? 'Go back to Busy Peasy to try again.' : 'You can close this tab.'}</main></html>`
}

export interface GoogleClient {
  id: string
  secret: string
}

export interface GoogleTokens {
  sub: string
  refreshToken: string
  accessToken: string
  expiresAt: number
  email: string
}

interface TokenResponse {
  access_token?: string
  expires_in?: number
  refresh_token?: string
  id_token?: string
  scope?: string
  error?: string
}

async function exchangeCode(
  client: GoogleClient,
  deps: { fetch: typeof fetch; now(): number },
  code: string,
  redirectUri: string,
  verifier: string,
  signal: AbortSignal
): Promise<GoogleTokens> {
  const tokens = await tokenRequest(
    deps,
    {
      code,
      client_id: client.id,
      client_secret: client.secret,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      redirect_uri: redirectUri
    },
    signal
  )
  // The consent screen lets the user untick scopes.
  const granted = (tokens.scope ?? '').split(' ')
  if (!GOOGLE_SCOPES.every((s) => granted.includes(s)))
    throw new SignInError('Please allow access to your calendars.')
  const identity = idTokenIdentity(tokens.id_token)
  if (!tokens.refresh_token || !tokens.access_token || !identity) {
    throw new SignInError(undefined, 'Incomplete Google response')
  }
  return {
    refreshToken: tokens.refresh_token,
    accessToken: tokens.access_token,
    expiresAt: deps.now() + (tokens.expires_in ?? 0) * 1000,
    ...identity
  }
}

export async function refreshGoogleToken(
  client: GoogleClient,
  refreshToken: string,
  deps: { fetch: typeof fetch; now(): number }
): Promise<{ accessToken: string; expiresAt: number }> {
  const tokens = await tokenRequest(deps, {
    client_id: client.id,
    client_secret: client.secret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token'
  })
  return { accessToken: tokens.access_token!, expiresAt: deps.now() + (tokens.expires_in ?? 0) * 1000 }
}

export async function revokeGoogleToken(
  token: string,
  deps: { fetch: typeof fetch }
): Promise<void> {
  await deps.fetch(REVOKE_URL, {
    method: 'POST',
    body: new URLSearchParams({ token }),
    signal: AbortSignal.timeout(5000)
  })
}

async function tokenRequest(
  deps: { fetch: typeof fetch },
  body: Record<string, string>,
  signal?: AbortSignal
): Promise<TokenResponse> {
  const res = await deps.fetch(TOKEN_URL, {
    method: 'POST',
    body: new URLSearchParams(body),
    signal
  })
  const json = (await res.json().catch((error) => {
    throw error instanceof SyntaxError ? new Error(`HTTP ${res.status} without JSON`) : error
  })) as TokenResponse
  // invalid_grant: the refresh token was revoked or expired (7 days while the Google app is in testing).
  if (signal && (!res.ok || !json.access_token)) {
    throw new SignInError(undefined, `Google rejected token request (HTTP ${res.status})`, {
      cause: json.error
    })
  }
  if (json.error === 'invalid_grant')
    throw new NeedsSignInError('Google sign-in needed', {
      cause: `HTTP ${res.status} invalid_grant`
    })
  if (!res.ok || !json.access_token)
    throw new Error('Google token request failed: ' + (json.error ?? res.status), {
      cause: 'HTTP ' + res.status
    })
  return json
}

// The id token comes straight from Google's token endpoint over TLS, so it is read without a signature check.
function idTokenIdentity(idToken: string | undefined): { email: string; sub: string } | null {
  try {
    const { email, sub } = JSON.parse(Buffer.from(idToken!.split('.')[1], 'base64url').toString('utf8'))
    if (typeof sub !== 'string' || !sub || typeof email !== 'string' || !email) return null
    return { email: email.toLowerCase(), sub }
  } catch {
    return null
  }
}

export async function signInGoogle(
  client: GoogleClient,
  deps: {
    fetch: typeof fetch
    openBrowser(url: string): Promise<void> | void
    now(): number
    save(tokens: GoogleTokens, signal: AbortSignal): Promise<void>
    // Writes a line to the log.
    note(text: string): void
  },
  cancel: AbortSignal,
  loginHint?: string
): Promise<void> {
  cancel.throwIfAborted()
  const verifier = randomBytes(32).toString('base64url')
  const state = randomBytes(32).toString('base64url')
  const timeout = new AbortController()
  const signal = AbortSignal.any([cancel, timeout.signal])
  return new Promise((resolve, reject) => {
    let redirectUri = ''
    let response: ServerResponse | undefined
    let done = false
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (
        done ||
        response ||
        req.method !== 'GET' ||
        url.pathname !== '/callback' ||
        url.searchParams.get('state') !== state
      ) {
        if (!done && !response && url.pathname === '/callback')
          deps.note('address refused: old_address. The login stays open')
        res.writeHead(404).end()
        return
      }
      // Only the first matching callback can save. Keep its page waiting through the save.
      response = res
      const code = url.searchParams.get('code')
      deps.note('Google replied with ' + (code ? 'a code' : 'an error'))
      if (!code) {
        const error = url.searchParams.get('error')
        if (error === 'access_denied') return stop('Access was not allowed at Google')
        const reason =
          error === 'admin_policy_enforced'
            ? 'Google administrator policy'
            : 'Google rejected the sign-in request'
        return finish(new SignInError(undefined, reason, { cause: error }))
      }
      try {
        const tokens = await exchangeCode(client, deps, code, redirectUri, verifier, signal)
        deps.note(
          `code exchange ok, Google account ${tokens.email}${emailMatch(tokens.email, loginHint)}`
        )
        signal.throwIfAborted()
        await deps.save(tokens, signal)
        finish(null, tokens.email)
      } catch (error) {
        finish(error)
      }
    })
    const stop = (why: string): void => finish(new DOMException(why, 'AbortError'))
    const onAbort = (): void =>
      stop(
        timeout.signal.aborted
          ? 'No reply from Google in five minutes'
          : 'Google sign-in was cancelled'
      )
    const timer = setTimeout(() => timeout.abort(), SIGN_IN_TIMEOUT)
    signal.addEventListener('abort', onAbort)

    function finish(error: unknown, email?: string): void {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      server.close()
      if (response) {
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
          'Cache-Control': 'no-store',
          Connection: 'close'
        })
        if (email) response.end(resultPage(`${email} is connected.`, false))
        else if (error instanceof Error && error.name === 'AbortError')
          response.end(resultPage('Sign-in was cancelled.', false))
        else response.end(resultPage(safeSignInError('Google', error).message, true))
      }
      if (email) resolve()
      else reject(error)
    }

    server.on('error', (error) => finish(error))
    server.listen(0, '127.0.0.1', async () => {
      if (signal.aborted) return server.close()
      const address = server.address()
      if (address === null || typeof address === 'string') return finish(new Error('Could not start sign-in'))
      redirectUri = `http://127.0.0.1:${address.port}/callback`
      deps.note(
        `link ready on port ${address.port}, open until ${new Date(Date.now() + SIGN_IN_TIMEOUT).toISOString()}`
      )
      const auth = new URL(AUTH_URL)
      auth.search = new URLSearchParams({
        client_id: client.id,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: [...GOOGLE_SCOPES, LABELS_SCOPE, 'openid', 'email'].join(' '),
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        state,
        access_type: 'offline',
        // Always ask, so Google always returns a refresh token.
        prompt: loginHint ? 'consent' : 'consent select_account'
      }).toString()
      if (loginHint) auth.searchParams.set('login_hint', loginHint)
      try {
        await deps.openBrowser(auth.toString())
      } catch {
        if (!response) finish(new SignInError('Couldn’t open your browser. Try again.'))
      }
    })
  })
}
