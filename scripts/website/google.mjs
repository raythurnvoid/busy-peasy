/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { base64url, CompactEncrypt, compactDecrypt, createRemoteJWKSet, jwtVerify } from 'jose'
import { page } from './page.mjs'

const site = 'https://busy-peasy.bonobo-senate.com'
const redirect = site + '/google/callback'
const google = 'https://accounts.google.com'
const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))
const encoder = new TextEncoder()
const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
const digest = async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
const hash = async (value) => Array.from(await digest(value), b => b.toString(16).padStart(2, '0')).join('')
const hex = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const headers = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff'
}

class LoginError extends Error {}
function check(ok, error = 'invalid_request') {
  if (!ok) throw new LoginError(error)
}

async function body(message) {
  const reader = message.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return JSON.parse(text + decoder.decode())
    text += decoder.decode(value, { stream: true })
    if (text.length > 32768) {
      await reader.cancel()
      throw new LoginError('invalid_request')
    }
  }
}

function scopes({ windows }, owner) {
  const list = ['openid', 'email']
  if (owner) return list
  const prefix = 'https://www.googleapis.com/auth/calendar.'
  list.push(prefix + 'calendarlist.readonly', prefix + (windows ? 'events' : 'events.readonly'))
  if (windows) list.push(prefix + 'calendars.readonly')
  return list
}

async function tokens(env, grant, params, owner = false) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15000),
    body: new URLSearchParams({
      client_id: env.GOOGLE_WEB_ID, client_secret: env.GOOGLE_WEB_SECRET, ...params
    })
  })
  const value = await body(response)
  if (response.status === 400 && value.error === 'invalid_grant') throw new LoginError('invalid_grant')
  check(response.ok && value.access_token && value.expires_in > 0, 'provider_error')
  if (params.code || value.scope !== undefined) {
    const actual = new Set((value.scope || '').split(' ').map(s =>
      s === 'https://www.googleapis.com/auth/userinfo.email' ? 'email' : s))
    const expected = scopes(grant, owner)
    if (!owner && grant.windows) actual.add('https://www.googleapis.com/auth/calendar.calendars.readonly')
    check(expected.length === actual.size && expected.every(s => actual.has(s)), 'wrong_permissions')
  }
  return value
}

async function identity(env, token, nonce) {
  const { payload: p } = await jwtVerify(token, keys, {
    issuer: [google, 'accounts.google.com'], audience: env.GOOGLE_WEB_ID, algorithms: ['RS256'],
    requiredClaims: ['sub', 'iat', 'exp'], maxTokenAge: '10m', clockTolerance: 30
  })
  check(p.aud === env.GOOGLE_WEB_ID && (!p.azp || p.azp === p.aud) &&
    (!nonce || p.nonce === nonce) && typeof p.sub === 'string' && p.sub &&
    p.email_verified === true && typeof p.email === 'string' && p.email, 'identity_failed')
  return { sub: p.sub, email: p.email.toLowerCase(), hosted: !!p.hd }
}

// Only these fixed fields are accepted from the browser. No host name or return URL.
function destination(b) {
  const { challenge, originHash, owner, first, windows, accountId, via } = b
  check(hex(challenge) && hex(originHash) && hex(owner) && typeof first === 'boolean' &&
    typeof windows === 'boolean' && (via === 'private' || via === 'public') &&
    (accountId === null || (Number.isSafeInteger(accountId) && accountId > 0)) &&
    (!first || (!windows && !accountId && via === 'private')))
  return { challenge, originHash, owner, first, windows, accountId, via }
}

async function handle(path, data, env) {
  const key = base64url.decode(env.GRANT_KEY)
  check(key.length === 32, 'service_unavailable')
  const seal = (type, value) =>
    new CompactEncrypt(encoder.encode(JSON.stringify({ type, client: env.GOOGLE_WEB_ID, value })))
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' }).encrypt(key)
  async function open(type, ticket) {
    const { plaintext } = await compactDecrypt(ticket, key, {
      keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM']
    })
    const record = JSON.parse(new TextDecoder().decode(plaintext))
    check(record.type === type && record.client === env.GOOGLE_WEB_ID)
    if (type !== 'grant') check(record.value.expires > Date.now(), 'expired')
    return record.value
  }
  async function begin(request, expires, ownerId) {
    const state = random(), nonce = random(), verifier = random()
    const owner = !ownerId
    const params = new URLSearchParams({
      client_id: env.GOOGLE_WEB_ID, redirect_uri: redirect, response_type: 'code',
      scope: scopes(request, owner).join(' '), access_type: owner ? 'online' : 'offline',
      prompt: owner ? 'select_account' : 'select_account consent', state, nonce,
      code_challenge_method: 'S256', code_challenge: base64url.encode(await digest(verifier))
    })
    const ticket = await seal('attempt', { request, expires, state, nonce, verifier, ownerId })
    return { url: google + '/o/oauth2/v2/auth?' + params, ticket }
  }
  const redeem = (a, code) => tokens(env, a.request, {
    grant_type: 'authorization_code', code, code_verifier: a.verifier, redirect_uri: redirect
  }, !a.ownerId)

  if (path === 'begin') return begin(destination(data), Date.now() + 600000)
  if (path === 'finish') {
    const a = await open('attempt', data.ticket)
    check(data.state === a.state && typeof data.code === 'string' && data.code)
    if (!a.ownerId) {
      const result = await redeem(a, data.code)
      const who = await identity(env, result.id_token, a.nonce)
      const { challenge, owner, first } = a.request
      if (first) check(who.hosted || who.email.endsWith('@gmail.com'), 'wrong_owner')
      check(await hash(challenge + ':' + (first ? who.email : who.sub)) === owner, 'wrong_owner')
      return begin(a.request, a.expires, who.sub)
    }
    // Leave the single-use calendar code unspent until the requesting installation proves possession.
    return { receipt: await seal('receipt', { ...a, code: data.code }) }
  }
  check(hex(data.proof))
  const challenge = await hash(data.proof)
  if (path === 'exchange') {
    const a = await open('receipt', data.receipt)
    check(a.request.challenge === challenge &&
      JSON.stringify(a.request) === JSON.stringify(destination(data.expected)), 'wrong_destination')
    const result = await redeem(a, a.code)
    check(result.refresh_token, 'missing_grant')
    const { sub, email } = await identity(env, result.id_token, a.nonce)
    check(!a.request.first || sub === a.ownerId, 'wrong_account')
    const refresh = await seal('grant', {
      challenge, windows: a.request.windows, sub, email, token: result.refresh_token
    })
    return { sub, email, refresh }
  }
  check(path === 'renew')
  const grant = await open('grant', data.refresh)
  check(grant.challenge === challenge && grant.windows === data.windows, 'wrong_destination')
  const result = await tokens(env, grant, { grant_type: 'refresh_token', refresh_token: grant.token })
  if (result.id_token) {
    const who = await identity(env, result.id_token)
    check(who.sub === grant.sub && who.email === grant.email, 'wrong_account')
  }
  const refresh = result.refresh_token && result.refresh_token !== grant.token
    ? await seal('grant', { ...grant, token: result.refresh_token }) : data.refresh
  return { refresh, sub: grant.sub, email: grant.email, token: result.access_token, seconds: result.expires_in }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const path = url.pathname.match(/^\/google\/(connect|authorize|callback|begin|finish|exchange|renew)$/)?.[1]
    if (url.origin !== site || !path) return new Response(null, { status: 404, headers })
    try {
      check(env.GOOGLE_WEB_ID && env.GOOGLE_WEB_SECRET && env.GRANT_KEY, 'service_unavailable')
      if (request.method === 'GET' && ['connect', 'authorize', 'callback'].includes(path))
        return page(headers, random())
      check(request.method === 'POST' && !url.search &&
        request.headers.get('content-type') === 'application/json')
      const browser = path === 'begin' || path === 'finish'
      check(request.headers.get('origin') === (browser ? site : null))
      const result = await handle(path, await body(request), env)
      return Response.json(result, { headers })
    } catch (e) {
      const error = e instanceof LoginError ? e.message : 'service_unavailable'
      const status = ['service_unavailable', 'provider_error'].includes(error) ? 503 : 409
      return Response.json({ error }, { status, headers })
    }
  }
}
