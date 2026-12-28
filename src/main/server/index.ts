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
import { createServer, type IncomingMessage } from 'node:http'
import { createServer as createSocketServer, type Server } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readBody } from '../agent'
import { listAccounts } from '../db/accounts'
import { openDb } from '../db/db'
import { cause, log, trace } from '../log'
import { agentApi, type Body } from './api'
import { Logins } from './email-login'
import { Google } from './google'
import { Failure, randomToken, Store } from './store'
import { terminal } from './terminal'

declare const SERVER_VERSION: string
declare const DESKTOP_CLIENT_ID: string
declare const DESKTOP_CLIENT_SECRET: string

function setting(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error('No setting ' + name)
  return value
}

function directory(name: string): string {
  const path = setting(name)
  const stat = lstatSync(path)
  if (
    !isAbsolute(path) ||
    !stat.isDirectory() ||
    stat.uid !== process.getuid!() ||
    (stat.mode & 0o777) !== 0o700
  )
    throw new Error('Wrong owner or permissions on ' + name)
  return path
}

function credential(name: string): Buffer {
  const path = join(setting('CREDENTIALS_DIRECTORY'), name)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) throw new Error('No credential ' + name)
  if (!stat.isFile() || stat.mode & 0o077 || stat.size > 4096)
    throw new Error('Wrong file permissions or size, credential ' + name)
  return readFileSync(path)
}

function forbidden(): never {
  throw new Failure(403, 'forbidden')
}

function one(req: IncomingMessage, name: string): string | undefined {
  const values = req.headersDistinct[name]
  if (values && values.length !== 1) forbidden()
  return values?.[0]
}

// Removes what a stopped service left behind.
async function listen(server: Server, path: string): Promise<void> {
  if (existsSync(path)) {
    if (!lstatSync(path).isSocket()) throw new Error()
    rmSync(path)
  }
  server.listen(path)
  await once(server, 'listening')
  chmodSync(path, 0o600)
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
  const state = directory('STATE_DIRECTORY')
  const runtime = directory('RUNTIME_DIRECTORY')
  // Without TZ the service uses the time zone of the system.
  if (process.env.TZ) new Intl.DateTimeFormat('en', { timeZone: process.env.TZ })
  const client = { clientId: DESKTOP_CLIENT_ID, clientSecret: DESKTOP_CLIENT_SECRET }
  const key = credential('data-key')
  if (!client.clientId || !client.clientSecret || key.length !== 32)
    throw new Error('Wrong Google client or data key')

  // Hold a separate lock across migrations, socket cleanup and the whole run.
  const lock = new DatabaseSync(join(state, 'lock'))
  lock.exec('BEGIN EXCLUSIVE')
  const database = join(state, 'calendar.db')
  const initialize = !existsSync(database)
  const db = openDb(database)
  const store = new Store(db, key, client.clientId, initialize)
  const google = new Google(store, client)
  const logins = new Logins()
  const token = randomToken()
  const api = agentApi(store, google, token)
  const agent = createServer(
    { headersTimeout: 10_000, requestTimeout: 15_000 },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Content-Type', 'application/json')
      try {
        if (
          one(req, 'host') !== 'localhost' ||
          one(req, 'origin') !== undefined ||
          (req.method !== 'POST' && req.method !== 'GET')
        )
          forbidden()
        one(req, 'authorization')
        res.end(JSON.stringify(await api(req, await body(req))))
      } catch (error) {
        const failure = error instanceof Failure ? error : new Failure(500, 'internal_error')
        if (failure !== error) log('Request failed: ' + cause(error))
        res.statusCode = failure.status
        res.end(JSON.stringify({ code: failure.code, error: failure.message }))
      }
    }
  )
  agent.setTimeout(150_000)
  await listen(agent, join(runtime, 'agent.sock'))
  // The commands that the user types.
  const user = createSocketServer((socket) => {
    terminal(socket, logins, client, store, google, SERVER_VERSION).catch(() => socket.destroy())
  })
  await listen(user, join(runtime, 'login.sock'))
  const info = join(runtime, 'agent-api.json')
  writeFileSync(
    info + '.new',
    JSON.stringify({ token, pid: process.pid, version: SERVER_VERSION }),
    { mode: 0o600 }
  )
  renameSync(info + '.new', info)
  const sweep = setInterval(() => logins.sweep(), 10_000)
  const sync = setInterval(() => google.sync(), 120_000)
  function shutdown(): void {
    clearInterval(sweep)
    clearInterval(sync)
    logins.stop()
    google.stop()
    user.close()
    rmSync(info, { force: true })
    agent.close()
    agent.closeAllConnections()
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
