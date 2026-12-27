import { chmodSync } from 'node:fs'
import type { Socket } from 'node:net'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { getAccount, listAccounts } from '../db/accounts'
import { BrowserLogin } from './browser-login'
import type { Config, Google } from './google'
import type { SignIns } from './sign-in'
import { Failure, randomToken, requireValid, type Store } from './store'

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
  try {
    const command = await input.question('', { signal })
    const [action, value, portText, ...extra] = command.split(' ')
    const port = Number(portText)
    requireValid(!extra.length && (port === 0 || (Number.isInteger(port) && port >= 49152 && port <= 65535)))
    if (action === 'status' && !value && !port) {
      for (const a of listAccounts(store.db)) line('#' + a.id + ' ' + a.email + ' ' + a.status)
      line('End of accounts.')
      return
    }
    if (!config.clientId) throw new Failure(409, 'google_not_configured')
    const requestId = action === 'request' ? await input.question('Request ID:\n', { signal }) : undefined
    if (signs.terminal) throw new Failure(409, 'sign_in_busy')
    const pinned = store.policy.owner
    const request = requestId === undefined ? undefined : signs.claim(requestId)
    requireValid(request || (action === 'add' && !value) ||
      (action === 'reconnect' && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))))
    const accountId = request?.accountId ?? (action === 'reconnect' ? Number(value) : undefined)
    const host = hostname().replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 48)
    const operation = accountId ? 'Reconnect #' + accountId + ' ' + store.grant(accountId).email : 'Add Google Calendar'
    line(operation + ' on ' + host + '. Approved readers can read this calendar.')
    if (request) line('Requested by client ' + request.caller + '. Check this ID before continuing.')
    let owner = pinned
    let selected: number | undefined
    if (!owner) {
      const accounts = listAccounts(store.db)
      if (accounts.length) {
        for (const a of accounts) line('#' + a.id + ' ' + a.email)
        selected = Number(await input.question('Choose your Google owner by number:\n', { signal }))
        requireValid(accounts.some((a) => a.id === selected))
        owner = store.grant(selected).sub
      }
      line('Return to this terminal after consent to confirm the first owner.')
    }
    if (signs.terminal || store.policy.owner !== pinned) throw new Failure(409, 'sign_in_busy')
    if (request) signs.claim(request.requestId)
    const login: BrowserLogin = new BrowserLogin(
      { via: port ? 'ssh' : 'local', accountId }, host, '', config, owner,
      () => !signal.aborted && !socket.destroyed && store.policy.owner === pinned &&
        (!request || ((request.status === 'waiting' || request.status === 'open') && request.expiresAt > Date.now() &&
          store.policy.access === 'read' &&
          store.policy.clients.some((c) => c.id === request.caller && c.level === 'read'))),
      async (result, check) => {
        if (!pinned) {
          store.check(result.grant, accountId)
          const identity = selected ? store.grant(selected) : result.grant
          if (selected && identity.sub !== owner) throw new Failure(409, 'wrong_owner')
          const answer = await input.question(
            operation + ' on ' + host + ' for ' + result.grant.email +
            '. Set ' + identity.email + ' as owner and save? Type yes:\n',
            { signal: login.finished.signal }
          )
          check()
          if (answer !== 'yes') throw new Failure(409, 'declined')
        }
        const id = store.save(result.grant, accountId, pinned ? undefined : owner ?? result.grant.sub)
        google.connect(id, result.access)
        return id
      },
      selected ? store.grant(selected).email : undefined
    )
    signs.terminal = { login, owner: pinned }
    if (request) request.direct = login
    signal.addEventListener('abort', () => login.end('cancelled'), { once: true })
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
      line('Open privately in your browser. Close with Ctrl+C.')
      line(login.view().link!)
      while (login.active) {
        await sleep(250, undefined, { signal: login.finished.signal }).catch(() => {})
        if (login.active) login.check()
      }
    } finally {
      login.end('cancelled')
      signs.terminal = undefined
      if (request) signs.finish(request, login)
    }
    if (!login.savedId) throw new Failure(409, login.error ?? login.status)
    line('Saved account ' + login.savedId + '. Checking first sync.')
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
    if (!socket.destroyed) line('Stopped: ' + (error instanceof Failure ? error.code : 'disconnected'))
  } finally {
    input.close()
    socket.end()
  }
}
