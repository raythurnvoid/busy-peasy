import { chmodSync } from 'node:fs'
import type { Socket } from 'node:net'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { getAccount, listAccounts } from '../db/accounts'
import { cause, log } from '../log'
import { BrowserLogin } from './browser-login'
import { emailLogin } from './email-login'
import type { Config, Google } from './google'
import type { SignIns } from './sign-in'
import { explain, Failure, randomToken, requireValid, type Store } from './store'

// Only the service and the local administrator can open this Unix socket.
export async function terminal(
  socket: Socket,
  runtime: string,
  signs: SignIns,
  config: Config,
  store: Store,
  google: Google
): Promise<void> {
  const input = createInterface({ input: socket, output: socket, terminal: false })
  const disconnected = new AbortController()
  const signal = disconnected.signal
  socket.on('error', () => socket.destroy())
  input.on('error', () => socket.destroy())
  socket.once('close', () => disconnected.abort())
  socket.setTimeout(11 * 60_000, () => socket.destroy())
  input.once('close', () => disconnected.abort())
  const line = (message: string): void => { socket.write(message + '\n') }
  let started = false
  let what = ''
  try {
    const command = await input.question('', { signal })
    if (command.startsWith('{'))
      return await emailLogin(JSON.parse(command), input, socket, signs, config, store, google)
    const [action, value, portText, ...extra] = command.split(' ')
    const port = Number(portText)
    if (['add', 'reconnect', 'request'].includes(action))
      what = ' for login.mjs ' + action + (/^\d{1,9}$/.test(value) ? ' #' + value : '')
    requireValid(!extra.length && (port === 0 || (Number.isInteger(port) && port >= 49152 && port <= 65535)))
    if (action === 'status' && !value && !port) {
      for (const a of listAccounts(store.db)) line('#' + a.id + ' ' + a.email + ' ' + a.status)
      line('End of accounts.')
      return
    }
    if (!config.clientId) throw new Failure(409, 'google_not_configured')
    const requestId = action === 'request' ? await input.question('Request ID:\n', { signal }) : undefined
    if (signs.terminal) throw new Failure(409, 'sign_in_busy')
    const request = requestId === undefined ? undefined : signs.claim(requestId)
    requireValid(request || (action === 'add' && !value) ||
      (action === 'reconnect' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))))
    const accountId = request?.accountId ?? (action === 'reconnect' ? Number(value) : undefined)
    const host = hostname().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48)
    const email = accountId ? store.grant(accountId).email : undefined
    const operation = email ? 'Reconnect #' + accountId + ' ' + email : 'Add Google Calendar'
    line(operation + ' on ' + host + '.')
    if (request) line('Requested by client ' + request.caller + '. Check this ID before continuing.')
    const login = new BrowserLogin(
      { via: port ? 'ssh' : 'local', accountId }, host, '', config,
      () => !signal.aborted && !socket.destroyed &&
        (!request || ((request.status === 'waiting' || request.status === 'open') && request.expiresAt > Date.now() &&
          store.policy.access === 'read' &&
          store.policy.clients.some((c) => c.id === request.caller && c.level === 'read'))),
      async (result) => {
        const id = store.save(result.grant, accountId)
        google.connect(id, result.access, login.logId)
        return id
      }
    )
    signs.terminal = login
    if (request) {
      request.direct = login
      login.logId = request.logId
    }
    started = true
    login.started('login.mjs ' + action + (port ? ' over SSH' : ''), email)
    signal.addEventListener('abort', () => login.cancel('the command stopped'), { once: true })
    try {
      if (port) {
        const name = 'google-' + randomToken(12) + '.sock'
        const path = join(runtime, name)
        await login.listen({ port, path })
        chmodSync(path, 0o600)
        const ready = await input.question('Forward ' + name + '\n', { signal: login.finished.signal })
        requireValid(ready === 'ready')
        login.check()
      } else await login.listen()
      if (request) {
        signs.claim(request.requestId)
        request.status = 'open'
      }
      line('Open this link on ' + (port ? 'the computer that runs this ssh command:' : 'this computer:'))
      line(login.view().link!)
      while (login.active) {
        await sleep(250, undefined, { signal: login.finished.signal }).catch(() => {})
        if (request && Date.now() >= request.expiresAt) login.cancel('the request expired')
        if (login.active) login.check()
      }
    } finally {
      login.cancel('the command stopped')
      signs.terminal = undefined
      if (request) signs.finish(request, login)
    }
    if (!login.savedId) throw new Failure(409, login.error ?? login.status)
    line('Saved account ' + login.savedId + ', ' + store.grant(login.savedId).email + '. Checking first sync.')
    const deadline = Date.now() + 150_000
    while (!signal.aborted && Date.now() < deadline) {
      const status = getAccount(store.db, login.savedId)?.status
      if (status === 'ok') {
        line('Sync complete.')
        return
      }
      if (status !== 'syncing') throw new Failure(409, 'sync_failed')
      await sleep(500)
    }
    throw new Failure(409, 'sync_pending')
  } catch (error) {
    const code = error instanceof Failure ? error.code : 'disconnected'
    if (!started) log(`Login refused${what}: ${cause(error)}`)
    if (!socket.destroyed) line('Stopped: ' + code + '. ' + (explain(code) ?? 'Start again.'))
  } finally {
    input.close()
    socket.end()
  }
}
