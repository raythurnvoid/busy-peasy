/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Loaded only by the integration test. Only the download of the browser can leave through fetch.
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'
import { Server } from 'node:net'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fakeOutlook, outlookApi } from './fake-outlook.mjs'

let keys
const dir = process.env.STATE_DIRECTORY
const settings = () => JSON.parse(readFileSync(join(dir, 'fake'), 'utf8'))
const now = Date.now
Date.now = () => now() + (settings().offset || 0)
const timeout = AbortSignal.timeout.bind(AbortSignal)
AbortSignal.timeout = (ms) => timeout(settings().shortDeadline && ms === 20_000 ? 50 : ms)
const listen = Server.prototype.listen
Server.prototype.listen = function (...args) {
  if (!settings().noPort) return listen.apply(this, args)
  const error = Object.assign(new Error('listen EMFILE'), { code: 'EMFILE' })
  queueMicrotask(() => this.emit('error', error))
  return this
}
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const scope =
  'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly'
let created
const reply = (data, status = 200) => Response.json(data, { status })
const log = (label) => appendFileSync(join(dir, 'actions'), label + '\n')
// The test checks that none of these values is in the service log.
const secret = (value) => appendFileSync(join(dir, 'secrets'), value + '\n')
function grant(code, verifier, client) {
  const { nonce, challenge, sub, email, bad, scopes } = JSON.parse(code)
  secret(code)
  secret(verifier)
  if (createHash('sha256').update(verifier).digest('base64url') !== challenge) return reply({}, 400)
  const time = Math.floor(Date.now() / 1000)
  const payload = {
    iss: 'https://accounts.google.com',
    aud: client,
    sub,
    email,
    nonce,
    email_verified: true,
    exp: time + 3600,
    iat: time
  }
  if (bad) Object.assign(payload, bad)
  return reply({
    access_token: 'unused',
    expires_in: 3600,
    refresh_token: 'marker-refresh-' + sub,
    id_token: signed(payload),
    scope: settings().scope ?? scopes ?? scope
  })
}

function signed(payload) {
  const data = encode({ kid: 'mock', alg: 'RS256' }) + '.' + encode(payload)
  keys ??= generateKeyPairSync('rsa', { modulusLength: 2048 })
  const signature = sign('RSA-SHA256', Buffer.from(data), keys.privateKey).toString('base64url')
  secret(signature)
  return data + '.' + signature
}

await fakeOutlook(settings)
const originalFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = new URL(input)
  const mode = settings()
  // Nothing listens there, so this is the error of a real broken connection.
  if (mode.networkDown) return originalFetch('http://127.0.0.1:65535')
  // The real browser, for the Outlook login.
  if (url.origin === 'https://storage.googleapis.com') return originalFetch(input, init)
  if (mode.holdSync && (url.hostname === 'outlook.office.com' || url.pathname.startsWith('/calendar/'))) {
    log('sync-blocked')
    while (settings().holdSync) await sleep(20, undefined, { signal: init.signal })
  }
  if (url.origin === 'https://outlook.office.com') return outlookApi(url, init, mode, log)
  if (url.href === 'https://www.googleapis.com/oauth2/v3/certs')
    return reply({
      keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'mock', alg: 'RS256', use: 'sig' }]
    })
  if (url.href === 'https://oauth2.googleapis.com/token') {
    const params = init.body
    const client = params.get('client_id')
    secret(params.get('client_secret'))
    if (params.has('code')) {
      let code
      try {
        code = JSON.parse(params.get('code'))
      } catch {
        return reply({ error: 'invalid_grant' }, 400)
      }
      if (params.get('redirect_uri') !== code.redirect) return reply({}, 400)
      if (mode.delayGrant) {
        log('delayed-grant')
        // A second command must start in this time, also on a slow test machine.
        await sleep(1500)
      }
      return grant(params.get('code'), params.get('code_verifier'), client)
    }
    const refresh = params.get('refresh_token')
    if (mode.delayRefresh) {
      log('delayed-renewal')
      await sleep(350)
    }
    if (mode.holdRefresh) {
      log('renewal-blocked')
      while (settings().holdRefresh) await sleep(20, undefined, { signal: init.signal })
    }
    const sub = refresh.split('-').at(-1)
    log(refresh.includes('rotated') ? 'renewed-rotated' : 'renewed')
    if (mode.revoked) return reply({ error: 'invalid_grant' }, 400)
    if (mode.outage) return reply({ error: 'server_error', error_description: 'marker-error' }, 503)
    const time = Math.floor(now() / 1000)
    return reply({
      id_token: mode.wrongRefresh
        ? signed({
            iss: 'https://accounts.google.com',
            aud: client,
            sub: 'changed',
            email: sub + '@example.com',
            email_verified: true,
            exp: time + 3600,
            iat: time
          })
        : undefined,
      access_token: 'marker-access-' + sub,
      refresh_token: 'marker-rotated-' + sub,
      expires_in: 3600,
      scope: mode.widerGrant
        ? scope + ' https://www.googleapis.com/auth/calendar'
        : scope
    })
  }
  if (url.origin === 'https://www.googleapis.com' && init.redirect === 'error' && mode.writes) {
    if (init.method === 'POST' && url.pathname.endsWith('/events')) {
      log('google-create')
      // Google drops the null date or dateTime that clears the other form.
      created = JSON.parse(init.body, (_, value) => value ?? undefined)
      if (created.attendees?.length) log('google-invite-' + url.searchParams.get('sendUpdates'))
      return reply(created)
    }
    if (created && url.pathname.endsWith('/events/' + created.id)) {
      if (init.method === 'PATCH') {
        log('google-update')
        Object.assign(created, JSON.parse(init.body))
        return reply(created)
      }
      if (init.method === 'DELETE') {
        log('google-delete')
        created = undefined
        return new Response(null, { status: 204 })
      }
    }
  }
  if (
    url.origin !== 'https://www.googleapis.com' ||
    init.method !== 'GET' ||
    init.redirect !== 'error'
  ) {
    log('unexpected')
    throw new Error('marker-denied')
  }
  const who = init.headers.Authorization.split('-').at(-1)
  if (mode.stall === who) {
    log('stall')
    await sleep(30_000, undefined, { signal: init.signal })
  }
  if (mode.unauthorized) return reply({}, 401)
  if (mode.throttle) return new Response(null, { status: 429, headers: { 'Retry-After': '300' } })
  if (url.pathname.endsWith('/calendarList')) {
    if (mode.empty) return reply({})
    if (mode.pages && !url.searchParams.has('pageToken'))
      return reply({ items: [], nextPageToken: 'cal2' })
    const items = [{ id: who, accessRole: 'owner', summary: 'Test', primary: true }]
    if (mode.extra) items.push({ id: 'shared', accessRole: 'reader', summary: 'Shared' })
    if (mode.truncated) return reply({ items })
    return reply({ items, nextSyncToken: 'calendars' })
  }
  const shared = url.pathname.endsWith('/shared/events')
  if (url.searchParams.get('fields') === 'labelProperties') return reply({})
  if (!shared && !url.pathname.endsWith('/' + who + '/events')) return reply({}, 400)
  if (mode.gone && url.searchParams.has('syncToken')) return reply({}, 410)
  if (mode.noCursor) return reply({ items: [] })
  if (mode.repeatPage && !url.searchParams.has('pageToken')) return reply({ nextPageToken: 'loop' })
  if (mode.repeatPage && url.searchParams.get('pageToken') === 'loop') {
    await sleep(20, undefined, { signal: init.signal })
    return reply({ nextPageToken: 'loop' })
  }
  if (mode.failEvents) return reply({ error: { status: 'INTERNAL', message: 'marker-error' } }, 500)
  if (mode.slowPage) {
    log('slow-page')
    await sleep(200)
  }
  const day = new Date(now()).toISOString().slice(0, 10)
  const tomorrow = new Date(now() + 86400000).toISOString().slice(0, 10)
  const meeting = {
    id: 'm',
    summary: mode.title || 'marker-meeting',
    start: { dateTime: day + 'T14:00:00Z' },
    end: { dateTime: day + 'T15:00:00Z' },
    attendees: [{ email: 'guest@example.com', displayName: 'Test guest' }]
  }
  if (shared) {
    const guest = { email: 'removed@example.com' }
    return reply({
      items: [{ ...meeting, id: 's', summary: 'Shared', attendees: [guest] }],
      nextSyncToken: 'shared'
    })
  }
  if (mode.replace)
    return reply({
      items: [{ ...meeting, id: 'new', summary: 'Replacement' }],
      nextSyncToken: 'new'
    })
  if (mode.many) {
    const items = Array.from({ length: 201 }, (_, i) => ({
      ...meeting,
      id: 'bulk' + i,
      summary: 'Bulk ' + i,
      start: { dateTime: day + 'T20:00:00Z' },
      end: { dateTime: day + 'T21:00:00Z' }
    }))
    return reply({ items, nextSyncToken: 'many' })
  }
  const allDay = {
    id: 'a',
    summary: 'All day',
    start: { date: tomorrow },
    end: { date: new Date(now() + 172800000).toISOString().slice(0, 10) }
  }
  if (url.searchParams.has('pageToken')) return reply({ items: [allDay], nextSyncToken: 'next' })
  const edge = {
    id: 'edge',
    summary: 'Boundary',
    start: { date: new Date(now() - 61 * 86400000).toISOString().slice(0, 10) },
    end: { date: new Date(now() - 60 * 86400000).toISOString().slice(0, 10) }
  }
  return reply({ items: created ? [meeting, edge, created] : [meeting, edge], nextPageToken: 'page2' })
}
