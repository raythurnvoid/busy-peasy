/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Run as a non-root Linux user. The build directory may be an unpacked Debian package.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { request } from 'node:http'
import { createConnection, createServer } from 'node:net'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { product } from './fake-google.mjs'

process.env.TZ = 'America/New_York'
assert.equal(process.platform, 'linux')
assert.ok(process.getuid())
process.umask(0o077)
const source = resolve(process.argv[2] || 'dist/server')
const runtime = existsSync(join(source, 'bin/node')) ? join(source, 'bin/node') : process.execPath
const fake = fileURLToPath(new URL('./fake-google.mjs', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'b'))
const path = (file) => join(root, file)
let origin
const day = Math.floor(Date.now() / 86400000) * 86400000
const hour = 3600000
const range = (a, b) => ({ start: day + a * hour, end: day + b * hour })
const env = {
  HOME: root,
  TZ: 'America/New_York',
  STATE_DIRECTORY: path('d'),
  RUNTIME_DIRECTORY: path('r'),
  CREDENTIALS_DIRECTORY: path('c'),
  BUSY_PEASY_RUNTIME: path('r'),
  BUSY_PEASY_SERVER: '1',
  GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com'
}
const mode = (file) => statSync(path(file)).mode & 0o777
const read = (file) => readFileSync(path(file), 'utf8')
const write = (file, value) => writeFileSync(path(file), value, { mode: 0o600 })
const control = (options = {}) => write('d/fake', JSON.stringify(options))
let service
let output = ''
let registration
let owner
let mcp
const key = randomBytes(32)
const markers = ['marker-', 'mock-client-secret', '@example.com', key.toString('hex')]
async function start() {
  const page = createServer()
  page.listen(0, '127.0.0.1')
  await once(page, 'listening')
  if (!service) origin = 'http://127.0.0.1:' + page.address().port
  const child = spawn(runtime, ['--import', fake, join(source, 'server.mjs')], {
    env,
    // Pass the listening descriptor as systemd does on Linux.
    stdio: ['ignore', 'pipe', 'pipe', page._handle.fd]
  })
  page.close()
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (data) => {
      output += data
    })
  return child
}
async function waitFor(test, label) {
  for (let i = 0; i < 150; i++) {
    if (await test()) return
    await sleep(30)
  }
  assert.fail('Timed out waiting for ' + label)
}
async function refuse(label) {
  const child = await start()
  try {
    await waitFor(
      () => child.exitCode !== null || (!service && existsSync(path('r/agent-api.json'))),
      label
    )
    assert.equal(child.exitCode, 78, label)
  } finally {
    child.kill()
  }
}
async function boot(label = 'service starts without a display') {
  service = await start()
  await waitFor(() => service.exitCode !== null || existsSync(path('r/agent-api.json')), 'service')
  assert.equal(service.exitCode, null, label)
  registration = JSON.parse(read('r/agent-api.json')).token
  markers.push(registration)
}
async function stop() {
  const exit = once(service, 'exit')
  service.kill('SIGTERM')
  assert.equal((await exit)[0], 0)
  service = null
  assert.ok(!existsSync(path('r/agent-api.json')) && !existsSync(path('r/pair-code')))
}

function http(socket, route, body, extra) {
  const headers = { host: 'localhost', 'content-type': 'application/json', ...extra }
  for (const name in headers) if (headers[name] === undefined) delete headers[name]
  return new Promise((resolve, reject) => {
    const req = request(
      {
        ...(socket === 'page'
          ? { hostname: '127.0.0.1', port: new URL(origin).port }
          : { socketPath: path('r/' + socket + '.sock') }),
        path: route,
        method: body === undefined ? 'GET' : 'POST',
        headers,
        timeout: 5000
      },
      (res) => {
        let text = ''
        res.on('data', (data) => {
          text += data
        })
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            data: res.headers['content-type'] === 'application/json' ? JSON.parse(text) : text
          })
        )
      }
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}
const page = (route, body, headers) =>
  http('page', route, body, {
    host: new URL(origin).host,
    origin,
    'x-busy-peasy-owner': owner,
    ...headers
  })
async function dashboard(route = '/state', body, status = 200) {
  const res = await page(route, body)
  assert.equal(res.status, status, route + ' returned ' + (res.data.code || res.status))
  return res.data
}
async function call(token, method, params = {}, status = 200, program = false) {
  const res = await http(
    'agent',
    (program ? '/api' : '') + '/v1/' + method,
    method === 'help' ? undefined : params,
    { authorization: 'Bearer ' + token, 'x-busy-peasy-ask': 'true' }
  )
  assert.equal(res.status, status, method + ' returned ' + (res.data.code || res.status))
  return res.data
}
async function register(name, program = false) {
  const { result } = await call(registration, 'register', { name }, 200, program)
  markers.push(result.token)
  return result
}
const approve = (id, program = false) =>
  dashboard('/agents/level', { id, program, level: program ? 'calendar' : 'read' })
const startLogin = (requestId) => dashboard('/sign-in', { requestId })
function callback(attempt, sub = 'one', bad = {}, email = sub + '@example.com') {
  const { tab, requestId, url } = attempt
  const { searchParams: args } = new URL(url)
  const redirect = args.get('redirect_uri')
  assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  assert.notEqual(new URL(redirect).origin, origin)
  assert.equal(args.get('access_type'), 'offline')
  assert.equal(args.get('code_challenge_method'), 'S256')
  assert.equal(
    args.get('scope'),
    'openid email https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendarlist.readonly'
  )
  return {
    tab,
    requestId,
    state: args.get('state'),
    redirect,
    code: JSON.stringify({
      redirect,
      challenge: args.get('code_challenge'),
      nonce: args.get('nonce'),
      sub,
      email,
      bad
    })
  }
}
async function receive({ redirect, state, code }, status = 303) {
  const args = new URLSearchParams(code ? { state, code } : { state, error: 'access_denied' })
  const res = await fetch(redirect + '?' + args, { redirect: 'manual' })
  assert.equal(res.status, status, 'loopback checks state and expiry')
  if (status === 303)
    assert.equal(res.headers.get('location'), origin + '/oauth/google/callback#state=' + state)
}
async function submit({ requestId, tab, state, ...reply }, status) {
  if (reply.redirect) await receive({ ...reply, state })
  return dashboard('/sign-in/finish', { requestId, tab, state }, status)
}
function connectMcp() {
  mcp = spawn(runtime, [join(source, 'busy-peasy.mjs'), 'mcp'], { env })
  const lines = createInterface({ input: mcp.stdout })[Symbol.asyncIterator]()
  let id = 0
  mcp.stderr.on('data', (data) => {
    output += data
  })
  return async (name, args = {}, error = false) => {
    const method = name === 'tools/list' || name === 'initialize' ? name : 'tools/call'
    const params =
      method === 'tools/call' ? { name, arguments: args } : { clientInfo: { name: 'Test' } }
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
    const { result } = JSON.parse((await lines.next()).value)
    if (method !== 'tools/call') return result
    assert.equal(!!result.isError, error, 'MCP status for ' + name)
    const text = result.content[0].text
    return error ? text : JSON.parse(text)
  }
}

const machine = randomBytes(32).toString('hex')
const settings = {
  name: 'Cloud',
  private: 'https://private.example.com',
  public: 'https://public.example.com',
  devices: ['192.0.2.1'],
  user: 'user@example.com',
  windows: {
    name: 'Laptop',
    keyHash: createHash('sha256').update(machine).digest('hex'),
    devices: ['192.0.2.2']
  }
}

function proxy(via, route, data, headers = {}) {
  return http(via, route, data, {
    'x-forwarded-host': new URL(settings[via]).host,
    'x-forwarded-proto': 'https',
    'tailscale-user-login': settings.user,
    'x-forwarded-for': settings.devices[0],
    ...(data ? { origin: settings[via] } : {}),
    ...headers
  })
}

async function site(path, body, status = 200) {
  const res = await fetch(product + '/google/' + path, {
    method: 'POST', headers: { origin: product, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
  const data = await res.json()
  assert.equal(res.status, status, path + ' ' + (data.error || ''))
  return data
}

async function browser(login, destination = settings.name, actualOrigin, ownerEmail) {
  const { origin, pathname } = new URL(login.link)
  const tab = randomUUID()
  const send = async (data, extra, route = pathname) => {
    if (!['ssh', 'local'].includes(login.via)) return proxy(login.via, route, data, extra)
    const r = await fetch(origin + route, {
      method: data ? 'POST' : 'GET',
      headers: { origin, 'content-type': 'application/json', ...extra },
      body: JSON.stringify(data)
    })
    return { status: r.status, data: data ? await r.json() : await r.text() }
  }
  const start = await send()
  assert.equal(start.status, 200)
  assert.ok(start.data.includes('on ' + destination), 'browser identifies intended installation')
  assert.ok(!start.data.includes('accounts.google.com'))
  const first = await send({ tab })
  assert.equal(first.status, 200)
  const hosted = ['private', 'public'].includes(login.via)
  if (hosted) {
    assert.equal(first.data.originHash, createHash('sha256').update(origin).digest('hex'))
    assert.ok(!JSON.stringify(first.data).includes('example.com'))
    if (actualOrigin) first.data.originHash = createHash('sha256').update(actualOrigin).digest('hex')
    first.data = await site('begin', first.data)
  }
  const answer = (url, sub) => {
    const args = new URL(url).searchParams
    const redirect = args.get('redirect_uri')
    assert.equal(redirect, (hosted ? product + '/google' : origin) + '/callback')
    assert.equal(args.get('code_challenge_method'), 'S256')
    const code = JSON.stringify({
      sub,
      email: sub === 'owner' && ownerEmail ? ownerEmail : sub === 'other-owner' ? 'owner@example.com' : sub + '@example.com',
      bad: { hd: 'example.com' },
      client: args.get('client_id'),
      scopes: args.get('scope'),
      challenge: args.get('code_challenge'),
      nonce: args.get('nonce'),
      redirect
    })
    if (hosted) return { state: args.get('state'), code }
    return {
      tab,
      reply:
        '?' +
        new URLSearchParams({
          state: args.get('state'),
          ...(sub ? { code } : { error: 'access_denied' })
        })
    }
  }
  const auth = answer(first.data.url, 'owner')
  assert.equal(new URL(first.data.url).searchParams.get('scope'), 'openid email')
  const finish = (step, who, status) =>
    site('finish', { ticket: step.ticket, ...answer(step.url, who) }, status)
  return {
    send,
    auth: hosted ? { tab, receipt: 'invalid' } : auth,
    async wrong() {
      const { error } = await finish(first.data, 'other-owner', 409)
      assert.equal(error, 'wrong_owner')
      return { tab, error }
    },
    async consent(sub) {
      if (!hosted) assert.equal((await send(undefined, {}, '/callback' + auth.reply)).status, 200)
      const next = hosted ? { status: 200, data: await finish(first.data, 'owner') } : await send(auth)
      assert.equal(next.status, 200)
      const params = new URL(next.data.url).searchParams
      assert.equal(params.get('access_type'), 'offline')
      assert.equal(params.get('prompt'), 'select_account consent')
      assert.equal(
        params.get('scope').includes('calendar.events.readonly'),
        destination !== settings.windows.name
      )
      if (!hosted) return answer(next.data.url, sub)
      if (!sub) return { tab, error: 'consent_failed' }
      const result = await finish(next.data, sub)
      assert.deepEqual(Object.keys(result), ['receipt'])
      return { tab, ...result }
    }
  }
}

async function privateTerminal(command, requestId, selected) {
  const socket = createConnection(path('r/login.sock'))
  let text = ''
  socket.on('data', (data) => { text += data })
  const closed = once(socket, 'close')
  socket.write(command + '\n')
  if (requestId) {
    await waitFor(() => text.includes('Request ID:'), 'private request prompt')
    socket.write(requestId + '\n')
  }
  if (selected) {
    await waitFor(() => text.includes('Choose your Google owner'), 'owner number')
    socket.write(selected + '\n')
  }
  await waitFor(() => text.includes('/signin/') || text.includes('Forward google-') || socket.destroyed, 'terminal reply')
  const link = text.match(/http:\/\/127\.0\.0\.1:\d+\/signin\/[0-9a-f]{64}/)?.[0]
  if (link) markers.push(link)
  return { link, socket, closed, text: () => text }
}

async function firstOwner() {
  const saved = env.STATE_DIRECTORY
  mkdirSync(path('new'))
  env.STATE_DIRECTORY = path('new')
  write('new/fake', '{}')
  await boot()
  assert.equal(mode('r/login.sock'), 0o600, 'calendar readers cannot use the owner socket')
  const invalid = await privateTerminal('add  718')
  assert.ok(!invalid.link && invalid.text().includes('invalid_request'), 'never forward the owner page')
  const local = async () => {
    const t = await privateTerminal('add  0')
    const b = await browser({ via: 'local', link: t.link }, hostname().slice(0, 48))
    return { t, b }
  }
  const mismatch = await local()
  assert.equal((await mismatch.b.send(await mismatch.b.consent('other'))).status, 409,
    'the first calendar must match the verified owner')
  await mismatch.t.closed
  for (const answer of ['no', 'yes']) {
    const { t, b } = await local()
    const result = b.send(await b.consent('owner'))
    await waitFor(() => t.text().includes('Type yes:'), 'private confirmation')
    assert.ok(t.text().includes('Set owner@example.com as owner'))
    t.socket.write(answer + '\n')
    assert.equal((await result).status, answer === 'yes' ? 200 : 409, 'only yes saves the first owner')
    await t.closed
    await assert.rejects(fetch(t.link))
  }
  service.kill('SIGHUP')
  await waitFor(() => existsSync(path('r/pair-code')), 'new pairing')
  owner = (await dashboard('/pair', { code: read('r/pair-code').trim() })).key
  const state = await dashboard()
  assert.equal(state.ownerId, 1)
  assert.equal(state.accounts[0].status, 'ok')
  assert.ok((await privateTerminal('status  0')).text().includes('#1 owner@example.com ok'))
  assert.deepEqual(state.clients, [])
  owner = undefined
  await stop()
  env.STATE_DIRECTORY = saved
  console.log('PASS local terminal, verified first owner, explicit confirmation, no agent, fresh sync')
}

async function terminalRequest({ requestId, ...state }) {
  assert.equal(state.link, undefined, 'SSH request has no browser link')
  const t = await privateTerminal('request  0', requestId)
  assert.ok(t.link, 'owner can claim the waiting request')
  assert.ok(t.link && !t.link.includes(requestId), 'private URL independent of request ID')
  return t
}

async function links(agent, rpc) {
  for (const via of ['private', 'public']) {
    assert.equal(mode('r/' + via + '.sock'), 0o600)
    for (const route of ['/state', '/pair', '/v1/register', '/devices/code', '/v1/listAccounts'])
      assert.equal((await proxy(via, route)).status, 403)
  }
  const add = { provider: 'google', via: 'private' }
  const original = callback(await dashboard('/sign-in', { provider: 'google' }), 'owner')
  await submit(original)
  const { accountId: ownerId } = await dashboard('/sign-in/confirm', {
    requestId: original.requestId, tab: original.tab, state: original.state
  })
  await agent('startSignIn', add, 409)
  const setup = await privateTerminal('add  0', undefined, ownerId)
  const changed = await browser({ via: 'local', link: setup.link }, hostname().slice(0, 48),
    undefined, 'changed@example.com')
  const changedResult = await changed.send(changed.auth)
  setup.socket.destroy()
  await setup.closed
  assert.equal(changedResult.status, 409, 'first owner must still have the selected address')
  await dashboard('/accounts/owner', { id: ownerId })
  await agent('accounts/owner', { id: ownerId }, 404)
  const ownerRequest = async (result) =>
    (await dashboard()).requests.find((q) => q.requestId === result.requestId)
  const request = async (body = add) => {
    const result = (await agent('startSignIn', body)).result
    if (body.via) assert.ok(!result.link, 'agent start never returns a private link')
    return result
  }
  const get = async (r) => {
    const result = (await agent('getSignIn', { requestId: r.requestId })).result
    if (result.via) assert.ok(!result.link, 'agent poll never returns a private link')
    return result
  }
  let r = await request()
  assert.equal((await request()).requestId, r.requestId)
  const alias = (await agent('addAccount', add)).result
  assert.ok(!alias.link && alias.requestId === r.requestId, 'Add alias returns only status and ID')
  assert.equal((await get(r)).status, 'waiting')
  const ownerView = await ownerRequest(r)
  assert.ok(ownerView.link.startsWith(settings.private + '/signin/') && !ownerView.link.includes(r.requestId))
  for (const extra of [
    { 'x-forwarded-for': '192.0.2.8' },
    { 'tailscale-user-login': 'other' },
    { 'tailscale-funnel-request': '?1' },
    { 'x-forwarded-host': 'wrong' },
    { 'x-forwarded-proto': 'http' }
  ]) {
    assert.equal(
      (await proxy('private', new URL(ownerView.link).pathname, undefined, extra)).status,
      403,
      'private proxy identity required'
    )
  }
  assert.equal((await proxy('public', new URL(ownerView.link).pathname)).status, 403)
  await rpc('getSignIn', { requestId: r.requestId }, true)
  let b = await browser(ownerView)
  assert.equal((await get(r)).status, 'open')
  assert.equal((await b.send(b.auth, { origin: settings.public })).status, 400)
  assert.equal((await b.send({ ...b.auth, tab: randomUUID() })).status, 400, 'wrong browser')
  assert.equal((await b.send({ ...b.auth, reply: b.auth.reply + '&state=wrong' })).status, 400)
  assert.equal((await b.send(await b.wrong())).status, 409, 'same owner email with a different Google ID')
  assert.equal((await get(r)).error, 'wrong_owner')
  r = await request()
  b = await browser(await ownerRequest(r), settings.name, 'https://other.example.com')
  assert.equal((await b.send(await b.consent('web'))).status, 409, 'changed browser destination refused')
  assert.equal((await get(r)).error, 'wrong_destination')
  const second = await browser(await dashboard('/sign-in/private', { provider: 'google' }))
  r = await request({ ...add, via: 'public' })
  b = await browser(await ownerRequest(r))
  const privateAnswer = await second.consent('web')
  const publicAnswer = await b.consent('web')
  assert.equal((await second.send({ ...privateAnswer, receipt: publicAnswer.receipt })).status, 409)
  assert.equal((await b.send({ ...publicAnswer, receipt: privateAnswer.receipt })).status, 409)
  assert.equal((await get(r)).error, 'wrong_destination')
  assert.equal((await dashboard()).accounts.length, 1)
  console.log('PASS actual origin checked, two simultaneous hosts cannot swap replies')
  r = await request()
  b = await browser(await ownerRequest(r))
  const cancelled = await b.consent('web')
  assert.ok(!(await agent('cancelSignIn', { requestId: r.requestId })).result.link)
  assert.equal((await b.send(cancelled)).status, 409)
  r = await request()
  b = await browser(await ownerRequest(r))
  const expired = await b.consent('web')
  control({ offset: 11 * 60_000 })
  assert.equal((await b.send(expired)).status, 409)
  assert.equal((await get(r)).status, 'expired')
  control()
  r = await request()
  b = await browser(await ownerRequest(r))
  assert.equal((await b.send(await b.consent(null))).status, 409)
  assert.equal((await get(r)).error, 'consent_failed')
  const pending = await register('Remote test')
  await approve(pending.id)
  r = (await call(pending.token, 'startSignIn', add)).result
  b = await browser(await ownerRequest(r))
  const revoked = await b.consent('web')
  control({ delayGrant: true })
  const finishing = b.send(revoked)
  await sleep(60)
  await dashboard('/agents/remove', { id: pending.id, program: false })
  assert.equal((await finishing).status, 409, 'removed caller cannot finish')
  control()
  assert.deepEqual((await agent('listAccounts')).result.map(a => a.id), [ownerId])
  console.log(
    'PASS isolated sign-in sockets, proxy and owner checks, tab, state, expiry, cancellation and denial'
  )
  const ssh = { ...add, via: 'ssh' }
  const paired = await request({ provider: 'google' })
  const wrongRoute = await privateTerminal('request  0', paired.requestId)
  await agent('cancelSignIn', { requestId: paired.requestId })
  await wrongRoute.closed
  assert.ok(wrongRoute.text().includes('stale_request'), 'a paired request must keep its Save step')
  const setupRequest = await request(ssh)
  const setupSocket = await privateTerminal('request  54887', setupRequest.requestId)
  const file = setupSocket.text().match(/Forward (google-[0-9a-f]{24}\.sock)/)?.[1]
  assert.ok(file && mode('r/' + file) === 0o600, 'private SSH browser socket')
  await agent('cancelSignIn', { requestId: setupRequest.requestId })
  await waitFor(() => setupSocket.socket.destroyed, 'cancel before SSH readiness')
  assert.ok(!existsSync(path('r/' + file)), 'cancel closes the browser socket')
  const retry = await request(ssh)
  const interrupted = await privateTerminal('request  54887', retry.requestId)
  interrupted.socket.destroy()
  await waitFor(() => !readdirSync(path('r')).some(name => name.startsWith('google-')), 'cleanup before retry')
  assert.equal((await get(retry)).status, 'waiting', 'a failed handoff can use the same request ID')
  r = await request(ssh)
  assert.equal(r.requestId, retry.requestId)
  await rpc('cancelSignIn', { requestId: r.requestId }, true)
  let t = await terminalRequest(r)
  await agent('cancelSignIn', { requestId: r.requestId })
  await t.closed
  await assert.rejects(fetch(t.link))
  assert.equal((await get(r)).status, 'cancelled')
  assert.ok((await privateTerminal('request  0', r.requestId)).text().includes('stale_request'))
  r = await request(ssh)
  t = await terminalRequest(r)
  await dashboard('/access', { access: 'off' })
  await t.closed
  await assert.rejects(fetch(t.link))
  await dashboard('/access', { access: 'read' })
  assert.equal((await get(r)).status, 'cancelled')
  r = await request(ssh)
  control({ offset: 31 * 60_000 })
  assert.equal((await get(r)).status, 'expired')
  control()
  console.log('PASS private SSH request, caller isolation, cancellation, revocation and expiry')
  const command = spawn(runtime, [join(source, 'busy-peasy.mjs'), '--agent=Test', 'login'], { env })
  const exit = once(command, 'exit')
  const lines = createInterface({ input: command.stdout })[Symbol.asyncIterator]()
  try {
    const first = (await lines.next()).value
    assert.ok(/^Private terminal request: [a-f0-9]{64}$/.test(first), 'Linux CLI defaults to SSH')
    const requestId = first.split(' ').at(-1)
    const ticket = await rpc('getSignIn', { requestId })
    t = await terminalRequest(ticket)
    b = await browser({ via: 'ssh', link: t.link }, hostname().slice(0, 48))
    assert.equal((await b.send(await b.consent('terminal'))).status, 200)
    await t.closed
    assert.equal((await exit)[0], 0)
    const result = await rpc('getSignIn', { requestId })
    assert.equal(result.sync, 'ok')
    await dashboard('/accounts/remove', { id: result.accountId })
  } finally {
    if (command.exitCode === null) command.kill()
  }
  console.log('PASS approved Linux CLI defaults to SSH, owner completes, same MCP client checks sync')
  for (const via of ['private', 'public', 'ssh', 'local']) {
    const sub = ['ssh', 'local'].includes(via) ? 'tunnel' : 'web'
    const start = await rpc('startSignIn', { ...add, via })
    assert.equal(start.link, undefined, 'MCP omits private sign-in links')
    assert.equal((await rpc('getSignIn', { requestId: start.requestId })).link, undefined)
    b = via === 'ssh'
      ? await browser({ via, link: (await terminalRequest(start)).link }, hostname().slice(0, 48))
      : await browser(await ownerRequest(start))
    if (via === 'ssh' || via === 'local')
      assert.equal((await b.send({ ...b.auth, tab: randomUUID() })).status, 400, 'wrong native browser')
    const answer = await b.consent(sub)
    assert.equal((await b.send(answer)).status, 200)
    if (['ssh', 'local'].includes(via)) await assert.rejects(b.send(answer))
    else assert.equal((await b.send(answer)).status, 409, 'replay refused')
    const status = await rpc('getSignIn', { requestId: start.requestId })
    assert.equal(status.status, 'done', 'automatic save without owner page')
    await waitFor(
      async () => (await rpc('getSignIn', { requestId: start.requestId })).sync === 'ok',
      'fresh remote sync'
    )
    const accountId = status.accountId
    for (const identity of ['other', sub]) {
      r = await request({ accountId, via })
      b = via === 'ssh'
        ? await browser({ via, link: (await terminalRequest(r)).link }, hostname().slice(0, 48))
        : await browser(await ownerRequest(r))
      const reply = await b.send(await b.consent(identity))
      if (identity === 'other') {
        assert.equal(reply.status, 409)
        assert.equal((await get(r)).error, 'wrong_account')
      } else {
        assert.equal(reply.status, 200)
        assert.equal((await get(r)).accountId, accountId)
        await waitFor(async () => (await get(r)).sync === 'ok', 'fresh reconnect sync')
      }
    }
    await dashboard('/accounts/remove', { id: accountId })
    console.log(
      'PASS ' + via + ' MCP add, HTTP reconnect, identity mismatch, automatic save and fresh sync'
    )
  }
  const headers = {
    origin: undefined,
    'x-forwarded-for': settings.windows.devices[0],
    authorization: 'Bearer ' + machine
  }
  const windows = (action, data, extra = {}) =>
    proxy('private', '/windows/' + action, data, { ...headers, ...extra })
  assert.equal((await proxy('public', '/windows/start', add, headers)).status, 403)
  assert.equal(
    (await windows('start', add, { authorization: 'Bearer ' + randomBytes(32).toString('hex') }))
      .status,
    403
  )
  assert.equal(
    (await windows('start', add, { 'x-forwarded-for': settings.devices[0] })).status,
    403
  )
  for (const via of ['private', 'public']) {
    const body = { ...add, via, name: settings.windows.name, owner: 'owner', callerId: 'a'.repeat(64) }
    assert.equal((await windows('start', { ...body, name: settings.name })).status, 403)
    assert.equal((await windows('start', { ...body, owner: 'other@example.com' })).status, 403)
    const start = await windows('start', body)
    assert.equal(start.status, 200)
    assert.equal((await windows('start', { ...body, callerId: 'b'.repeat(64) })).status, 409)
    const retry = await windows('start', body)
    assert.equal(retry.status, 200, 'recover a lost Windows start reply')
    assert.equal(retry.data.requestId, start.data.requestId)
    b = await browser(start.data, settings.windows.name)
    const answer = await b.consent('web')
    control({
      refreshScope:
        'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.calendars.readonly'
    })
    assert.equal((await b.send(answer)).status, 200)
    const query = { requestId: start.data.requestId }
    await rpc('getSignIn', query, true)
    const poll = await windows('poll', query)
    assert.equal(poll.data.status, 'done', 'Windows approval')
    assert.ok(!JSON.stringify(poll.data).includes('mock-web-secret'))
    const { grant } = poll.data.result
    assert.equal(grant.webClient, product)
    control({
      refreshScope:
        'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly'
    })
    assert.equal((await windows('renew', grant)).status, 200, 'labels optional for Windows')
    control({
      refreshScope:
        'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.calendars.readonly'
    })
    assert.ok(!grant.refresh.includes('marker-'))
    assert.equal(
      (await windows('poll', query)).data.result.grant.refresh === grant.refresh,
      true,
      'recover lost response'
    )
    assert.equal((await windows('ack', query)).status, 200)
    assert.equal((await windows('poll', query)).data.result, undefined, 'no replay after save')
    assert.equal((await windows('renew', { ...grant, sub: 'other' })).status, 503)
    assert.equal((await windows('renew', grant)).status, 200)
    control({ refreshScope: 'openid email' })
    assert.equal(
      (await windows('renew', grant)).data.error,
      'needs_sign_in',
      'missing event permission'
    )
    control({ revoked: true })
    assert.equal((await windows('renew', grant)).data.error, 'needs_sign_in')
    control()
    assert.deepEqual((await agent('listAccounts')).result.map(a => a.id), [ownerId], 'no Windows save on Linux')
  }
  console.log(
    'PASS Windows private channel, retry until saved, sealed renewal, revocation and no Linux save'
  )
  const closed = await ownerRequest(await rpc('startSignIn', add))
  const previous = await browser(closed)
  const cli = spawn(
    runtime,
    [join(source, 'busy-peasy.mjs'), '--agent=Test', 'login', 'private', '--restart'],
    { env }
  )
  const exited = once(cli, 'exit')
  const out = createInterface({ input: cli.stdout })[Symbol.asyncIterator]()
  cli.stderr.on('data', (data) => {
    output += data
  })
  try {
    const first = (await out.next()).value
    assert.ok(/^Google sign-in request: [a-f0-9]{64}$/.test(first), 'approved CLI prints only the ID')
    assert.match((await out.next()).value, /paired Linux owner page/)
    const { link } = await ownerRequest({ requestId: first.split(' ').at(-1) })
    assert.ok(link !== closed.link)
    assert.equal((await previous.send(previous.auth)).status, 409, 'old tab cancelled')
    b = await browser({ link, via: 'private' })
    assert.equal((await b.send(await b.consent('web'))).status, 200)
    const saved = (await out.next()).value
    assert.match(saved, /^Saved account \d+\. Checking first sync\.$/)
    assert.equal((await out.next()).value, 'Sync complete.')
    assert.equal((await exited)[0], 0)
    const id = Number(saved.split(' ')[2].slice(0, -1))
    assert.equal((await dashboard()).ownerSet, true)
    await agent('accounts/google-id', { id }, 404)
    const status = (value) =>
      waitFor(async () => (await agent('listAccounts')).result.find(a => a.id === id)?.status === value, value)
    await stop()
    control({ siteDown: true })
    await boot()
    await status('error')
    await waitFor(async () => (await dashboard()).accounts.find(a => a.id === ownerId)?.status === 'ok', 'native account independent of site')
    control()
    await agent('syncNow')
    await status('ok')
    await stop()
    control({ revoked: true })
    await boot()
    await status('needs-sign-in')
    control()
    await dashboard('/accounts/remove', { id })
  } finally {
    if (cli.exitCode === null) cli.kill()
  }
  console.log(
    'PASS CLI private restart, saved and synced, Web renewal after restart, outage, recovery and revocation'
  )
  for (let n = 0; n < 257; n++) {
    const active = await request()
    await agent('cancelSignIn', { requestId: active.requestId })
  }
  console.log('PASS new sign-in after 257 cancellations')
  const undelivered = await windows('start', {
    ...add, name: settings.windows.name, owner: 'owner', callerId: 'a'.repeat(64)
  })
  b = await browser(undelivered.data, settings.windows.name)
  control({ refreshScope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly' })
  assert.equal((await b.send(await b.consent('web'))).status, 200)
  control()
  await dashboard('/accounts/remove', { id: ownerId })
  const delivery = await windows('poll', { requestId: undelivered.data.requestId })
  assert.equal(!!delivery.data.result, false, 'owner removal clears undelivered Windows result')
  console.log('PASS Windows retry isolated by caller and owner removal clears delivery')
  assert.equal((await dashboard()).ownerSet, false)
}

async function freshPrivate() {
  const native = { ...env }
  for (const name of ['clean', 'credentials']) mkdirSync(path(name))
  env.STATE_DIRECTORY = path('clean')
  env.CREDENTIALS_DIRECTORY = path('credentials')
  delete env.GOOGLE_CLIENT_ID
  write('clean/fake', '{}')
  write('credentials/data-key', randomBytes(32))
  write('credentials/login', JSON.stringify({
    name: settings.name, private: settings.private, devices: settings.devices, user: settings.user
  }))
  env.GOOGLE_CLIENT_ID = ''
  await refuse('empty Desktop override cannot fall back to hosted mode')
  env.GOOGLE_CLIENT_ID = native.GOOGLE_CLIENT_ID
  await refuse('missing Desktop secret')
  delete env.GOOGLE_CLIENT_ID
  write('credentials/google-client-secret', 'mock-client-secret')
  await refuse('missing Desktop ID')
  rmSync(path('credentials/google-client-secret'))
  await boot()
  const pair = async () => {
    service.kill('SIGHUP')
    await waitFor(() => existsSync(path('r/pair-code')), 'new pairing')
    owner = (await dashboard('/pair', { code: read('r/pair-code').trim() })).key
  }
  const action = { provider: 'google', email: 'owner@example.com' }
  const start = () => dashboard('/sign-in/private', action)
  await dashboard('/sign-in/private', action, 403)
  await pair()
  const initial = await dashboard()
  assert.deepEqual(initial.accounts, [])
  assert.deepEqual(initial.clients, [])
  assert.deepEqual(initial.routes, { native: false, private: true, links: true })
  await dashboard('/sign-in', { provider: 'google' }, 409)
  await dashboard('/sign-in/private', { provider: 'google' }, 409)
  const stolen = await browser(await start())
  await dashboard('/sign-in/private', { ...action, email: 'different@example.com' }, 409)
  const other = await stolen.consent('other')
  assert.equal((await stolen.send(other)).status, 409, 'first calendar must be the verified owner')
  assert.equal((await dashboard()).ownerSet, false)
  const wrong = await browser(await dashboard('/sign-in/private', { ...action, email: 'different@example.com' }))
  assert.equal((await wrong.send(await wrong.wrong())).status, 409, 'other opener cannot claim setup')
  const unpaired = await browser(await start())
  const late = await unpaired.consent('owner')
  await dashboard('/devices/remove', { id: initial.device })
  assert.equal((await unpaired.send(late)).status, 409, 'unpaired owner cannot save')
  await pair()
  assert.deepEqual((await dashboard()).accounts, [])
  const login = await start()
  const b = await browser(login)
  const answer = await b.consent('owner')
  assert.equal((await b.send(answer)).status, 200, 'paired owner can save without a reader')
  const query = { requestId: login.requestId }
  const status = () => dashboard('/sign-in/status', query)
  await waitFor(async () => (await status()).sync === 'ok', 'owner first sync')
  const accountId = (await status()).accountId
  assert.equal((await dashboard()).ownerSet, true)
  await stop()
  const hostedLogin = read('credentials/login')
  write('credentials/login', JSON.stringify({ name: settings.name }))
  await refuse('a name alone cannot enroll a Desktop client on a hosted-only database')
  rmSync(path('credentials/login'))
  await refuse('removing the private setting cannot enroll a Desktop client either')
  write('credentials/login', hostedLogin)
  await boot('hosted-only login still works after restoring the setting')
  assert.deepEqual((await dashboard()).routes, { native: false, private: true, links: true })
  assert.equal((await dashboard()).ownerId, accountId)
  await waitFor(async () => (await dashboard()).accounts[0]?.status === 'ok', 'fresh host restart')
  const again = await browser(await dashboard('/sign-in/private', { accountId }))
  assert.equal((await again.send(await again.consent('owner'))).status, 200)
  assert.equal((await dashboard()).accounts.length, 1)
  assert.equal((await dashboard()).ownerId, accountId, 'identify the sign-in owner after restart')
  const second = await dashboard('/sign-in/private', { provider: 'google' })
  const otherAccount = await browser(second)
  assert.equal((await otherAccount.send(await otherAccount.consent('web'))).status, 200)
  const { accountId: secondId } = await dashboard('/sign-in/status', { requestId: second.requestId })
  const pending = await browser(await dashboard('/sign-in/private', { accountId }))
  const receipt = await pending.consent('owner')
  await dashboard('/accounts/owner', { id: secondId }, 409)
  await dashboard('/accounts/owner', { id: secondId, previousId: accountId })
  assert.equal((await dashboard()).ownerId, secondId)
  await dashboard('/accounts/owner', { id: accountId, previousId: accountId }, 409)
  await dashboard('/accounts/owner', { id: accountId, previousId: secondId })
  assert.equal((await pending.send(receipt)).status, 409, 'changing owner cancels old links even after switching back')
  assert.equal((await dashboard()).accounts.length, 2)
  assert.deepEqual((await dashboard()).clients, [])
  await stop()
  env.GOOGLE_CLIENT_ID = native.GOOGLE_CLIENT_ID
  write('credentials/google-client-secret', 'mock-client-secret')
  await boot('private server starts after adding Desktop credentials')
  await waitFor(async () => (await dashboard()).accounts[0]?.status === 'ok', 'hosted grant after Desktop setup')
  assert.deepEqual((await dashboard()).routes, { native: true, private: true, links: true })
  await stop()
  env.GOOGLE_CLIENT_ID = 'different-client'
  await refuse('cannot replace the enrolled Desktop client')
  console.log('PASS private-only database accepts first Desktop client, rejects changing it')
  owner = undefined
  Object.assign(env, native)
  console.log('PASS clean private owner add, fresh sync, restart and reconnect without Desktop or reader, wrong opener and unpair blocked')
}

async function test() {
  for (const dir of ['r', 'd', 'c']) mkdirSync(path(dir))
  const { chmodSync } = await import('node:fs')
  chmodSync(path('r'), 0o750)
  await freshPrivate()
  control()
  write('c/google-client-secret', 'mock-client-secret')
  await refuse('missing key')
  for (const n of [31, 33]) {
    write('c/data-key', randomBytes(n))
    await refuse('wrong key length ' + n)
  }
  write('c/data-key', key)
  // The release package supports native.conf without a client override.
  if (existsSync(join(source, 'native.conf'))) {
    const native = { ...env }
    mkdirSync(path('bundled'))
    env.STATE_DIRECTORY = path('bundled')
    write('bundled/fake', '{}')
    delete env.GOOGLE_CLIENT_ID
    rmSync(path('c/google-client-secret'))
    await boot('package has a Desktop client')
    await stop()
    write('c/login', JSON.stringify({ name: settings.name }))
    await boot('name-only login keeps the bundled Desktop client')
    await stop()
    rmSync(path('c/login'))
    await boot('removing the optional name keeps the bundled Desktop client')
    await stop()
    Object.assign(env, native)
    write('c/google-client-secret', 'mock-client-secret')
    console.log('PASS native package restart with and without a name')
  }
  await firstOwner()
  await boot()
  assert.ok(!existsSync(path('r/private.sock')) && !existsSync(path('r/public.sock')))
  await stop()
  write('c/login', JSON.stringify({ ...settings, public: undefined }))
  await boot()
  assert.ok(existsSync(path('r/private.sock')) && !existsSync(path('r/public.sock')))
  await stop()
  console.log('PASS existing server boots unchanged and public sign-in stays off by default')
  write('c/login', JSON.stringify(settings))
  markers.push(machine, 'mock-web-secret')
  await boot()
  await refuse('exclusive lock')
  assert.deepEqual(
    ['r/agent.sock', 'r/agent-api.json', 'd/calendar.db', 'r/login.sock'].map(mode),
    [0o660, 0o640, 0o600, 0o600],
    'socket and file modes'
  )
  for (const route of ['/', '/page.js', '/page.css', '/oauth/google/callback?code=marker-test']) {
    const asset = await page(route)
    assert.equal(asset.status, 200)
    assert.equal(asset.headers['cache-control'], 'no-store')
    assert.match(asset.headers['content-security-policy'], /frame-ancestors 'none'/)
    assert.ok(!asset.data.includes('marker-test'))
  }
  console.log('PASS Linux startup, invalid keys, exclusive lock, private modes, callback headers')
  await dashboard('/state', undefined, 403)
  service.kill('SIGHUP')
  await waitFor(() => existsSync(path('r/pair-code')), 'pairing file')
  assert.equal(mode('r/pair-code'), 0o600)
  const code = read('r/pair-code').trim()
  markers.push(code)
  owner = (await dashboard('/pair', { code })).key
  markers.push(owner)
  await dashboard('/pair', { code }, 403)
  for (const [header, value] of [
    ['x-forwarded-host', 'other'],
    ['origin', undefined],
    ['origin', 'https://other.example.com'],
    ['host', 'other'],
    ['x-busy-peasy-owner', undefined],
    ['content-type', 'text/plain']
  ])
    assert.equal(
      (await page('/access', { access: 'read' }, { [header]: value })).status,
      403,
      'owner rejects ' + header
    )
  const extra = (await dashboard('/devices/code', {})).code
  const paired = await dashboard('/pair', { code: extra })
  const outstanding = await page('/devices/code', {}, { 'x-busy-peasy-owner': paired.key })
  await dashboard('/devices/remove', { id: (await dashboard()).devices[1].id })
  const unpairedCode = (await page('/pair', { code: outstanding.data.code })).status
  assert.equal((await page('/state', undefined, { 'x-busy-peasy-owner': paired.key })).status, 403)
  const late = (await dashboard('/devices/code', {})).code
  control({ offset: 601000 })
  await dashboard('/pair', { code: late }, 403)
  control()
  const blocked = (await dashboard('/devices/code', {})).code
  for (let i = 0; i < 5; i++) await dashboard('/pair', { code: 'wrong' }, 403)
  const afterFailedGuesses = await page('/pair', { code: blocked })
  if (afterFailedGuesses.status === 200)
    await dashboard('/devices/remove', { id: (await dashboard()).devices[1].id })
  console.log('PASS pair once, expiry, unpair, Host, forwarded headers, Origin, JSON and owner key')
  const nonce = randomBytes(32).toString('hex')
  const hello = await http('agent', '/api/v1/hello', { nonce })
  assert.equal(
    hello.data.result.proof,
    createHmac('sha256', registration).update(nonce).digest('hex')
  )
  assert.equal((await http('agent', '/v1/hello', { nonce }, { origin })).status, 403)
  assert.equal((await http('agent', '/v1/hello', { nonce }, { host: 'no' })).status, 403)
  const client = await register('Alpha')
  const token = client.token
  const agent = (method, params, status) => call(token, method, params, status)
  assert.equal((await agent('listAccounts', {}, 403)).code, 'waiting', 'pending client cannot read')
  await dashboard('/agents/level', { id: client.id, program: true, level: 'calendar' }, 409)
  await dashboard('/agents/level', { id: client.id, program: false, level: 'full' }, 409)
  await approve(client.id)
  assert.deepEqual((await agent('listAccounts')).result, [], 'approved read')
  for (const name of [
    'createEvent',
    'deleteEvent',
    'updateEvent',
    'respondEvent',
    'setCalendarVisible'
  ])
    await agent(name, {}, 403)
  for (const name of ['snapshot', 'screenshot', 'click', 'listReminders'])
    await agent(name, {}, 400)
  await agent('getFreeBusy', {}, 409)
  await agent('findFreeSlots', {}, 409)
  const program = await register('Program', true)
  const limited = (params, status) => call(program.token, 'listEvents', params, status, true)
  await limited(range(12, 13), 403)
  await approve(program.id, true)
  await call(program.token, 'listAccounts', {}, 403)
  await call(token, 'listEvents', range(12, 13), 403, true)
  await call(program.token, 'startSignIn', { provider: 'google' }, 403, true)
  await limited({ start: '2026-01-01', end: '2026-01-02' }, 400)
  await limited(range(0, 800), 400)
  assert.deepEqual((await limited(range(12, 13))).result, { events: [], incomplete: true })
  await dashboard('/access', { access: 'off' })
  await agent('listAccounts', {}, 403)
  await limited(range(12, 13), 403)
  await dashboard('/access', { access: 'read' })
  const denied = await register('Deny')
  await dashboard('/agents/level', { id: denied.id, program: false, level: 'off' })
  assert.equal((await call(denied.token, 'listAccounts', {}, 403)).code, 'denied')
  await dashboard('/agents/remove', { id: denied.id, program: false })
  await call(denied.token, 'listAccounts', {}, 401)
  const alias = await register('Alpha')
  assert.notEqual(alias.id, client.id)
  await call(alias.token, 'listAccounts', {}, 403)
  await call(registration, 'register', { name: 'PROGRAM' }, 429, true)
  const retry = await register('Deny')
  await call(retry.token, 'listAccounts', {}, 403)
  const third = await register('Third')
  await call(registration, 'register', { name: 'Fourth' }, 429)
  for (const id of [third.id, alias.id]) await dashboard('/agents/remove', { id, program: false })
  const examples = readFileSync(new URL('../../docs/linux-server.md', import.meta.url), 'utf8')
    .split('## HTTP from a private Bash terminal')[1]
    .split('```')
  const bash = (script) =>
    execFileSync(
      '/bin/bash',
      ['--noprofile', '--norc', '-euc', script.replaceAll('/run/busy-peasy', path('r'))],
      { env: { HOME: root, PATH: '/usr/bin:/bin' }, encoding: 'utf8' }
    )
  const curlId = bash(examples[1].slice(4)).trim()
  assert.match(curlId, /^[0-9a-f]{12}$/)
  await approve(curlId)
  const result = bash(examples[1].slice(4) + '\n' + examples[3].slice(4))
  assert.match(result, /"status":"waiting"/)
  assert.ok(!result.includes('"token"'))
  await dashboard('/agents/remove', { id: curlId, program: false })
  assert.equal((await dashboard()).requests.length, 0)
  console.log('PASS documented curl enrollment, private header file, list, add and status')
  console.log(
    'PASS approvals by ID and type, global Off, deny/remove/retry, agent vs program, no UI, scheduling or writes'
  )

  const rpc = connectMcp()
  assert.match((await rpc('initialize')).instructions, /Read-only Google/)
  const tools = (await rpc('tools/list')).tools.map((t) => t.name)
  assert.ok(
    tools.includes('startSignIn') &&
      tools.includes('listEvents') &&
      !tools.includes('click') &&
      !tools.includes('createEvent')
  )
  assert.match(await rpc('listEvents', range(12, 13), true), /waiting/)
  const folder = '.config/busy-peasy-server/agent-tokens'
  const idPath = folder + '/' + readdirSync(path(folder)).find((p) => p.endsWith('.id'))
  assert.equal(mode(idPath), 0o600)
  const publicId = read(idPath).trim()
  await approve(publicId)
  assert.equal(
    (await rpc('listEvents', range(12, 13))).warnings?.[0]?.code,
    'no-accounts',
    'MCP carries warnings'
  )
  write(idPath, 'incorrect')
  await rpc('listAccounts', {}, true)
  write(idPath, publicId)
  await links(agent, rpc)
  const add = { provider: 'google' }
  const expire = (await agent('startSignIn', add)).result
  control({ offset: 31 * 60_000 })
  assert.equal((await agent('getSignIn', { requestId: expire.requestId })).result.status, 'expired')
  control()
  const cancel = (await agent('startSignIn', add)).result
  assert.equal(
    (await agent('cancelSignIn', { requestId: cancel.requestId })).result.status,
    'cancelled'
  )
  const declined = callback(await dashboard('/sign-in', add))
  assert.equal((await submit({ ...declined, code: null }, 409)).code, 'consent_failed')
  const timed = await dashboard('/sign-in', add)
  control({ offset: 16 * 60_000 })
  await receive(callback(timed), 400)
  await dashboard('/sign-in/finish', callback(timed), 409)
  control()
  const login = await rpc('startSignIn', add)
  assert.equal(login.link, origin + '/')
  assert.equal((await rpc('addAccount', add)).requestId, login.requestId)
  assert.doesNotMatch(JSON.stringify(login), /nonce|verifier|accounts.google.com/)
  await agent('getSignIn', { requestId: login.requestId }, 404)
  const get = () => rpc('getSignIn', { requestId: login.requestId })
  const attempt = await startLogin(login.requestId)
  assert.equal((await get()).status, 'open')
  await dashboard('/sign-in', { requestId: login.requestId }, 409)
  const response = callback(attempt)
  const finish = { requestId: response.requestId, tab: response.tab, state: response.state }
  assert.equal(
    (await dashboard('/sign-in/finish', response, 409)).code,
    'stale_request',
    'finish requires loopback reply'
  )
  await receive({ ...response, state: 'wrong' }, 400)
  await receive(response)
  await assert.rejects(receive(response), /fetch failed/)
  await submit({ ...finish, tab: 'wrong' }, 409)
  await submit({ ...finish, state: 'wrong' }, 409)
  assert.equal((await submit(finish)).email, 'one@example.com')
  await submit(finish, 409)
  assert.deepEqual((await agent('listAccounts')).result, [], 'no save before confirm')
  control({ stall: 'one' })
  const confirm = ({ requestId, tab }, status) =>
    dashboard('/sign-in/confirm', { requestId, tab }, status)
  const saved = await confirm(finish)
  assert.equal(saved.status, 'done')
  assert.equal((await get()).accountId, saved.accountId)
  const accountId = saved.accountId
  const warnings = async () =>
    (await agent('listEvents', range(12, 13))).warnings?.map((w) => w.code)
  assert.ok((await warnings()).includes('never-synced'))
  const status = async (target, id = accountId) =>
    waitFor(
      async () => (await agent('listAccounts')).result.find((a) => a.id === id)?.status === target,
      target
    )
  await waitFor(
    () => existsSync(path('d/actions')) && read('d/actions').includes('stall'),
    'stalled request'
  )
  console.log(
    'PASS stdio MCP fresh home, ID file, sign-in isolation, state, tab, single use, explicit save and first-sync warning'
  )
  await stop()
  write('c/data-key', randomBytes(32))
  await refuse('replacement key')
  write('c/data-key', key)
  control()
  await boot()
  await status('ok')
  await rpc('getSignIn', { requestId: login.requestId }, true)
  await call(retry.token, 'listAccounts', {}, 401)
  assert.ok(read('d/actions').includes('renewed-rotated'), 'rotated refresh survives restart')
  assert.equal(await warnings(), undefined)
  const events = async (a, b) => (await agent('listEvents', range(a, b))).result
  assert.deepEqual(await events(12, 13), [], 'exact range excludes the 14:00 event')
  assert.deepEqual(await events(13, 14), [])
  assert.deepEqual(await events(15, 16), [])
  const meeting = (await events(14, 15))[0]
  assert.equal(meeting.title, 'marker-meeting')
  assert.ok(!('target' in meeting))
  assert.equal((await rpc('listEvents', range(14, 15)))[0].title, meeting.title)
  assert.deepEqual(await rpc('listEvents', range(12, 13)), [])
  assert.deepEqual((await limited(range(12, 13))).result, { events: [] })
  assert.equal((await limited(range(14, 15))).result.events[0].title, meeting.title)
  const tomorrow = new Date(day + 86400000).toISOString().slice(0, 10)
  const midnight = new Date(tomorrow + 'T00:00:00').getTime()
  const atMidnight = { start: midnight, end: midnight + hour }
  assert.equal((await agent('listEvents', atMidnight)).result[0].startDate, tomorrow)
  assert.equal((await limited(atMidnight)).result.events[0].start, midnight)
  assert.deepEqual(
    (await agent('listEvents', { start: midnight - hour, end: midnight })).result,
    []
  )
  assert.equal((await agent('listCalendars')).result[0].canEdit, false)
  await agent('listEvents', { start: '2026-02-31', end: '2026-03-05' }, 400)
  assert.ok((await agent('getEventDetails', { eventId: meeting.id })).result)
  assert.ok((await agent('searchEvents', { text: 'marker' })).result)
  assert.ok((await agent('listPeople', { accountId })).result.length)
  assert.equal(
    (await agent('listEvents', range(-4000, -3999))).warnings[0].code,
    'outside-sync-window'
  )
  assert.equal((await limited(range(-4000, -3999))).result.incomplete, true)
  await agent('listEvents', range(0, 24 * 431), 400)
  console.log(
    'PASS restart before sync, durable rotation, Google paging, exact timed and local all-day ranges, details, people and coverage'
  )
  control({ pages: true, many: true })
  await agent('syncNow')
  await status('ok')
  const bulk = { text: 'Bulk' }
  for (const matches of [
    (await agent('searchEvents', bulk)).result,
    await rpc('searchEvents', bulk)
  ]) {
    assert.equal(matches.events.length, 200)
    assert.equal(matches.more, true)
  }
  assert.equal((await rpc('listEvents', range(20, 21))).length, 201)
  assert.equal((await limited(range(20, 21))).result.events.length, 201)
  const tooMany = { text: 'b bu bul bulk 0 00 01 02 03 04 missing' }
  const overflow = (
    await http('agent', '/v1/searchEvents', tooMany, { authorization: 'Bearer ' + token })
  ).status
  control({ truncated: true })
  await agent('syncNow')
  await waitFor(
    async () => (await agent('listAccounts')).result[0].status !== 'syncing',
    'truncated page'
  )
  const truncated = (await agent('listAccounts')).result[0].status
  assert.deepEqual(
    { overflow, truncated },
    { overflow: 400, truncated: 'error' },
    'search and paging limits'
  )
  assert.ok((await rpc('listEvents', range(14, 15))).warnings.some((w) => w.code === 'sync-error'))
  assert.equal((await limited(range(14, 15))).result.incomplete, true)
  await rpc('searchEvents', tooMany, true)
  console.log(
    'PASS 201 events, 200 search matches with more, overlong search, empty first and incomplete last pages'
  )
  const ask = async () => (await agent('startSignIn', { accountId })).result
  const reconnect = async () => callback(await startLogin((await ask()).requestId))
  const boundary = (await events(-60 * 24 + 1, -60 * 24 + 2))[0]?.title
  control({ extra: true, slowPage: true })
  await agent('syncNow')
  await waitFor(() => read('d/actions').includes('slow-page'), 'first sync page')
  control({ extra: true, title: 'Updated' })
  await agent('syncNow')
  await status('ok')
  const queued = (await events(14, 15))[0].title
  assert.equal((await agent('listCalendars')).result.length, 2)
  const sharedId = (await events(14, 15)).find((event) => event.title === 'Shared').id
  const hasSharedGuest = async () =>
    (await agent('listPeople', { accountId })).result.some((p) => p.email === 'removed@example.com')
  assert.equal(await hasSharedGuest(), true)
  control({ replace: true })
  await agent('syncNow')
  await status('ok')
  const replacements = await events(14, 15)
  assert.ok(replacements.some((event) => event.title === 'Replacement'))
  const reused = replacements.some((event) => event.id === sharedId)
  const retained = await hasSharedGuest()
  for (let i = 0; i < 256; i++) {
    const { requestId } = await rpc('startSignIn', add)
    await rpc('cancelSignIn', { requestId })
  }
  const other = await http(
    'agent',
    '/v1/startSignIn',
    { accountId },
    { authorization: 'Bearer ' + token }
  )
  assert.deepEqual(
    { paired: afterFailedGuesses.status, other: other.status, reused, retained },
    { paired: 200, other: 200, reused: false, retained: false },
    'local pairing, fair sign-in, deleted event and guest'
  )
  assert.equal((await agent('getEventDetails', { eventId: sharedId }, 404)).code, 'event_not_found')
  assert.ok(
    (await agent('listPeople', { accountId })).result.some((p) => p.email === 'guest@example.com')
  )
  await agent('cancelSignIn', { requestId: other.data.result.requestId })
  console.log(
    'PASS pairing after guesses, second caller, deleted ID never reused, removed guest gone'
  )
  control()
  const missing = (await warnings())?.includes('calendar-unavailable')
  const badGrant = await reconnect()
  await submit(badGrant)
  control({ revoked: true })
  const rejected = await page('/sign-in/confirm', {
    requestId: badGrant.requestId,
    tab: badGrant.tab
  })
  await sleep(80)
  const kept = (await agent('listAccounts')).result[0].status
  assert.deepEqual(
    { unpairedCode, boundary, queued, missing, rejected: rejected.status, kept },
    {
      unpairedCode: 403,
      boundary: 'Boundary',
      queued: 'Updated',
      missing: true,
      rejected: 409,
      kept: 'ok'
    },
    'review regressions'
  )
  assert.equal((await limited(range(12, 13))).result.incomplete, true)
  const lost = (await dashboard()).missing[0]
  await dashboard('/calendars/forget', { id: lost.id })
  await dashboard('/calendars/forget', { id: lost.id }, 409)
  assert.equal(await warnings(), undefined)
  control({ extra: true })
  await agent('syncNow')
  await status('ok')
  control()
  await agent('syncNow')
  await status('ok')
  assert.equal((await dashboard()).missing.length, 1)
  control({ extra: true })
  await agent('syncNow')
  await status('ok')
  assert.equal((await dashboard()).missing.length, 0)
  control({ wrongRefresh: true })
  const changed = await reconnect()
  await submit(changed)
  assert.equal((await confirm(changed, 409)).code, 'renewal_failed', 'renewed subject must match')
  await status('ok')
  console.log(
    'PASS renewal before replacement, refreshed identity, window edge, lost and restored calendars, unpair invalidates code, queued sync'
  )
  control()
  const before = (await agent('listAccounts')).result
  const wrong = await reconnect()
  assert.equal((await ask()).requestId, wrong.requestId)
  assert.equal((await agent('startSignIn', add, 409)).code, 'sign_in_busy')
  const wrongInput = { ...wrong, code: JSON.stringify({ ...JSON.parse(wrong.code), sub: 'other' }) }
  assert.equal(
    (await submit(wrongInput, 409)).code,
    'wrong_account',
    'stable ID must match even with the same email'
  )
  await confirm(wrong, 409)
  assert.deepEqual((await agent('listAccounts')).result, before)
  assert.equal((await events(14, 15))[0].id, meeting.id)
  const duplicate = await dashboard('/sign-in', add)
  assert.equal((await submit(callback(duplicate), 409)).code, 'already_connected')
  for (const bad of [{ nonce: 'wrong' }, { aud: 'wrong' }, { email_verified: false }, { exp: 1 }]) {
    const attempt = await dashboard('/sign-in', add)
    await submit(callback(attempt, 'two', bad), 409)
  }
  control({ scope: 'openid email' })
  assert.equal((await submit(await reconnect(), 409)).code, 'wrong_permissions')
  control({ widerGrant: true })
  const broad = await reconnect()
  await submit(broad)
  assert.equal((await confirm(broad, 409)).code, 'renewal_failed', 'reject write scope on refresh')
  await status('ok')
  console.log('PASS added write scope on renewal rejected, original account still connected')
  control({ delayGrant: true })
  const cancelled = await reconnect()
  const lateResult = submit(cancelled, 409)
  await sleep(60)
  await dashboard('/sign-in/cancel', { requestId: cancelled.requestId })
  await lateResult
  control({ delayRefresh: true })
  const paused = await reconnect()
  await submit(paused)
  const lateSave = confirm(paused, 409)
  await waitFor(() => read('d/actions').includes('delayed-renewal'), 'delayed renewal')
  await dashboard('/access', { access: 'off' })
  assert.equal((await lateSave).code, 'stale_request')
  await dashboard('/access', { access: 'read' })
  assert.deepEqual((await agent('listAccounts')).result, before, 'revocation blocks pending save')
  await confirm(cancelled, 409)
  control()
  const right = await reconnect()
  await submit(right)
  control({ stall: 'one' })
  assert.equal((await confirm(right)).accountId, accountId)
  assert.ok(
    (await warnings())?.includes('sync-pending'),
    'recent previous sync does not confirm new grant'
  )
  assert.equal((await limited(range(14, 15))).result.incomplete, true, 'program partial flag')
  assert.equal((await rpc('listEvents', range(14, 15))).warnings[0].code, 'sync-pending')
  const second = await dashboard('/sign-in', add)
  await submit(callback(second, 'two'))
  const secondId = (await confirm(second)).accountId
  await status('ok', secondId)
  assert.ok((await warnings()).includes('sync-pending'))
  const marker = new DatabaseSync(path('d/calendar.db'))
  const secrets = marker.prepare('SELECT secret FROM accounts ORDER BY id').all()
  assert.equal(secrets.length, 2)
  marker.close()
  console.log(
    'PASS wrong account, duplicate add, bad identity and scope, late exchange, correct reconnect, fresh second account despite stall'
  )
  await stop()
  const swap = new DatabaseSync(path('d/calendar.db'))
  swap.prepare('UPDATE accounts SET secret=? WHERE id=?').run(secrets[1].secret, accountId)
  await refuse('swapped accounts')
  swap.prepare('UPDATE accounts SET secret=? WHERE id=?').run(secrets[0].secret, accountId)
  swap.close()
  await boot()
  assert.ok((await warnings()).includes('sync-pending'), 'restart requires a new sync')
  await status('ok', secondId)
  await dashboard('/accounts/remove', { id: accountId })
  assert.equal((await rpc('listAccounts')).length, 1)
  assert.equal(await warnings(), undefined)
  for (const options of [
    { empty: true },
    { failEvents: true },
    { noCursor: true },
    { repeatPage: true },
    { stall: 'two', shortDeadline: true }
  ]) {
    control(options)
    await agent('syncNow')
    await status('error', secondId)
    assert.ok((await warnings()).includes('sync-error'))
  }
  control()
  await agent('syncNow')
  await status('ok', secondId)
  control({ offset: 2 * hour, outage: true })
  assert.equal((await rpc('listEvents', range(14, 15))).warnings?.[0]?.code, 'stale')
  await agent('syncNow')
  await status('error', secondId)
  assert.equal((await warnings())[0], 'sync-error')
  control({ gone: true })
  await agent('syncNow')
  await status('ok', secondId)
  control({ revoked: true, offset: 2 * hour })
  await agent('syncNow')
  await status('needs-sign-in', secondId)
  assert.equal((await warnings())[0], 'needs-sign-in')
  assert.equal((await limited(range(14, 15))).result.incomplete, true)
  assert.equal((await rpc('listEvents', range(12, 13))).warnings[0].code, 'needs-sign-in')
  control()
  const request = await rpc('startSignIn', { accountId: secondId })
  const retryLogin = callback(await startLogin(request.requestId), 'two')
  await submit(retryLogin)
  await confirm(retryLogin)
  await status('ok', secondId)
  control({ unauthorized: true })
  await agent('syncNow')
  await status('needs-sign-in', secondId)
  control()
  const interrupted = (await agent('startSignIn', add)).result
  const interruptedReply = callback(await startLogin(interrupted.requestId))
  await stop()
  await boot()
  await assert.rejects(receive(interruptedReply), /fetch failed/)
  await agent('getSignIn', { requestId: interrupted.requestId }, 404)
  await dashboard('/sign-in/finish', interruptedReply, 409)
  const pending = (await agent('startSignIn', add)).result
  await dashboard('/agents/level', { id: client.id, program: false, level: 'off' })
  assert.ok(!(await dashboard()).requests.some((r) => r.requestId === pending.requestId))
  await dashboard('/agents/remove', { id: publicId, program: false })
  const count = (await dashboard()).clients.length
  assert.match(await rpc('listAccounts', {}, true), /unauthorized/)
  assert.equal((await dashboard()).clients.length, count)
  const throttle = await dashboard('/sign-in', add)
  await submit(callback(throttle, 'three'))
  control({ throttle: true })
  const throttled = (await confirm(throttle)).accountId
  await waitFor(
    async () => (await dashboard()).accounts.find((a) => a.id === throttled).status === 'error',
    'rate limit'
  )
  control()
  await dashboard('/accounts/remove', { id: throttled })
  assert.ok(!read('d/actions').includes('unexpected'))
  console.log(
    'PASS restart warnings, removal, stale cache, transient outage, 410, invalid grant, MCP reconnect and revocation without re-enrolment'
  )
  await stop()
  const db = new DatabaseSync(path('d/calendar.db'))
  const secret = Buffer.from(db.prepare('SELECT secret FROM accounts').get().secret)
  assert.equal(secret.subarray(0, 4).toString(), 'BPK1')
  assert.ok(!secret.includes('marker-'))
  secret[22] ^= 1
  db.prepare('UPDATE accounts SET secret=?').run(secret)
  db.close()
  await refuse('modified encrypted record')
  for (const marker of markers)
    assert.ok(!output.includes(marker), 'private marker in service or MCP log')
  console.log('PASS encrypted record authentication, sanitized output and graceful shutdown')
}

try {
  await test()
} finally {
  if (service?.exitCode === null && service.signalCode === null) {
    service.kill()
    await once(service, 'exit')
  }
  if (mcp) mcp.kill()
  rmSync(root, { force: true, recursive: true })
}
