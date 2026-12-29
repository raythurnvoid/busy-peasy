/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Run as a non-root Linux user. The build directory may be the unpacked release file.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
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
import { createConnection } from 'node:net'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { open, send, signIn } from './outlook-user.mjs'

process.env.TZ = 'America/New_York'
assert.equal(process.platform, 'linux')
assert.ok(process.getuid())
process.umask(0o077)
const source = resolve(process.argv[2] || 'dist/server')
const runtime = existsSync(join(source, 'bin/node')) ? join(source, 'bin/node') : process.execPath
const fake = fileURLToPath(new URL('./fake-google.mjs', import.meta.url))
const root = mkdtempSync(join(tmpdir(), 'b'))
const path = (file) => join(root, file)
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
  BUSY_PEASY_SERVER: '1'
}
const mode = (file) => statSync(path(file)).mode & 0o777
const read = (file) => readFileSync(path(file), 'utf8')
const write = (file, value) => writeFileSync(path(file), value, { mode: 0o600 })
const control = (options = {}) => write('d/fake', JSON.stringify(options))
let service
let output = ''
let registration
const clients = []
const key = randomBytes(32)
const markers = [
  'marker-',
  key.toString('hex'),
  'accounts.google.com',
  // Event titles and guests. The log may name an account, but never a guest.
  'guest',
  'removed@example.com',
  'Boundary',
  'All day',
  'Replacement',
  'Updated',
  'Bulk '
]
// What a login link holds.
function hide(args) {
  for (const name of ['state', 'nonce', 'code_challenge', 'redirect_uri'])
    markers.push(args.get(name))
}
let checked = 0
// The new log lines that start with one of these words. IDs, ports and times differ in every run.
async function logged(words, expected, label) {
  const ids = []
  const lines = () =>
    output
      .slice(checked, output.lastIndexOf('\n') + 1)
      .split('\n')
      .filter((line) => words.includes(line.split(' ')[0]))
      .map((line) =>
        line
          .replace(/^Login ([0-9a-f]{6}):/, (_, id) => {
            if (!ids.includes(id)) ids.push(id)
            return 'Login ' + 'ABCDEFGH'[ids.indexOf(id)] + ':'
          })
          .replace(/ [0-9a-f]{12}\b/, ' ID')
          .replace(/\([0-9a-f]{12}\)/, '(ID)')
          .replace(/port \d+/, 'port N')
          .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/, 'TIME')
          .replace(/in \d+\.\d s/, 'in N s')
          // Google's always lasts an hour.
          .replace(/token lasts (?!3600 )\d+ s/, 'token lasts N s')
      )
  for (let i = 0; i < 150 && lines().length < expected.length; i++) await sleep(30)
  assert.deepEqual(lines(), expected, label)
  checked = output.length
}
// Leaves out the lines up to now.
async function skipLog() {
  await sleep(50)
  checked = output.length
}
// The lines of a login that went well up to this step.
const ready = 'link ready on port N, open until TIME'
const renewed = 'trial renewal ok, token lasts 3600 s'
const loginLines = (id, ...steps) => steps.map((step) => 'Login ' + id + ': ' + step)
const matches = (email) => [
  'Google replied with a code',
  'code exchange ok, Google account ' + email + ', the email matches'
]
function start() {
  const child = spawn(runtime, ['--import', fake, join(source, 'server.mjs')], { env })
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
async function refuse(label, why) {
  const child = start()
  try {
    await waitFor(
      () => child.exitCode !== null || (!service && existsSync(path('r/agent-api.json'))),
      label
    )
    assert.equal(child.exitCode, 78, label)
    await waitFor(
      () => output.includes(' failed: ' + why + '. Check configuration'),
      label + ' in the log'
    )
  } finally {
    child.kill()
  }
}
async function boot(label = 'service starts without a display') {
  service = start()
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
  assert.ok(!existsSync(path('r/agent-api.json')))
}

function http(route, body, extra) {
  const headers = { host: 'localhost', 'content-type': 'application/json', ...extra }
  for (const name in headers) if (headers[name] === undefined) delete headers[name]
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: path('r/agent.sock'),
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
          resolve({ status: res.statusCode, data: JSON.parse(text) })
        )
      }
    )
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}
async function call(token, method, params = {}, status = 200, program = false) {
  const res = await http(
    (program ? '/api' : '') + '/v1/' + method,
    method === 'help' ? undefined : params,
    { authorization: 'Bearer ' + token }
  )
  assert.equal(res.status, status, method + ' returned ' + (res.data.code || res.status))
  return res.data
}
async function register(name, program = false) {
  const { result } = await call(registration, 'register', { name }, 200, program)
  markers.push(result.token)
  return result
}
const program = '~/.local/bin/busy-peasy'
const one = 'one@example.com'
const two = 'two@example.com'
// The client as an agent starts it. There is no terminal.
function run(args, input) {
  const child = spawn(runtime, [join(source, 'busy-peasy.mjs'), ...args], { env })
  let text = ''
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (data) => {
      text += data
    })
  child.stdin.end(input)
  return { text: () => text, ended: once(child, 'close').then(([code]) => ({ code, text })) }
}
const command = (...args) => run(args).ended
// The client as a person starts it, in a real terminal.
function typed(...args) {
  const line = [runtime, join(source, 'busy-peasy.mjs'), ...args].map((arg) => `'${arg}'`).join(' ')
  const child = spawn('script', ['-qec', line, '/dev/null'], {
    env: { ...env, PATH: process.env.PATH, TERM: 'xterm' }
  })
  const t = { text: '', ended: once(child, 'close').then(([code]) => code) }
  let raw = ''
  child.stdout.on('data', (data) => {
    raw += data
    t.text = stripVTControlCharacters(raw).replaceAll('\r', '')
  })
  t.asks = (count) => waitFor(() => t.text.split(/^.*> /m).length > count, 'prompt ' + count)
  t.types = (text) => child.stdin.write(text)
  return t
}
// A command of the user, straight to the service.
async function talk(request, ...answers) {
  const socket = createConnection(path('r/login.sock'))
  socket.write(JSON.stringify({ terminal: true, ...request }) + '\n')
  let text = ''
  for await (const line of createInterface({ input: socket })) {
    const message = JSON.parse(line)
    text += message.text
    if (message.ask) socket.write(answers.shift() + '\n')
  }
  return text
}
// An agent that may read.
async function reader() {
  const { token } = await register('Reader')
  await talk({ command: 'allow' }, 'a')
  return token
}
async function newLink(...email) {
  const { code, text } = await command('login', 'google', ...email)
  assert.equal(code, 0, text)
  return text.split('\n')[1]
}
function connectMcp(clientInfo = { name: 'Test' }, clientEnv = env) {
  const mcp = spawn(runtime, [join(source, 'busy-peasy.mjs'), 'mcp'], { env: clientEnv })
  clients.push(mcp)
  const open = new Map()
  createInterface({ input: mcp.stdout }).on('line', (line) => {
    const { id, result } = JSON.parse(line)
    open.get(id)(result)
  })
  mcp.stderr.on('data', (data) => {
    output += data
  })
  let last = 0
  return async (name, args = {}, error = false) => {
    const method = name === 'tools/list' || name === 'initialize' ? name : 'tools/call'
    const params =
      method === 'tools/call' ? { name, arguments: args } : { clientInfo }
    const id = ++last
    const answer = new Promise((resolve) => open.set(id, resolve))
    mcp.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    const result = await answer
    if (method !== 'tools/call') return result
    const text = result.content[0].text
    assert.equal(!!result.isError, error, 'MCP status for ' + name + ': ' + text)
    return error ? text : JSON.parse(text)
  }
}

const secret = (id) => {
  const db = new DatabaseSync(join(env.STATE_DIRECTORY, 'calendar.db'))
  const { secret } = db.prepare('SELECT secret FROM accounts WHERE id=?').get(id)
  db.close()
  return Buffer.from(secret).toString('hex')
}

// The address Google sends the browser to after the login.
function lastPage(link, sub, more) {
  const args = new URL(link).searchParams
  hide(args)
  const code = JSON.stringify({
    sub,
    email: sub + '@example.com',
    redirect: args.get('redirect_uri'),
    nonce: args.get('nonce'),
    challenge: args.get('code_challenge'),
    scopes: args.get('scope'),
    ...more
  })
  const reply = sub
    ? { code, scope: args.get('scope'), authuser: '0', prompt: 'consent' }
    : { error: 'access_denied' }
  return (
    args.get('redirect_uri') +
    '?' +
    new URLSearchParams({ state: args.get('state'), iss: 'https://accounts.google.com', ...reply })
  )
}

const savedLogin = (email) => ({ code: 0, text: `Connected ${email}. Your calendar is syncing in the background.\n` })

async function beforeSync(t, provider) {
  const code = await Promise.race([t.ended, sleep(3000, 'still waiting')])
  assert.equal(code, 0, provider + ' exits before the first sync is released')
  assert.ok(t.text.endsWith(savedLogin(one).text))
  assert.ok((await command('status')).text.includes(one + ' (' + provider + '): syncing now'))
}

async function googleChooser() {
  const saved = env.STATE_DIRECTORY
  mkdirSync(path('choose'))
  env.STATE_DIRECTORY = path('choose')
  const google = (options = {}) => write('choose/fake', JSON.stringify(options))
  write('choose/actions', '')
  google({ holdSync: true })
  await boot()
  const token = await reader()
  const accounts = async () => (await call(token, 'listAccounts')).result
  const t = typed('login', 'google')
  await t.asks(1)
  const link = t.text.match(/https:\S+/)[0]
  const args = new URL(link).searchParams
  assert.equal(args.get('redirect_uri'), 'http://127.0.0.1:47181/callback', 'Google uses the fixed SSH port')
  assert.ok(t.text.includes('ssh -N -L 47181:127.0.0.1:47181 user@server\n'))
  assert.equal(args.get('prompt'), 'select_account consent')
  assert.equal(args.has('login_hint'), false)
  const other = await command('login', 'google', two)
  const reply = lastPage(other.text.split('\n')[1], null)
  const { port } = new URL(reply)
  assert.notEqual(port, '47181', 'a second login gets a free port')
  assert.ok(other.text.includes(`ssh -N -L ${port}:127.0.0.1:${port} user@server\n`))
  assert.match(await (await fetch(reply)).text(), /Access was not allowed at Google/)
  t.types(lastPage(link, 'one') + '\r')
  await waitFor(() => read('choose/actions').includes('sync-blocked'), 'Google sync blocked')
  await beforeSync(t, 'Google')
  google()
  await waitFor(async () => (await accounts())[0]?.status === 'ok', 'Google sync after CLI exit')

  const work = 'user@company.example'
  const select = async (sub, more) =>
    run(['login', 'google', '-'], lastPage(await newLink(), sub, more)).ended
  assert.deepEqual(await select('work', { email: work }), savedLogin(work))
  const previous = secret(2)
  assert.deepEqual(await select('work', { email: work }), savedLogin(work))
  assert.notEqual(secret(2), previous, 'reconnected the selected Workspace account')
  const keep = [secret(1), secret(2)]
  for (const [sub, more, why] of [
    ['new', { bad: { email_verified: false } }, 'unverified email'],
    ['other', { email: work }, 'different Google subject'],
    ['work', { email: two }, 'same Google subject with another email']
  ]) assert.equal((await select(sub, more)).code, 1, why)
  const hint = await newLink(one)
  assert.equal(new URL(hint).searchParams.get('login_hint'), one)
  assert.equal(new URL(hint).searchParams.get('prompt'), 'consent')
  assert.equal((await command('login', 'google', one, lastPage(hint, 'two'))).code, 1, 'targeted mismatch')
  assert.ok(secret(1) === keep[0] && secret(2) === keep[1], 'both logins unchanged')
  assert.deepEqual(await command('login', 'google', one, lastPage(await newLink(one), 'one')), savedLogin(one))
  assert.deepEqual((await accounts()).map((a) => [a.id, a.email]), [[1, one], [2, work]])
  google({ holdRefresh: true })
  const pending = select('one')
  await waitFor(() => read('choose/actions').includes('renewal-blocked'), 'chooser renewing before save')
  assert.equal((await command('disconnect', one)).code, 0)
  google()
  const late = await pending
  assert.equal(late.code, 1, 'disconnect wins over a pending chooser')
  assert.match(late.text, /disconnected during sign-in/)
  assert.deepEqual((await accounts()).map((a) => a.email), [work])
  const next = lastPage(await newLink(), 'one')
  assert.equal((await command('disconnect', work)).code, 0)
  const empty = await command('login', 'google', '')
  assert.equal(empty.code, 1, 'an empty callback leaves the chooser open')
  assert.match(empty.text, /^Nothing was pasted\./)
  assert.deepEqual(await command('login', 'google', ' "' + next.slice(7) + '" '), savedLogin(one),
    'a wrapped callback for another account still works')
  assert.deepEqual((await accounts()).map((a) => a.email), [one], 'a new chooser can reconnect after disconnect')
  console.log('PASS disconnect during trial renewal, no late save, unrelated removal, empty and wrapped callbacks, fresh login')
  await stop()
  env.STATE_DIRECTORY = saved
  console.log('PASS Google chooser, Workspace, reconnect, verified identity, targeted mismatch, CLI exits before sync')
}

// busy-peasy login google EMAIL
async function emailLogins() {
  const saved = env.STATE_DIRECTORY
  mkdirSync(path('mail'))
  env.STATE_DIRECTORY = path('mail')
  const google = (options = {}) => write('mail/fake', JSON.stringify(options))
  google()
  await boot()
  const accounts = () => {
    const db = new DatabaseSync(path('mail/calendar.db'))
    const rows = db.prepare('SELECT id, email, status FROM accounts ORDER BY id').all()
    db.close()
    return rows.map((a) => '#' + a.id + ' ' + a.email + ' ' + a.status).join('\n')
  }
  const login = (email, address, input) =>
    run(['login', 'google', email, address].filter((arg) => arg !== undefined), input).ended
  const fails = async (args, text, label) =>
    assert.deepEqual(await login(...args), { code: 1, text }, label)
  const connected = async (email, address, label) =>
    assert.deepEqual(await login(email, address), savedLogin(email), label)
  const again = (email) => '\nNew link: ' + program + ' login google ' + email + '\n'

  const begun = (email, account = 'new account') => [
    'started with busy-peasy login, ' + account + ' ' + email,
    ready
  ]
  const saves = (email, id) => [...matches(email), renewed, 'saved account #' + id + ' ' + email]
  const synced = 'first sync ok in N s, partial, 3 changes'

  const first = await login('One@Example.com')
  const link = first.text.split('\n')[1]
  assert.deepEqual(
    first,
    {
      code: 0,
      text:
        'Open this link in any browser:\n' +
        link +
        '\nBrowser on another computer? If port 47181 is not forwarded, run this there in a second terminal:\n' +
        'ssh -N -L 47181:127.0.0.1:47181 user@server\n' +
        'If the last page does not load, copy its address. Then run this within ten minutes:\n' +
        program +
        " login google one@example.com '<address>'\n" +
        'Keep the address private. Use - in place of the address to read it from standard input.\n'
    },
    'the first command ends and shows the next one'
  )
  const args = new URL(link).searchParams
  assert.ok(
    link.startsWith('https://accounts.google.com/o/oauth2/v2/auth?'),
    'the link is the Google link'
  )
  assert.equal(args.get('login_hint'), one, 'Google gets the email')
  assert.equal(args.get('code_challenge_method'), 'S256')
  assert.match(args.get('redirect_uri'), /^http:\/\/127\.0\.0\.1:\d+\/callback$/)
  await connected(one, lastPage(link, 'one'), 'the second command adds the account')
  await assert.rejects(fetch(lastPage(link, 'one')), 'the callback works once')
  await fails(
    [one, lastPage(link, 'one')],
    'This address was already used, and the account is saved. An address works only once.\n',
    'one use'
  )
  await logged(
    ['Login'],
    loginLines(
      'A',
      ...begun(one),
      ...saves(one, 1),
      'first sync ok in N s, full, 3 events read',
      'address refused: used_address'
    ),
    'each step of the first login'
  )
  assert.equal(accounts(), '#1 one@example.com ok')

  const old = await newLink(one)
  const before = secret(1)
  const replacement = await newLink(one)
  assert.equal(new URL(lastPage(replacement, 'one')).port, '47181', 'a replacement reuses the fixed port')
  const stale =
    'This address belongs to another link. Open the newest link and sign in. If the last page does not load, copy its address and paste it into the terminal.'
  const oldPage = await fetch(lastPage(old, 'one'))
  assert.ok((await oldPage.text()).includes(`<p>${stale}</p>`), 'old tab explains when to paste')
  await connected(one, lastPage(replacement, 'one'), 'a saved email signs in again')
  assert.notEqual(secret(1), before)
  await logged(
    ['Login'],
    [
      ...loginLines(
        'A',
        ...begun(one, 'account #1'),
        'cancelled at browser sign-in: replaced by a newer login, and no valid reply arrived'
      ),
      ...loginLines('B', ...begun(one, 'account #1'), 'address refused: old_address. The login stays open', ...saves(one, 1), synced)
    ],
    'the log tells two logins apart'
  )
  assert.equal(accounts(), '#1 one@example.com ok', 'no second account')

  const saveNothing = async (email, address, text, label) => {
    const state = secret(1)
    await fails([email, address], text + again(email), label)
    assert.equal(secret(1), state)
    assert.equal(accounts(), '#1 one@example.com ok', label)
  }
  for (const [email, sub] of [
    [two, 'one'],
    [two, 'other'],
    [one, 'two']
  ]) {
    const text =
      'You logged in as ' +
      sub +
      '@example.com, but this command is for ' +
      email +
      '. Nothing was saved.'
    const address = lastPage(await newLink(email), sub)
    await saveNothing(email, address, text, 'the email decides')
    await saveNothing(email, address, text, 'the reason stays')
    await logged(
      ['Login'],
      loginLines(
        'A',
        ...begun(email, email === one ? 'account #1' : undefined),
        'Google replied with a code',
        'code exchange ok, Google account ' + sub + '@example.com, but this login is for ' + email,
        renewed,
        'failed at save: wrong_account',
        'address refused: the login has ended'
      ),
      'the log names both emails'
    )
  }
  await saveNothing(
    two,
    lastPage(await newLink(two), null),
    'Access was not allowed at Google. Nothing changed. Start again.',
    'consent refused'
  )
  const refused = (...lines) =>
    logged(['Login'], loginLines('A', ...begun(two), ...lines), lines.at(-1))
  await refused(
    'Google replied with an error',
    'failed at browser sign-in: consent_failed: access_denied'
  )
  await saveNothing(
    two,
    lastPage(await newLink(two), 'two', { scopes: args.get('scope').replace(/ \S+calendarlist.readonly/, '') }),
    'Not every calendar box was ticked at Google. Nothing changed. Start again and tick them all.',
    'one box not ticked'
  )
  await refused(
    'Google replied with a code',
    'failed at code exchange: wrong_permissions: a box at Google was not ticked: calendar.calendarlist.readonly'
  )
  const late = lastPage(await newLink(two), 'two')
  google({ offset: 10 * 60_000 })
  await saveNothing(
    two,
    late,
    'This sign-in has ended. Links last ten minutes. Start again for a new one.',
    'expired'
  )
  await fails(
    [two, 'I logged in'],
    'This sign-in has ended. Links last ten minutes. Start again for a new one.' + again(two)
  )
  await refused(
    'expired at browser sign-in: no valid reply arrived',
    'address refused: the login has ended'
  )
  google()
  google({ revoked: true })
  await saveNothing(
    two,
    lastPage(await newLink(two), 'two'),
    'Google did not finish the sign-in. Nothing changed. Start again.',
    'the trial renewal must work'
  )
  await refused(...matches(two), 'failed at trial renewal: HTTP 400 invalid_grant')
  google()
  await saveNothing(
    'new@example.com',
    late,
    'No sign-in is open for new@example.com.',
    'nothing open'
  )
  await fails(
    ['name@example'],
    'This is not an email address. Use: ' + program + ' login google\n'
  )
  for (const args of [[one + "'" + late], [one + late, late]])
    await fails(
      args,
      'This is not an email address. Use: ' + program + ' login google\n',
      'no space'
    )
  await fails([late + one], 'No sign-in is open for Google.\nNew link: ' + program + ' login google\n')
  await logged(
    ['Login'],
    [
      'Login for new@example.com: address refused, no login is open',
      ...Array(3).fill('Login refused: invalid_email'),
      'Login for Google: address refused, no login is open'
    ],
    'refused before a login starts'
  )

  // Two commands can return before the first calendar read has finished.
  google({ stall: 'one' })
  const slow = login(one, lastPage(await newLink(one), 'one'))
  await waitFor(() => read('mail/actions').includes('stall'), 'first login is syncing')
  assert.deepEqual(await slow, savedLogin(one), 'the first command only confirms the save')
  google()
  await connected(one, lastPage(await newLink(one), 'one'), 'the later login saved')
  await logged(
    ['Login'],
    [
      ...loginLines('A', ...begun(one, 'account #1'), ...saves(one, 1)),
      ...loginLines('B', ...begun(one, 'account #1'), ...saves(one, 1)),
      ...loginLines('A', 'first sync stopped: account_changed: replaced'),
      ...loginLines('B', synced)
    ],
    'a newer login stops the first sync of the older one'
  )

  const actions = (label) => read('mail/actions').split(label).length - 1
  for (const replace of [false, true]) {
    const state = secret(1)
    google({ holdRefresh: true })
    const code = lastPage(await newLink(one), 'one')
    const count = actions('renewal-blocked')
    const finishing = login(one, code)
    await waitFor(() => actions('renewal-blocked') > count, 'trial renewal started')
    if (replace) await newLink(one)
    google(replace ? {} : { offset: 10 * 60_000 })
    const text = replace
      ? 'A newer command made a new link. Use that one.\n'
      : 'This sign-in has ended. Links last ten minutes. Start again for a new one.' + again(one)
    assert.deepEqual(await finishing, { code: 1, text }, 'late renewal must stop before saving')
    assert.equal(secret(1), state)
    google()
    const steps = loginLines('A', ...begun(one, 'account #1'), ...matches(one))
    if (replace)
      steps.push(
        ...loginLines('A', 'cancelled at trial renewal: replaced by a newer login'),
        ...loginLines('B', ...begun(one, 'account #1'))
      )
    else steps.push(...loginLines('A', 'expired at trial renewal'))
    await logged(['Login'], steps, 'the log says at which step it ended')
  }

  google({ delayGrant: true })
  const race = lastPage(await newLink(one), 'one')
  const firstReply = login(one, race)
  await waitFor(() => read('mail/actions').includes('delayed-grant'), 'first exchange started')
  await fails([one, race], 'This sign-in is being finished right now.\n', 'concurrent paste')
  assert.equal((await firstReply).code, 0)
  assert.equal(actions('delayed-grant'), 1, 'only one exchange')
  google()
  assert.deepEqual(
    await login(one, '-', lastPage(await newLink(one), 'one') + '\n'),
    savedLogin(one),
    'private input finishes the login'
  )
  await logged(
    ['Login'],
    [
      ...loginLines(
        'A',
        'cancelled at browser sign-in: replaced by a newer login, and no valid reply arrived'
      ),
      ...loginLines('B', ...begun(one, 'account #1'), 'Google replied with a code'),
      ...loginLines('B', 'address refused: busy_address. The login stays open'),
      ...loginLines('B', ...saves(one, 1).slice(1), synced),
      ...loginLines('C', ...begun(one, 'account #1'), ...saves(one, 1), synced)
    ],
    'two pastes at the same time'
  )

  // Wrong pastes. The sign-in stays open for the right one.
  const next = await newLink(two)
  const address = lastPage(next, 'two')
  const cut = 'This address is not complete. Copy the whole address of the last page and try again.'
  const wrong = [
    ['', 'Nothing was pasted. Copy the address of the last page and try again.'],
    [
      next,
      'This is still a Google page. Finish the login there. The address of the last page starts with http://127.0.0.1. Copy that one and try again.'
    ],
    [
      'I logged in',
      'This is not the address of the last page. That one starts with http://127.0.0.1. Copy it and try again.'
    ],
    [address.split('&')[0], cut, ' Put it in single quotes.'],
    [lastPage(old, 'two'), stale],
    [
      address.slice(0, address.indexOf('code=') + 30),
      'Google did not accept this address. Check that you copied all of it from the last page and try again.'
    ]
  ]
  for (const [paste, text, more = ''] of wrong)
    await fails([two, paste], text + more + '\n', 'wrong paste')
  for (const suffix of ['&error=access_denied', '&code=second', '&state=second'])
    await fails([two, address + suffix], cut + ' Put it in single quotes.\n', 'ambiguous reply')
  await fails([two, address.replace('/callback', '/other')], stale + '\n', 'wrong callback')
  await fails([two, address.replace('state=', 'state=wrong')], stale + '\n', 'wrong state')
  const spoiled = ' "' + address.slice(7).replace(/(.{90})/g, '$1 \n') + '"\n'
  await connected(two, spoiled, 'quotes, spaces, line breaks and no http://')
  const kept = [
    'empty',
    'google',
    'other',
    'cut',
    'old',
    '',
    'cut',
    'cut',
    'cut',
    'old',
    'old'
  ].flatMap((name) =>
    name
      ? ['address refused: ' + name + '_address. The login stays open']
      : [
          'Google replied with a code',
          'code exchange failed: HTTP 400 invalid_grant. The login stays open'
        ]
  )
  await logged(
    ['Login'],
    loginLines(
      'A',
      ...begun(two),
      ...kept,
      ...saves(two, 2),
      'first sync ok in N s, full, 3 events read'
    ),
    'the reason of each wrong paste'
  )

  // A browser on this computer needs no paste.
  const local = await newLink(two)
  const partial = lastPage(local, 'two').split('&')[0]
  for (const suffix of ['', '&code=', '&error='])
    assert.ok(
      (await (await fetch(partial + suffix)).text()).includes(cut),
      'an incomplete local reply keeps the login open'
    )
  const reply = await fetch(lastPage(local, 'two'))
  assert.match(await reply.text(), /Your calendar is syncing in the background/, 'the callback finishes the sign-in')
  await fails(
    [two, lastPage(local, 'two')],
    'This address was already used, and the account is saved. An address works only once.\n',
    'the first reply wins'
  )
  const bad = await (await fetch(lastPage(await newLink(two), 'one'))).text()
  assert.match(
    bad,
    /You logged in as one@example\.com, but this command is for two@example\.com\./,
    'the page says the reason'
  )
  const stays = 'address refused: cut_address. The login stays open'
  await logged(
    ['Login'],
    [
      ...loginLines(
        'A',
        ...begun(two, 'account #2'),
        stays,
        stays,
        stays,
        ...saves(two, 2),
        synced
      ),
      ...loginLines('A', 'address refused: used_address'),
      ...loginLines('B', ...begun(two, 'account #2'), 'Google replied with a code'),
      ...loginLines(
        'B',
        'code exchange ok, Google account one@example.com, but this login is for two@example.com'
      ),
      ...loginLines('B', renewed, 'failed at save: wrong_account')
    ],
    'a browser on the server'
  )

  google({ failEvents: true })
  await connected(two, lastPage(await newLink(two), 'two'), 'no false sync')
  await waitFor(() => accounts().includes(two + ' error'), 'first sync failed')
  assert.match((await command('status')).text, /two@example\.com \(Google\): the last sync failed/)
  await logged(
    ['Login', 'Calendar'],
    [
      ...loginLines('A', ...begun(two, 'account #2'), ...saves(two, 2)),
      'Calendar #2: not read: Google 500 INTERNAL. The other calendars go on',
      'Login A: first sync failed: provider_error: Google 500 INTERNAL. Next try in two minutes'
    ],
    'the reason of a failed first sync'
  )
  google({ unauthorized: true })
  await connected(two, lastPage(await newLink(two), 'two'), 'saved before Google refused sync')
  await waitFor(() => accounts().includes(two + ' needs-sign-in'), 'Google refused sync')
  assert.ok((await command('status')).text.includes('THE LOGIN HAS ENDED. Run: ' + program + ' login google ' + two))
  google()
  await logged(
    ['Login', 'Renewal', 'Account'],
    [
      ...loginLines('A', ...begun(two, 'account #2'), ...saves(two, 2)),
      'Renewal two@example.com: Google refused the current token. Asking for a new one',
      'Renewal two@example.com: ok, token lasts 3600 s',
      'Account #2 two@example.com: must sign in again: Google token rejected',
      'Login A: first sync failed: needs-sign-in: Google token rejected. Next try after a new sign-in'
    ],
    'a new account that must sign in again'
  )

  // In a terminal the prompt waits for the paste.
  let t = typed('login', 'google', 'three@example.com')
  await t.asks(1)
  const asked = t.text.match(/https:\S+/)[0]
  assert.ok(t.text.includes('If the last page does not load, copy its address and paste it here:\n'))
  for (const [i, [paste, text]] of wrong.entries()) {
    t.types(
      (i === 4
        ? lastPage(old, 'two')
        : i === 5
          ? lastPage(asked, 'three').split('%22')[0]
          : paste) + '\r'
    )
    await waitFor(() => t.text.includes(text), text)
    await t.asks(i + 2)
  }
  const long = lastPage(asked, 'three', { filler: 'x'.repeat(4500) })
  // Three pasted lines. The person presses Enter later.
  t.types(long.slice(0, 100) + '\r' + long.slice(100, 2000) + '\r' + long.slice(2000))
  await sleep(500)
  t.types('\r')
  await waitFor(
    () => t.text.includes('Connected three@example.com.'),
    'a long address in a real terminal'
  )
  assert.equal(await t.ended, 0, t.text.slice(-300))
  assert.ok(
    t.text.endsWith('\n' + savedLogin('three@example.com').text),
    'a long address in a real terminal'
  )

  t = typed('login', 'google', 'three@example.com')
  await t.asks(1)
  const callback = lastPage(t.text.match(/https:\S+/)[0], 'three')
  assert.equal(new URL(callback).port, '47181')
  assert.match(await (await fetch(callback)).text(), /Account connected/)
  assert.equal(await t.ended, 0)
  assert.ok(
    t.text.endsWith('> \n' + savedLogin('three@example.com').text),
    'a local browser ends the prompt'
  )

  t = typed('login', 'google', 'three@example.com')
  await t.asks(1)
  const open = lastPage(t.text.match(/https:\S+/)[0], 'three')
  t.types('\x03')
  assert.equal(await t.ended, 130, 'Ctrl+C')
  assert.ok(
    t.text.endsWith(
      'If the link is unused, finish within ten minutes of starting:\n' +
        program +
        " login google three@example.com '<address>'\n"
    )
  )
  await connected('three@example.com', open, 'a second command finishes a stopped one')

  // Removing one account must leave the other sign-in open.
  const pending = lastPage(await newLink(one), 'one')
  assert.deepEqual(await command('disconnect', 'Three@example.com'), {
    code: 0,
    text: 'Disconnected three@example.com (Google). Its calendars and login are deleted here.\n'
  })
  await connected(one, pending, 'removing another account keeps this login open')
  await fails(
    ['three@example.com', open],
    'No sign-in is open for three@example.com.' + again('three@example.com'),
    'removed account'
  )
  google({ offset: 21 * 60_000 })
  // The service looks every ten seconds.
  await sleep(10_500)
  await fails(
    [one, pending],
    'No sign-in is open for one@example.com.' + again(one),
    'old login results are forgotten'
  )
  google({ stall: 'one' })
  const stalls = actions('stall')
  const syncing = login(one, lastPage(await newLink(one), 'one'))
  await waitFor(() => actions('stall') > stalls, 'first sync started')
  assert.deepEqual(await syncing, savedLogin(one))
  await command('disconnect', one)
  await waitFor(
    () => /Login \w+: first sync stopped: account_changed: removed\n/.test(output),
    'the removal in the log'
  )
  google()
  assert.deepEqual(
    await command('disconnect', one),
    { code: 1, text: 'one@example.com is not connected.\n' },
    'only a saved account'
  )

  // The service restarts while a login is open.
  google({ noPort: true })
  await fails(
    [one],
    'The server could not start the sign-in. Try again.\n',
    'no free port for the reply of Google'
  )
  google()
  await skipLog()
  const cutOff = lastPage(await newLink(one), 'one')
  google({ networkDown: true })
  await fails(
    [one, cutOff],
    'Google did not finish the sign-in. Nothing changed. Start again.' + again(one),
    'no network'
  )
  google()
  // Google never sees these codes, so the fake does not note them.
  const unseen = lastPage(await newLink(one), 'one')
  for (const address of [cutOff, unseen]) markers.push(new URL(address).searchParams.get('code'))
  const { version } = JSON.parse(read('r/agent-api.json'))
  await stop()
  await boot()
  await fails([one, unseen], 'No sign-in is open for one@example.com.' + again(one))
  await logged(
    ['Login', 'Service'],
    [
      ...loginLines(
        'A',
        ...begun(one),
        'Google replied with a code',
        'failed at code exchange: fetch failed: ECONNREFUSED'
      ),
      ...loginLines(
        'B',
        ...begun(one),
        'cancelled at browser sign-in: the service stopped, and no valid reply arrived'
      ),
      'Service stopped ' + version,
      'Service ready ' + version + ', accounts: 1',
      'Login for ' + one + ': address refused, no login is open'
    ],
    'no network, and a restart ends the open login'
  )
  await stop()
  await fails(
    [one],
    'Busy Peasy is not running. Start it: XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user restart busy-peasy\n' +
      'If that fails, run the install command again. If it stops again, see the reason: journalctl --user -u busy-peasy -n 20\n',
    'the service is off'
  )
  env.STATE_DIRECTORY = saved
  console.log(
    'PASS login with an email: two commands, a terminal paste, a local browser, reconnect, every refusal and wrong paste'
  )
}

// busy-peasy login outlook, with the real browser against a fake Microsoft.
async function outlookLogins() {
  const saved = env.STATE_DIRECTORY
  mkdirSync(path('outlook'))
  env.STATE_DIRECTORY = path('outlook')
  const microsoft = (options = {}) => write('outlook/fake', JSON.stringify(options))
  microsoft()
  write('outlook/actions', '')
  write('outlook/secrets', 'marker-outlook\n')
  writeFileSync(path('outlook/tailscale'), '#!/bin/sh\ncat "$STATE_DIRECTORY/dns"\n', { mode: 0o700 })
  env.PATH = path('outlook') + ':/usr/bin:/bin'
  await boot()
  delete env.PATH
  const token = await reader()
  await skipLog()
  const reads = () => read('outlook/actions').split('\n').filter(Boolean)
  const accounts = async () => (await call(token, 'listAccounts')).result
  const begin = async (command, text) => {
    // The first one downloads the browser. That can take minutes on a slow line.
    for (let i = 0; i < 3000 && !/stops the sign-in|\nNew link/.test(text()); i++) await sleep(100)
    const link = text().match(/http:\/\/\S+#[0-9a-f]{64}/)?.[0]
    assert.ok(link, 'the command prints a link: ' + text())
    markers.push(new URL(link).hash.slice(1))
    return Object.assign(command, { link })
  }
  const login = async (email, answer = '', saved = false) => {
    const t = typed('login', 'outlook', ...(email ? [email] : []))
    await t.asks(1)
    if (saved) assert.ok(t.text.startsWith('Fill in ' + one + '?'), 'offer the remembered email')
    else assert.match(t.text, /^Remember the email/)
    t.types(answer + '\n')
    return begin(t, () => t.text)
  }
  const again = program + ' login outlook'
  const link = 'link ready on port N on 127.0.0.1, open for ten minutes'
  const microsoftPage = [
    'the page was opened',
    'the browser shows outlook.cloud.microsoft',
    'the browser shows login.microsoftonline.com'
  ]
  const signedIn = (email, match = '') => [
    ...microsoftPage,
    'the browser shows outlook.cloud.microsoft',
    'Microsoft account ' + email + match + ', token lasts N s'
  ]
  const began = (email) => 'started with busy-peasy login outlook' + (email ? ', account ' + email : '')
  const done = 'You are signed in. The server reads the calendar now. You can close this tab.'
  const last = async (t) => ({ code: await t.ended, text: t.text.split('stops the sign-in.\n')[1] })
  const state = async () => (await command('status')).text

  // As an agent runs it. The command ends, and the user signs in later.
  const agent = run(['login', 'outlook'])
  const { link: address } = await begin(agent, agent.text)
  assert.deepEqual(
    await agent.ended,
    {
      code: 0,
      text:
        'Getting the browser (132 MB).\nOpen this link in your browser:\n' +
        address +
        '\nIs the browser on another computer? Run this there first, in a second terminal, with your own login:\n' +
        'ssh -N -L 47180:127.0.0.1:47180 user@server\n' +
        'It works once, in one tab, for ten minutes. Cancel on the page stops the sign-in. To see the result, run: ' +
        program +
        ' status\n'
    },
    'the command prints the link and ends'
  )
  assert.match(address, /^http:\/\/127\.0\.0\.1:47180\/#/)
  assert.match(
    await state(),
    /\n {2}Outlook sign-in: open until \d+ \w+, \d\d:\d\d\n/,
    'the link lives after the command'
  )
  assert.equal(await signIn(address, one), done, 'the link lives after the command')
  await waitFor(async () => (await accounts())[0]?.status === 'ok', 'the new account is read at Outlook')
  assert.match(await state(), /\n {2}one@example\.com \(Outlook\): synced \d+ \w+, \d\d:\d\d\n\nAgents\n/)
  await logged(
    ['Login'],
    loginLines(
      'A',
      began(),
      link,
      ...signedIn(one),
      'saved account #1 ' + one,
      'first sync ok in N s, full, 3 events read'
    ),
    'each step of the login'
  )
  assert.deepEqual(
    (await accounts()).map((a) => [a.id, a.provider, a.email, a.status]),
    [[1, 'outlook', one, 'ok']]
  )
  const today = { start: new Date(day).toISOString(), end: new Date(day + 2 * 86400000).toISOString() }
  const events = (await call(token, 'listEvents', today)).result
  assert.deepEqual(events.map((e) => e.title).sort(), ['marker-daily', 'marker-outlook ' + one])
  const series = events.find((e) => e.title === 'marker-daily')
  const { repeat } = (await call(token, 'getSeries', { eventId: series.id })).result
  assert.equal(repeat.freq, 'daily', 'the repeat rule')
  const calendars = async () => (await call(token, 'listCalendars')).result.map((c) => c.id)
  const before = { calendars: await calendars(), secret: secret(1) }

  // The page belongs to one tab. An address in the command is the only one that may sign in.
  let running = await login(one)
  const { origin, hash } = new URL(running.link)
  const html = await (await fetch(origin)).text()
  assert.match(html, /<h1>Busy Peasy · Outlook on [\w.-]+<\/h1>/)
  assert.match(html, /id="host" aria-live="polite"/)
  assert.match(html, /id="note" role="status"/)
  const tab = await open(running.link)
  const second = await send(origin, '/open', { secret: hash.slice(1) })
  assert.equal(second.status, 409, 'a second tab')
  assert.equal((await send(origin, '/input', [], 'wrong')).status, 403, 'keys from another tab')
  await tab.post('/cancel', {})
  assert.match(await state(), /\n {2}Outlook sign-in: The sign-in was cancelled on the page\. Nothing was saved\.\n/)
  assert.deepEqual(await last(running), {
    code: 1,
    text: 'The sign-in was cancelled on the page. Nothing was saved.\nNew link: ' + again + ' ' + one + '\n'
  })
  running = await login(one)
  assert.match(
    await signIn(running.link, two, true),
    /^You signed in as two@example.com/,
    'another account than in the command is refused'
  )
  assert.deepEqual(
    await last(running),
    {
      code: 1,
      text:
        'You signed in as two@example.com, but this command is for one@example.com. Nothing was saved.\nNew link: ' +
        again + ' ' + one + '\n'
    },
    'the command names both accounts'
  )
  assert.equal(secret(1), before.secret, 'nothing was saved')
  assert.equal((await accounts()).length, 1)
  microsoft({ holdSync: true })
  running = await login(one, 'y')
  assert.equal(await signIn(running.link), done, 'the target email is filled without typing')
  await waitFor(() => reads().includes('sync-blocked'), 'Outlook sync blocked')
  await beforeSync(running, 'Outlook')
  microsoft()
  await waitFor(async () => (await accounts())[0].status === 'ok', 'Outlook sync after CLI exit')
  assert.notEqual(secret(1), before.secret)
  assert.deepEqual(await calendars(), before.calendars, 'a known account keeps its calendars')
  await logged(
    ['Login'],
    [
      ...loginLines(
        'A',
        began(one),
        link,
        ...microsoftPage,
        'the page refused a second tab',
        'cancelled: on the page'
      ),
      ...loginLines(
        'B',
        began(one),
        link,
        ...signedIn(two, ', but this login is for ' + one),
        'failed: wrong_account'
      ),
      ...loginLines(
        'C',
        began(one),
        link,
        ...signedIn(one, ', the email matches'),
        'saved account #1 ' + one,
        'first sync ok in N s, partial, 0 changes'
      )
    ],
    'the page and the accounts'
  )

  running = await login(undefined, '', true)
  assert.equal(await signIn(running.link), done, 'Enter fills the remembered email')
  assert.deepEqual(await last(running), savedLogin(one))
  await waitFor(async () => (await accounts())[0].status === 'ok', 'remembered account sync')
  const namedAgent = typed('--agent=Reader', 'login', 'outlook')
  await waitFor(() => namedAgent.text.includes('stops the sign-in'), 'no email prompt for a named agent')
  assert.equal(await namedAgent.ended, 0)
  assert.ok(namedAgent.text.startsWith('Open this link'))
  const other = await login(undefined, 'n', true)
  await (await open(other.link)).post('/cancel', {})
  assert.ok((await last(other)).text.endsWith('New link: ' + again + '\n'), 'another account has no target')
  await skipLog()

  // Ctrl+C, then a login that a newer one replaces, then the page in Tailscale.
  microsoft({ tailscale: '127.0.0.2' })
  running = await login(two)
  assert.match(running.link, /^http:\/\/127\.0\.0\.2:47180\/#/)
  running.types('\x03')
  assert.equal(await running.ended, 130)
  microsoft()
  running = await login(undefined, 'f', true)
  write('outlook/dns', '{"CurrentTailnet":{"MagicDNSEnabled":true},"Self":{"DNSName":"localhost."}}')
  microsoft({ tailscale: '127.0.0.1' })
  const newer = await login()
  assert.equal(await running.ended, 1, 'a newer login replaces this one')
  assert.equal(new URL(newer.link).origin, 'http://localhost:47180', 'MagicDNS hostname')
  assert.match(newer.text, /^Open this link in the browser on one of your devices in Tailscale:\n/m)
  const named = new URL(newer.link).origin
  assert.equal((await fetch(origin)).status, 403, 'wrong host')
  assert.equal((await fetch(named, { method: 'POST', headers: { origin } })).status, 403, 'wrong origin')
  assert.equal((await send(named, '/open', { secret: hash.slice(1) })).status, 403)
  await signIn(newer.link, two)
  assert.deepEqual(await last(newer), savedLogin(two))
  await logged(
    ['Login'],
    [
      ...loginLines('A', began(two), link.replace('on 127.0.0.1', 'in Tailscale'), 'cancelled: the command stopped'),
      ...loginLines('B', began(), link),
      ...loginLines('C', began()),
      ...loginLines('B', 'cancelled: replaced by a newer login'),
      ...loginLines(
        'C',
        link.replace('on 127.0.0.1', 'in Tailscale'),
        'the page refused another host name',
        'the page refused another website',
        'the page refused a wrong link',
        ...signedIn(two),
        'saved account #2 ' + two,
        'first sync ok in N s, full, 3 events read'
      )
    ],
    'only the newest login stays'
  )
  const removed = await command('disconnect', two)
  assert.equal(removed.code, 0, removed.text)

  // Renewal. The service has only the saved cookies, and nobody signs in.
  const renewal = async (lines, label) => {
    const from = checked
    for (let i = 0; i < 200 && !/^Sync .*: (ok|failed)/m.test(output.slice(from)); i++) await sleep(100)
    assert.deepEqual((await accounts()).map((a) => a.status), ['ok'], label)
    await logged(['Renewal'], lines, label)
  }
  const fresh = 'Renewal ' + one + ': ok, token lasts N s'
  microsoft({ tokenLife: 400 })
  await stop()
  await skipLog()
  await boot()
  await renewal([fresh], 'renewal from the saved cookies after a restart')
  microsoft({ tokenLife: 400, offset: 401_000 })
  let count = reads().length
  await call(token, 'syncNow')
  await renewal([fresh], 'renewal after the token ended')
  assert.ok(!reads().slice(count).includes('outlook-refused'), 'an ended token is not used')
  await stop()
  microsoft({ tokenLife: 400, offset: 900_000 })
  await skipLog()
  await boot()
  await renewal([fresh], 'renewal after the token ended while the service was off')
  microsoft({ tokenLife: 400, offset: 900_000, refuse: true })
  await call(token, 'syncNow')
  await renewal(
    ['Renewal ' + one + ': Outlook refused the current token. Asking for a new one', fresh],
    'renewal after Outlook refused a token before its end'
  )

  // The same address at Google is another account.
  microsoft()
  const connected = await command('login', 'google', lastPage(await newLink(), 'one'))
  assert.deepEqual(connected, savedLogin(one), 'the same address at Google')
  await waitFor(async () => (await accounts())[1]?.status === 'ok', 'Google sync beside Outlook')
  assert.deepEqual(
    (await accounts()).map((a) => [a.id, a.provider, a.email, a.status]),
    [[1, 'outlook', one, 'ok'], [3, 'google', one, 'ok']],
    'two accounts with one address'
  )

  microsoft({ writes: true })
  const claude = connectMcp({ name: 'claude-code', title: 'Claude Code' })
  const codex = connectMcp({ name: 'codex-mcp-client', title: 'Codex' })
  await claude('initialize')
  await codex('initialize')
  assert.equal(await claude('listAccounts', {}, true), told('Claude Code'))
  assert.equal(await codex('listAccounts', {}, true), told('Codex'))
  await talk({ command: 'allow' }, 'f', 'c')
  assert.match(await codex('listAccounts', {}, true), /did not allow "Codex"/)
  await talk({ command: 'allow', name: 'Codex' }, 'a')
  await stop()
  await boot()
  await waitFor(async () => !(await call(token, 'listAccounts')).warnings, 'both accounts synced')
  assert.match(await state(), /Claude Code: can read and change events\n {2}Codex: can read\n/)
  const list = await codex('listCalendars')
  const outlook = list.find((c) => c.accountId === 1).id
  const google = list.find((c) => c.accountId === 3).id
  const active = async () => waitFor(async () => !(await call(token, 'listAccounts')).warnings, 'write sync')
  const schedule = { accountId: 1, emails: one, ...range(8, 16) }
  assert.equal((await codex('getFreeBusy', schedule))[0].email, one)
  assert.ok(Array.isArray((await claude('findFreeSlots', schedule)).slots))
  const invite = events.find((e) => e.title === 'marker-outlook ' + one)
  await claude('respondEvent', { eventId: invite.id, answer: 'accepted' })
  await active()
  for (const [provider, calendarId] of [['outlook', outlook], ['google', google]]) {
    const input = { calendarId, title: 'marker-new', ...range(16, 17) }
    assert.match(await codex('createEvent', { input }, true), /read-only access/)
    const { result: made } = await claude('createEvent', { input })
    assert.equal(made.title, input.title, provider + ' created')
    await active()
    const { result: changed } = await claude('updateEvent', { eventId: made.id, patch: { title: 'marker-edited' } })
    assert.equal(changed.title, 'marker-edited', provider + ' updated')
    await active()
    await claude('deleteEvent', { eventId: made.id })
    await active()
    for (const action of ['create', 'update', 'delete'])
      assert.equal(reads().filter((v) => v === provider + '-' + action).length, 1, provider + ' ' + action)
  }
  assert.ok(reads().includes('outlook-accept'))
  await claude('setCalendarVisible', { calendarId: google, visible: false })
  const hidden = await codex('listCalendars')
  assert.equal(hidden.result.find((c) => c.id === google).visible, false)
  assert.ok(hidden.warnings.some((w) => w.code === 'no-visible-calendar'))
  await claude('setCalendarVisible', { calendarId: google, visible: true })
  await talk({ command: 'remove', name: 'Claude Code' })
  assert.equal(await claude('listAccounts', {}, true), told('Claude Code'), 'no inherited full access')
  assert.equal((await codex('listAccounts')).length, 2, 'independent revoke')
  assert.match(await codex('deleteEvent', { eventId: invite.id }, true), /read-only access/)
  await talk({ command: 'allow', name: 'Codex' }, 'f')
  const input = {
    calendarId: google, title: 'marker-invite', ...range(16, 17),
    guests: [{ email: 'guest@example.com', optional: false }]
  }
  assert.equal(await claude('createEvent', { input }, true), told('Claude Code'))
  const { result: meeting } = await codex('createEvent', { input })
  await active()
  assert.equal(reads().filter((v) => v === 'google-invite-all').length, 1)
  await codex('deleteEvent', { eventId: meeting.id })
  await active()
  console.log('PASS Claude Code and Codex, full, cancel, read, restart, both providers, reply, visibility, revoke')

  // Microsoft has ended the session. The next step is in the account.
  await skipLog()
  await stop()
  microsoft({ signedOut: true, shortDeadline: true })
  await boot()
  await waitFor(async () => (await accounts())[0].status === 'needs-sign-in', 'ended session')
  assert.equal((await accounts())[0].lastError, 'Sign in again: ' + again + ' ' + one)
  assert.deepEqual(
    (await call(token, 'listEvents', today)).warnings.map((w) => w.tell).filter(Boolean),
    [ended(again + ' ' + one)],
    'an ended Outlook login is passed on'
  )
  assert.ok(
    (await state()).includes('  one@example.com (Outlook): THE LOGIN HAS ENDED. Run: ' + again + ' ' + one + '\n')
  )
  await logged(
    ['Renewal', 'Account'],
    [
      'Renewal ' + one + ': ok, token lasts 3600 s',
      'Renewal ' + one + ': failed: needs_sign_in, at login.microsoftonline.com',
      'Account #1 ' + one + ': must sign in again: needs_sign_in'
    ],
    'a failed renewal in the log'
  )
  microsoft()
  running = await login(one)
  await signIn(running.link)
  assert.deepEqual(await last(running), savedLogin(one), 'the account works again')
  await waitFor(async () => (await accounts())[0].status === 'ok', 'Outlook sync after reconnect')
  await waitFor(() => !readdirSync(path('r')).some((name) => name.startsWith('browser-')), 'browser closed')
  assert.deepEqual(readdirSync(path('r')).filter((name) => name.startsWith('browser-')), [])
  assert.deepEqual(
    await command('disconnect', 'outlook', one),
    {
      code: 0,
      text: 'Disconnected one@example.com (Outlook). Its calendars and login are deleted here.\n'
    },
    'disconnect outlook'
  )
  assert.deepEqual(
    (await accounts()).map((a) => [a.id, a.provider]),
    [[3, 'google']],
    'the Google account with the same address stays'
  )
  await stop()
  env.STATE_DIRECTORY = saved
  console.log(
    'PASS Outlook login: started by an agent, the page, one tab, the account in the command, restart, ended token, ended session, Google beside it'
  )
}

const told = (name) =>
  `Busy Peasy is waiting for the user to allow "${name}".\n` +
  `Show the user this command now, then stop. The user runs it in a terminal on the server ${hostname()}, not you:\n` +
  program +
  ' allow\nAsk the user to tell you when it is done. Then call again.'
const ended = (command, email = one) =>
  `The login of ${email} has ended, so its events are old. Tell the user to run this on the server ${hostname()}: ` +
  command
const question = (name, twin = '') =>
  `"${name}" asks for access to your calendars.\n` +
  'Full access lets it read and change events in all accounts, send invites and answer them.\n' +
  'Allow it only if you just started this agent.\n' +
  twin +
  '  f = Allow full access\n  a = Allow read only\n  c = Cancel\n'
const allowed = (name) => `"${name}" can read your calendars now.\n`

// A new agent reads nothing until the user answers in the terminal.
async function agents() {
  await boot()
  await refuse('exclusive lock', 'ERR_SQLITE_ERROR: database is locked')
  for (const file of ['r/agent.sock', 'r/agent-api.json', 'd/calendar.db', 'r/login.sock'])
    assert.equal(mode(file), 0o600, 'only this user can open ' + file)
  const nonce = randomBytes(32).toString('hex')
  assert.equal(
    (await http('/api/v1/hello', { nonce })).data.result.proof,
    createHmac('sha256', registration).update(nonce).digest('hex')
  )
  for (const headers of [{ origin: 'https://example.com' }, { host: 'no' }])
    assert.equal((await http('/v1/hello', { nonce }, headers)).status, 403)
  console.log('PASS startup, invalid keys, exclusive lock, private files')

  await skipLog()
  const { token } = await register('Alpha')
  const agent = (method, params, status) => call(token, method, params, status)
  assert.deepEqual(
    await agent('listAccounts', {}, 403),
    { code: 'waiting', error: told('Alpha') },
    'a new agent reads nothing'
  )
  assert.ok((await agent('help')).result.methods.listEvents, 'a waiting agent lists its tools')
  assert.deepEqual(
    await call(registration, 'listAccounts', {}, 403),
    {
      code: 'not_registered',
      error:
        'This client is older than Busy Peasy. Restart the agent, then try again. ' +
        'A script must register first: https://github.com/raythurnvoid/busy-peasy/blob/main/docs/linux-server.md#read-it-from-a-script'
    },
    'an old client is told to restart'
  )
  await call(registration, 'listEvents', range(12, 13), 403, true)
  assert.deepEqual(await command('allow'), {
    code: 1,
    text: `The user must run this in a terminal on the server ${hostname()}: ${program} allow\n`
  })
  let t = typed('allow')
  await t.asks(1)
  t.types('\x03')
  assert.equal(await t.ended, 130)
  assert.ok(t.text.endsWith('\nStopped. The agent is still waiting.\n'), t.text)
  t = typed('allow')
  await t.asks(1)
  t.types('x\r')
  await t.asks(2)
  t.types('a\r')
  assert.equal(await t.ended, 0)
  assert.equal(
    t.text,
    question('Alpha') + '> x\n' + question('Alpha') + '> a\n' + allowed('Alpha'),
    'the question in the terminal'
  )
  assert.deepEqual((await agent('listAccounts')).result, [], 'an allowed agent reads')
  const visibility = { calendarId: 1, visible: false }
  await agent('setCalendarVisible', visibility, 403)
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
  assert.equal((await agent('startSignIn', { provider: 'google' }, 400)).code, 'use_login')
  await agent('getFreeBusy', {}, 400)
  await agent('findFreeSlots', {}, 400)

  // An app of the user. It gets less.
  const app = (await register('Program', true)).token
  const limited = (params, status) => call(app, 'listEvents', params, status, true)
  assert.equal(
    (await limited(range(12, 13), 403)).error,
    `Allow "Program" first. Run this in a terminal on the server ${hostname()}: ${program} allow`
  )
  assert.match(
    await talk({ command: 'allow' }, 'f', 'a'),
    /only titles, times and the names of guests[^]*"Program" can read your calendars now\./
  )
  await call(app, 'listAccounts', {}, 403)
  await call(token, 'listEvents', range(12, 13), 403, true)
  await limited({ start: '2026-01-01', end: '2026-01-02' }, 400)
  await limited(range(0, 800), 400)
  assert.deepEqual((await limited(range(12, 13))).result, { events: [], incomplete: true })

  // A second agent with the same name.
  const twin = await register('alpha')
  assert.equal(twin.name, 'alpha (2)')
  const named = program + ' allow "alpha (2)"'
  assert.equal(
    await talk({ command: 'allow' }, 'c'),
    question(
      'alpha (2)',
      'You already have an agent named "alpha". If you did not start a second one, choose Cancel.\n'
    ) + `"alpha (2)" cannot read your calendars. Changed your mind? Run: ${named}\n`
  )
  assert.deepEqual(
    await call(twin.token, 'listAccounts', {}, 403),
    {
      code: 'denied',
      error: `The user did not allow "alpha (2)". Respect that. The user can change it with: ${named}`
    },
    'Cancel'
  )
  assert.match(await talk({ command: 'allow', name: 'Alpha (2)' }, 'a'), /can read your calendars now/)
  await call(twin.token, 'listAccounts')
  const grant = await talk({ command: 'allow', name: 'alpha (2)' }, 'f')
  await call(twin.token, 'setCalendarVisible', visibility)
  assert.match(grant, /can read and change/)
  await agent('setCalendarVisible', visibility, 403)
  assert.deepEqual(
    await command('remove', 'Alpha', '(2)'),
    {
      code: 0,
      text: '"alpha (2)" cannot read your calendars any more. If it tries again, it must ask you.\n'
    },
    'allow by name, remove'
  )
  await call(twin.token, 'listAccounts', {}, 401)
  assert.deepEqual(await command('remove', 'Nobody'), {
    code: 1,
    text: `No agent is named "Nobody". To see the names, run: ${program} status\n`
  })
  assert.equal(
    await talk({ command: 'allow' }),
    'No agent is waiting. Let the agent try again, then run this command again.\n'
  )
  await logged(
    ['Agent', 'App'],
    [
      'Agent Alpha (ID): asked for access',
      'Agent Alpha (ID): allowed, read only',
      'App Program (ID): asked for access',
      'App Program (ID): allowed, summaries',
      'Agent alpha (2) (ID): asked for access',
      'Agent alpha (2) (ID): denied',
      'Agent alpha (2) (ID): allowed, read only',
      'Agent alpha (2) (ID): allowed, full access',
      'Agent alpha (2) (ID): removed'
    ],
    'who asked for access and what the user answered'
  )
  console.log('PASS the question: allow, another key, Ctrl+C, Cancel, by name, remove, agent vs app, no writes')

  // The plain command never waits.
  assert.deepEqual(await command('listAccounts'), { code: 1, text: told('Busy Peasy CLI') + '\n' })
  t = typed('listAccounts')
  assert.equal(await t.ended, 1)
  assert.equal(t.text, `Allow this command first. Run: ${program} allow\n`)
  await talk({ command: 'allow' }, 'a')
  assert.match((await command('listAccounts')).text, /"no-accounts"/)

  const rpc = connectMcp()
  const { instructions } = await rpc('initialize')
  const desktop = connectMcp(undefined, { ...env, BUSY_PEASY_SERVER: '0' })
  for (const text of [instructions, (await desktop('initialize')).instructions])
    assert.match(text, /Before you create, change or delete an event that has guests, say what you will do: guests get emails\./)
  for (const text of [/need full access/, /private input/, /login google/, /Sync runs in the background/])
    assert.match(instructions, text)
  const tools = (await rpc('tools/list')).tools.map((t) => t.name)
  assert.ok(tools.includes('listEvents'))
  for (const name of ['startSignIn', 'click']) assert.ok(!tools.includes(name))
  for (const name of ['createEvent', 'updateEvent', 'deleteEvent', 'respondEvent', 'setCalendarVisible', 'getFreeBusy', 'findFreeSlots'])
    assert.ok(tools.includes(name), name)
  // The chat shows the command only after the call has ended. So no call waits for the user.
  const from = Date.now()
  const answers = await Promise.all([
    rpc('listAccounts', {}, true),
    rpc('listEvents', range(12, 13), true)
  ])
  answers.push(await rpc('listCalendars', {}, true))
  assert.ok(Date.now() - from < 2000, 'every call answers at once until the user has answered')
  assert.deepEqual(answers, Array(3).fill(told('Test')))
  t = typed('allow')
  await t.asks(1)
  t.types('a\r')
  assert.equal(await t.ended, 0, t.text)
  const { warnings } = await rpc('listEvents', range(12, 13))
  assert.equal(warnings[0].code, 'no-accounts', 'the next call after Allow reads')
  await talk({ command: 'remove', name: 'test' })
  assert.equal(await rpc('listAccounts', {}, true), told('Test'), 'a removed agent asks again')
  await stop()
  await boot()
  assert.equal(await rpc('listAccounts', {}, true), told('Test'), 'asks again after a restart')
  await talk({ command: 'allow' }, 'a')
  await rpc('listAccounts')
  assert.deepEqual((await agent('listAccounts')).result, [], 'the answer stays after a restart')
  console.log('PASS MCP: every call answers at once, reads after Allow, asks again after remove and restart')

  const example = readFileSync(new URL('../../docs/linux-server.md', import.meta.url), 'utf8')
    .split('## Read it from a script')[1]
    .split('```')
  const bash = (script) =>
    execFileSync(
      '/bin/bash',
      [
        '--noprofile',
        '--norc',
        '-euo',
        'pipefail',
        '-c',
        script.replace(/^bash/, '').replaceAll('/run/user/$(id -u)/busy-peasy', path('r'))
      ],
      { env: { HOME: root, PATH: '/usr/bin:/bin' }, encoding: 'utf8' }
    )
  assert.equal(bash(example[1]), '')
  assert.match(await talk({ command: 'allow' }, 'a'), /"My script" can read your calendars now/)
  assert.match(bash(example[3]), /"code":"no-accounts"/)
  console.log('PASS the script of the guide')

  // Three agents can wait. 20 can be saved.
  const saved = () => talk({ command: 'status' }).then((text) => text.split('Agents\n')[1].split('\n').length - 1)
  for (const name of ['W1', 'W2', 'W3']) await register(name)
  assert.equal(
    (await call(registration, 'register', { name: 'W4' }, 429)).error,
    'Three agents are waiting already. Ask the user to run: ' + program + ' allow'
  )
  assert.throws(() => bash(example[1]), /Three agents are waiting already/)
  assert.equal(
    await talk({ command: 'allow' }, 'a', 'c', 'a'),
    question('W1') +
      allowed('W1') +
      question('W2') +
      `"W2" cannot read your calendars. Changed your mind? Run: ${program} allow "W2"\n` +
      question('W3') +
      allowed('W3'),
    'one question after the other, oldest first'
  )
  for (let i = await saved(); i < 20; i++) {
    await register('More ' + i)
    await talk({ command: 'allow' }, 'a')
  }
  assert.equal(
    (await call(registration, 'register', { name: 'Last' }, 429)).error,
    `Busy Peasy has 20 agents. The user must remove one: ${program} status, then ${program} remove "<name>"`
  )
  for (let i = 0; i < 20; i++) await talk({ command: 'remove', name: 'More ' + i })
  await talk({ command: 'remove', name: 'W3' })
  const { version } = JSON.parse(read('r/agent-api.json'))
  assert.deepEqual(await command('status'), {
    code: 0,
    text:
      `Busy Peasy ${version} runs on ${hostname()}.\n\nAccounts\n` +
      `  None yet. Add one: ${program} login google, or for Outlook: ${program} login outlook\n\nAgents\n` +
      '  Alpha: can read\n' +
      '  Program: can read titles, times and the names of guests\n' +
      '  Busy Peasy CLI: can read\n' +
      '  Test: can read\n' +
      '  My script: can read\n' +
      '  W1: can read\n' +
      `  W2: cannot read. To allow it, run: ${program} allow "W2"\n`
  })
  console.log('PASS three waiting, 20 saved, status')
  return { agent, limited, rpc }
}

// Everything about the saved calendars and their Google logins.
async function calendars({ agent, limited, rpc }) {
  const warnings = async () =>
    (await agent('listEvents', range(12, 13))).warnings?.map((w) => w.code)
  const status = async (target, email = one) =>
    waitFor(
      async () => (await agent('listAccounts')).result.find((a) => a.email === email)?.status === target,
      target
    )
  const login = async (email, sub, more) =>
    command('login', 'google', email, lastPage(await newLink(email), sub, more))
  control({ stall: 'one' })
  const first = run(['login', 'google', one, lastPage(await newLink(one), 'one')])
  await waitFor(
    () => existsSync(path('d/actions')) && read('d/actions').includes('stall'),
    'stalled request'
  )
  assert.ok((await warnings()).includes('never-synced'))
  await skipLog()
  assert.deepEqual(await first.ended, savedLogin(one))
  await stop()
  write('c/data-key', randomBytes(32))
  await refuse('replacement key', 'The data key does not fit the saved data')
  write('c/data-key', key)
  control()
  await boot()
  await status('ok')
  const { version } = JSON.parse(read('r/agent-api.json'))
  await logged(
    ['Service', 'Renewal', 'Sync'],
    [
      'Service stopped ' + version,
      'Service ready ' + version + ', accounts: 1',
      'Renewal one@example.com: ok, token lasts 3600 s',
      'Sync one@example.com: ok in N s, full, 3 events read'
    ],
    'start, renewal and sync'
  )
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
  assert.equal((await agent('listCalendars')).result[0].canEdit, true)
  await agent('listEvents', { start: '2026-02-31', end: '2026-03-05' }, 400)
  assert.ok((await agent('getEventDetails', { eventId: meeting.id })).result)
  assert.ok((await agent('searchEvents', { text: 'marker' })).result)
  assert.ok((await agent('listPeople', { accountId: 1 })).result.length)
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
  await agent('searchEvents', tooMany, 400)
  await rpc('searchEvents', tooMany, true)
  control({ truncated: true })
  await agent('syncNow')
  await status('error')
  assert.ok((await rpc('listEvents', range(14, 15))).warnings.some((w) => w.code === 'sync-error'))
  assert.equal((await limited(range(14, 15))).result.incomplete, true)
  console.log(
    'PASS 201 events, 200 search matches with more, overlong search, empty first and incomplete last pages'
  )
  assert.equal((await events(-60 * 24 + 1, -60 * 24 + 2))[0]?.title, 'Boundary')
  control({ extra: true, slowPage: true })
  await agent('syncNow')
  await waitFor(() => read('d/actions').includes('slow-page'), 'first sync page')
  control({ extra: true, title: 'Updated' })
  await agent('syncNow')
  await status('ok')
  assert.equal((await events(14, 15))[0].title, 'Updated', 'queued sync')
  assert.equal((await agent('listCalendars')).result.length, 2)
  const sharedId = (await events(14, 15)).find((event) => event.title === 'Shared').id
  const hasGuest = async (email) =>
    (await agent('listPeople', { accountId: 1 })).result.some((p) => p.email === email)
  assert.equal(await hasGuest('removed@example.com'), true)
  control({ replace: true })
  await agent('syncNow')
  await status('ok')
  const replacements = await events(14, 15)
  assert.ok(replacements.some((event) => event.title === 'Replacement'))
  assert.ok(!replacements.some((event) => event.id === sharedId), 'a deleted ID is never used again')
  assert.equal(
    (await agent('getEventDetails', { eventId: sharedId }, 404)).code,
    'event_not_found'
  )
  assert.equal(await hasGuest('removed@example.com'), false)
  assert.equal(await hasGuest('guest@example.com'), true)
  assert.ok((await warnings()).includes('calendar-unavailable'), 'a lost calendar')
  assert.equal((await limited(range(12, 13))).result.incomplete, true)
  control({ extra: true })
  await agent('syncNow')
  await status('ok')
  assert.equal(await warnings(), undefined, 'the calendar is back')
  console.log('PASS queued sync, deleted event and guest, window edge, lost and restored calendars')

  // Logins that must not replace a good one.
  control()
  const before = (await agent('listAccounts')).result
  const saved = secret(1)
  const unclear = 'Google did not finish the sign-in. Nothing changed. Start again.'
  const missing =
    'Not every calendar box was ticked at Google. Nothing changed. Start again and tick them all.'
  const wrongAccount =
    'This is not the Google account you want to reconnect. Nothing changed. Start again and choose that account.'
  for (const [options, email, sub, more, text, label] of [
    [{}, one, 'other', { email: one }, wrongAccount, 'another Google ID with the same address'],
    [{ wrongRefresh: true }, one, 'one', {}, wrongAccount, 'renewed subject must match'],
    [{ widerGrant: true }, one, 'one', {}, missing, 'reject extra scope on refresh'],
    [{ scope: 'openid email' }, one, 'one', {}, missing, 'no calendar scope'],
    [
      {},
      two,
      'one',
      { email: two },
      'This Google account is already saved as one@example.com. Nothing changed. ' +
        `To save it with the new address, first run: ${program} disconnect one@example.com`,
      'Google changed the address of a saved account'
    ],
    ...[{ nonce: 'wrong' }, { aud: 'wrong' }, { email_verified: false }, { exp: 1 }].map((bad) => [
      {},
      two,
      'two',
      { bad },
      unclear,
      'bad identity ' + Object.keys(bad)
    ])
  ]) {
    control(options)
    assert.deepEqual(
      await login(email, sub, more),
      { code: 1, text: text + '\nNew link: ' + program + ' login google ' + email + '\n' },
      label
    )
    control()
  }
  assert.deepEqual((await agent('listAccounts')).result, before)
  assert.equal(secret(1), saved)
  console.log('PASS wrong account, duplicate add, bad identity and scope')

  control({ stall: 'one' })
  const again = run(['login', 'google', one, lastPage(await newLink(one), 'one')])
  await waitFor(() => again.text().includes('Connected'), 'a new grant')
  assert.ok(
    (await warnings())?.includes('sync-pending'),
    'recent previous sync does not confirm new grant'
  )
  assert.equal((await limited(range(14, 15))).result.incomplete, true, 'program partial flag')
  assert.equal((await rpc('listEvents', range(14, 15))).warnings[0].code, 'sync-pending')
  assert.equal((await login(two, 'two')).code, 0, 'a second account despite a stall')
  assert.ok((await warnings()).includes('sync-pending'))

  await skipLog()
  const broken = new DatabaseSync(path('d/calendar.db'))
  broken.exec(
    "CREATE TRIGGER full BEFORE UPDATE OF policy ON server BEGIN SELECT RAISE(FAIL, 'no space'); END"
  )
  await call(registration, 'register', { name: 'Full' }, 503)
  assert.equal(
    await talk({ command: 'remove', name: 'W1' }),
    'Busy Peasy could not save this. Is the disk full? Nothing changed.\n'
  )
  broken.exec('DROP TRIGGER full')
  broken.exec('ALTER TABLE accounts RENAME TO gone')
  await agent('listAccounts', {}, 500)
  broken.exec('ALTER TABLE gone RENAME TO accounts')
  await logged(
    ['The', 'Command', 'Request'],
    [
      'The settings could not be saved: ERR_SQLITE_ERROR: no space',
      'The settings could not be saved: ERR_SQLITE_ERROR: no space',
      'Command failed: storage_error',
      'Request failed: ERR_SQLITE_ERROR: no such table: accounts'
    ],
    'a full disk'
  )

  const secrets = broken.prepare('SELECT secret FROM accounts ORDER BY id').all()
  assert.equal(secrets.length, 2)
  await stop()
  await again.ended
  const swap = broken.prepare('UPDATE accounts SET secret=? WHERE id=1')
  swap.run(secrets[1].secret)
  await refuse('swapped accounts', 'The data key does not fit the saved data')
  swap.run(secrets[0].secret)
  broken.close()
  await boot()
  assert.ok((await warnings()).includes('sync-pending'), 'restart requires a new sync')
  await status('ok', two)
  await command('disconnect', one)
  assert.equal((await rpc('listAccounts')).length, 1)
  assert.equal(await warnings(), undefined)
  console.log('PASS full disk, swapped accounts, removal')

  for (const options of [
    { empty: true },
    { failEvents: true },
    { noCursor: true },
    { repeatPage: true },
    { stall: 'two', shortDeadline: true }
  ]) {
    control(options)
    await agent('syncNow')
    await status('error', two)
    assert.ok((await warnings()).includes('sync-error'))
  }
  assert.match(
    (await command('status')).text,
    /two@example\.com \(Google\): the last sync failed, it will retry automatically\. Before that: synced /
  )
  control()
  await agent('syncNow')
  await status('ok', two)
  await skipLog()
  control({ offset: 2 * hour, outage: true })
  assert.equal((await rpc('listEvents', range(14, 15))).warnings?.[0]?.code, 'stale')
  await agent('syncNow')
  await status('error', two)
  assert.equal((await warnings())[0], 'sync-error')
  control({ gone: true })
  await agent('syncNow')
  await status('ok', two)
  control({ revoked: true, offset: 2 * hour })
  await agent('syncNow')
  await status('needs-sign-in', two)
  const next = program + ' login google ' + two
  assert.deepEqual(
    (await rpc('listEvents', range(12, 13))).warnings.map((w) => [w.code, w.tell]),
    [['needs-sign-in', ended(next, two)]],
    'an ended Google login is passed on'
  )
  assert.equal((await rpc('listAccounts')).result[0].lastError, 'Sign in again: ' + next)
  assert.ok(
    (await command('status')).text.includes(
      '  two@example.com (Google): THE LOGIN HAS ENDED. Run: ' + next + '\n'
    )
  )
  assert.equal((await limited(range(14, 15))).result.incomplete, true)
  const outage = 'failed: provider_error: HTTP 503 server_error'
  const revoked = 'HTTP 400 invalid_grant'
  const account = 'Account #2 two@example.com: '
  await logged(
    ['Renewal', 'Sync', 'Account'],
    [
      'Renewal two@example.com: ' + outage,
      'Sync two@example.com: ' + outage + '. Next try in two minutes',
      'Sync two@example.com: ok in N s, full, 3 events read',
      'Renewal two@example.com: failed: ' + revoked,
      account + 'must sign in again: ' + revoked,
      'Sync two@example.com: failed: needs-sign-in: ' + revoked + '. Next try after a new sign-in'
    ],
    'failed renewals'
  )
  control({ revoked: true, offset: 27 * hour })
  await agent('syncNow')
  await agent('syncNow')
  await logged(
    ['Renewal', 'Sync', 'Account'],
    [account + 'still must sign in again. Last sync: TIME'],
    'a reminder once a day'
  )
  control()
  assert.equal((await login(two, 'two')).code, 0)
  await status('ok', two)
  control({ unauthorized: true })
  await agent('syncNow')
  await status('needs-sign-in', two)
  await skipLog()
  control({ throttle: true })
  const three = 'three@example.com'
  assert.deepEqual(await login(three, 'three'), savedLogin(three))
  await status('error', three)
  assert.match((await command('status')).text, /three@example\.com \(Google\): the last sync failed, it will retry automatically/)
  await logged(
    ['Login', 'Sync'],
    loginLines(
      'A',
      'started with busy-peasy login, new account ' + three,
      ready,
      ...matches(three),
      renewed,
      'saved account #3 ' + three,
      'first sync failed: provider_error: rate_limited. Next try after TIME'
    ),
    'rate limit'
  )
  control()
  await command('disconnect', three)
  assert.ok(!read('d/actions').includes('unexpected'))
  console.log(
    'PASS stale cache, transient outage, 410, an ended login is passed on, reconnect, rate limit'
  )
  await stop()
  const db = new DatabaseSync(path('d/calendar.db'))
  const bytes = Buffer.from(db.prepare('SELECT secret FROM accounts').get().secret)
  assert.equal(bytes.subarray(0, 4).toString(), 'BPK1')
  assert.ok(!bytes.includes('marker-'))
  bytes[22] ^= 1
  db.prepare('UPDATE accounts SET secret=?').run(bytes)
  db.close()
  await refuse('modified encrypted record', 'The data key does not fit the saved data')
}

async function test() {
  for (const args of [[], [one], [one, 'http://127.0.0.1/callback'], [one, '-']])
    assert.deepEqual(await command('login', ...args), {
      code: 1,
      text: 'Use: ' + program + ' login google, or for Outlook: ' + program + ' login outlook\n'
    }, 'login requires a provider before contacting the service')
  for (const dir of ['r', 'd', 'c']) mkdirSync(path(dir))
  control()
  await refuse('missing key', 'No credential data-key')
  for (const n of [31, 33]) {
    write('c/data-key', randomBytes(n))
    await refuse('wrong key length ' + n, 'Wrong Google client or data key')
  }
  write('c/data-key', key)
  await googleChooser()
  await skipLog()
  await emailLogins()
  await outlookLogins()
  await calendars(await agents())
  for (const dir of ['choose', 'mail', 'outlook', 'd'])
    markers.push(
      ...read(dir + '/secrets')
        .trim()
        .split('\n')
    )
  assert.ok(markers.length > 200 && markers.every((marker) => marker.length > 4))
  for (const marker of markers) {
    assert.ok(!output.includes(marker), 'private marker in service or MCP log')
    assert.ok(!output.includes(encodeURIComponent(marker)), 'encoded private marker in the log')
  }
  console.log('PASS encrypted record authentication, sanitized output and graceful shutdown')
}

try {
  await test()
} finally {
  if (service?.exitCode === null && service.signalCode === null) {
    service.kill()
    await once(service, 'exit')
  }
  for (const client of clients) client.kill()
  rmSync(root, { force: true, recursive: true })
}
