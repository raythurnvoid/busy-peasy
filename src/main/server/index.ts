import { once } from 'node:events'
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { createServer as createSocketServer } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readBody } from '../agent'
import { listAccounts } from '../db/accounts'
import { openDb } from '../db/db'
import { cause, log, trace } from '../log'
import { agentApi } from './api'
import { Dashboard, forbidden } from './dashboard'
import { Google } from './google'
import { Links, type LoginSettings } from './links'
import { SignIns, type Body } from './sign-in'
import { Failure, own, randomToken, Store } from './store'
import { terminal } from './terminal'

declare const SERVER_VERSION: string
declare const DESKTOP_CLIENT_ID: string
declare const DESKTOP_CLIENT_SECRET: string

function setting(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error('No setting ' + name)
  return value
}

function directory(name: string, mode: number): string {
  const path = setting(name)
  const stat = lstatSync(path)
  if (
    !isAbsolute(path) ||
    !stat.isDirectory() ||
    stat.uid !== process.getuid!() ||
    (stat.mode & 0o777) !== mode
  )
    throw new Error('Wrong owner or permissions on ' + name)
  return path
}

function credential(name: string): Buffer {
  const path = join(setting('CREDENTIALS_DIRECTORY'), name)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) throw new Error('No credential ' + name)
  // systemd grants the service read access with a user ACL. Its mask appears as group read.
  const systemdAcl = stat.uid === 0 && stat.gid === 0 && (stat.mode & 0o777) === 0o440
  if (!stat.isFile() || (!systemdAcl && stat.mode & 0o077) || stat.size > 4096)
    throw new Error('Wrong file permissions or size, credential ' + name)
  return readFileSync(path)
}

function one(req: IncomingMessage, name: string): string | undefined {
  const values = req.headersDistinct[name]
  if (values && values.length !== 1) forbidden()
  return values?.[0]
}

function serve(
  path: string | null,
  mode: number,
  handle: (req: IncomingMessage) => Promise<object | Buffer>
): Promise<Server> {
  const http = createServer(
    { headersTimeout: 10_000, requestTimeout: 15_000 },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
      )
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Content-Type', 'application/json')
      try {
        const host = path ? 'localhost' : '127.0.0.1:' + req.socket.localPort
        if (one(req, 'host') !== host || (req.method !== 'POST' && req.method !== 'GET'))
          forbidden()
        const result = await handle(req)
        if (Buffer.isBuffer(result)) {
          res.setHeader(
            'Content-Type',
            req.url === '/page.js'
              ? 'text/javascript'
              : req.url === '/page.css'
                ? 'text/css'
                : 'text/html; charset=utf-8'
          )
          res.end(result)
        } else res.end(JSON.stringify(result))
      } catch (error) {
        const failure = error instanceof Failure ? error : new Failure(500, 'internal_error')
        if (failure !== error) log('Request failed: ' + cause(error))
        res.statusCode = failure.status
        res.end(JSON.stringify({ code: failure.code, error: failure.message }))
      }
    }
  )
  http.setTimeout(150_000)
  if (path && existsSync(path)) {
    if (!lstatSync(path).isSocket()) throw new Error()
    rmSync(path)
  }
  return new Promise((resolve, reject) => {
    http.once('error', reject)
    http.listen(path ?? { fd: 3 }, () => {
      if (path) chmodSync(path, mode)
      resolve(http)
    })
  })
}

async function body(req: IncomingMessage): Promise<Body> {
  if (req.method !== 'POST') return {}
  if (one(req, 'content-type')?.split(';')[0] !== 'application/json') forbidden()
  try {
    const data = JSON.parse(await readBody(req))
    if (data && typeof data === 'object' && !Array.isArray(data)) return data
  } catch {
    /* No request text in errors. */
  }
  throw new Failure(400, 'invalid_request')
}

async function start(): Promise<void> {
  if (process.platform !== 'linux' || !process.getuid!()) throw new Error()
  process.umask(0o077)
  const state = directory('STATE_DIRECTORY', 0o700)
  const runtime = directory('RUNTIME_DIRECTORY', own ? 0o700 : 0o750)
  // Without TZ an own install uses the time zone of the system.
  if (!own || process.env.TZ) new Intl.DateTimeFormat('en', { timeZone: setting('TZ') })
  const credentials = setting('CREDENTIALS_DIRECTORY')
  const login: LoginSettings | undefined = existsSync(join(credentials, 'login'))
    ? JSON.parse(credential('login').toString())
    : undefined
  const override = process.env.GOOGLE_CLIENT_ID !== undefined || existsSync(join(credentials, 'google-client-secret'))
  // A name alone enables local links without changing the database's Desktop client.
  const nameOnly = login && login.name && Object.keys(login).length === 1
  const hostedOnly = login !== undefined && !override && !nameOnly
  if (hostedOnly && !login.private) throw new Error()
  const config = {
    origin: '',
    clientId: hostedOnly ? '' : override ? setting('GOOGLE_CLIENT_ID') : DESKTOP_CLIENT_ID,
    clientSecret: hostedOnly ? '' : override ? credential('google-client-secret').toString().trim() : DESKTOP_CLIENT_SECRET
  }
  const key = credential('data-key')
  if ((!hostedOnly && (!config.clientId || !config.clientSecret)) || key.length !== 32)
    throw new Error('Wrong Google client or data key')

  // Hold a separate lock across migrations, socket cleanup and the whole run.
  const lock = new DatabaseSync(join(state, 'lock'))
  lock.exec('BEGIN EXCLUSIVE')
  const database = join(state, 'calendar.db')
  const initialize = !existsSync(database)
  const db = openDb(database)
  const store = new Store(db, key, config.clientId, initialize, override)
  const google = new Google(store, config)
  const links = login === undefined ? undefined : new Links(login, config, store, google)
  const signs = new SignIns(store, google, config, links)
  const privateLogin = links?.serve(runtime, 'private')
  const publicLogin = links?.serve(runtime, 'public')
  const dashboard = new Dashboard(store, google, signs, runtime, SERVER_VERSION)
  const token = randomToken()
  const files = new Map(
    ['/index.html', '/page.js', '/page.css'].map((file) => [
      file,
      readFileSync(new URL('./dashboard' + file, import.meta.url))
    ])
  )
  // systemd owns the protected loopback port even while the service restarts.
  const page = own ? undefined : await serve(null, 0, async (req) => {
    if (
      req.socket.remoteAddress !== '127.0.0.1' ||
      Object.keys(req.headers).some((h) => h.startsWith('x-forwarded-') || h === 'forwarded') ||
      (req.method === 'POST' && one(req, 'origin') !== config.origin)
    )
      forbidden()
    const path = req.url!.split('?')[0]
    if (req.method === 'GET') {
      if (path === '/' || path === '/oauth/google/callback') return files.get('/index.html')!
      if (files.has(path)) return files.get(path)!
    }
    return dashboard.handle(path, req.method!, one(req, 'x-busy-peasy-dashboard'), await body(req))
  })
  if (page) {
    const address = page.address()
    if (!address || typeof address === 'string' || address.address !== '127.0.0.1')
      throw new Error()
    config.origin = 'http://127.0.0.1:' + address.port
  }
  const api = agentApi(store, google, signs, token, config.origin)
  const agent = await serve(join(runtime, 'agent.sock'), 0o660, async (req) => {
    if (one(req, 'origin') !== undefined) forbidden()
    one(req, 'authorization')
    return api(req, await body(req))
  })
  const path = join(runtime, 'login.sock')
  if (existsSync(path)) {
    if (!lstatSync(path).isSocket()) throw new Error()
    rmSync(path)
  }
  const admin = createSocketServer((socket) => {
    terminal(socket, runtime, signs, config, store, google).catch(() => socket.destroy())
  })
  admin.listen(path)
  await once(admin, 'listening')
  chmodSync(path, 0o600)
  const info = join(runtime, 'agent-api.json')
  writeFileSync(
    info + '.new',
    JSON.stringify({ token, pid: process.pid, version: SERVER_VERSION }),
    { mode: 0o600 }
  )
  chmodSync(info + '.new', 0o640)
  renameSync(info + '.new', info)
  const sweep = setInterval(() => dashboard.sweep(), 10_000)
  const sync = setInterval(() => google.sync(), 120_000)
  process.on('SIGHUP', () => {
    dashboard.generate()
  })
  function shutdown(): void {
    clearInterval(sweep)
    clearInterval(sync)
    signs.stop()
    google.stop()
    dashboard.clear()
    admin.close()
    rmSync(info, { force: true })
    for (const server of [agent, page, privateLogin, publicLogin]) {
      if (!server) continue
      server.close()
      server.closeAllConnections()
    }
    db.close()
    lock.close()
    log('Service stopped ' + SERVER_VERSION)
    process.exit(0)
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  log(`Service ready ${SERVER_VERSION}, accounts: ${listAccounts(db).length}`)
  google.sync()
}

function crash(error: unknown): never {
  log(`Service ${SERVER_VERSION} stopped after a runtime failure: ${trace(error)}`)
  process.exit(1)
}
process.on('uncaughtException', crash)
process.on('unhandledRejection', crash)
start().catch((error) => {
  log(
    `Start of ${SERVER_VERSION} failed: ${cause(error)}. Check configuration, credentials, permissions, lock and database.`
  )
  process.exit(78)
})
