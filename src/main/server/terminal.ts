import type { Socket } from 'node:net'
import { hostname } from 'node:os'
import { createInterface } from 'node:readline/promises'
import { baseName } from '../../shared/approval'
import type { Account } from '../../shared/api'
import { isTwin, sameName } from '../agent'
import { listAccounts } from '../db/accounts'
import { cause, log } from '../log'
import { emailLogin, type Logins } from './email-login'
import type { Google, OAuthClient } from './google'
import { command, explain, Failure, label, loginCommand, type Client, type Store } from './store'

// One command of the user (resources/busy-peasy.mjs).
export interface Request {
  command: 'login' | 'disconnect' | 'allow' | 'remove' | 'status'
  // Of an agent.
  name?: string
  email?: string
  address?: string
  outlook?: true
  terminal: boolean
}

// Replies are JSON lines. The last one has the exit code.
export type Say = (text: string, more?: { ask?: true; code?: number }) => void

const unknown = (name: string): string =>
  `No agent is named "${name}". To see the names, run: ${command} status\n`

function question({ name, program }: Client, clients: Client[]): string {
  const others = clients.filter((c) => c.name !== name)
  return (
    `"${name}" asks to read your calendars.\n` +
    (program
      ? 'It would get only titles, times and the names of guests. It cannot change anything.\n'
      : 'It could read all events of all accounts in Busy Peasy on this server. It cannot change them.\n') +
    `Allow it only if you just started this ${program ? 'app' : 'agent'}.\n` +
    (isTwin(name, others)
      ? `You already have an agent named "${baseName(name)}". If you did not start a second one, choose Cancel.\n`
      : '') +
    '  a = Allow read only\n  c = Cancel\n'
  )
}

// Without a name it asks about each agent that waits, the oldest one first.
async function allow(
  name: string | undefined,
  store: Store,
  say: Say,
  answer: () => Promise<string>
): Promise<void> {
  const { clients } = store.policy
  const chosen = clients.filter((c) =>
    name === undefined ? c.level === 'pending' : sameName(c.name, name)
  )
  if (!chosen.length)
    return say(
      name === undefined
        ? 'No agent is waiting. Let the agent try again, then run this command again.\n'
        : unknown(name),
      { code: 1 }
    )
  for (const client of chosen) {
    if (client.level === 'read' || client.level === 'calendar') {
      say(`"${client.name}" can read your calendars already.\n`)
      continue
    }
    let key = ''
    while (key !== 'a' && key !== 'c') {
      say(question(client, clients), { ask: true })
      key = (await answer()).trim().toLowerCase()
    }
    const allowed = client.program ? 'calendar' : 'read'
    store.change((policy) => {
      const saved = policy.clients.find((c) => c.id === client.id)
      if (saved) saved.level = key === 'a' ? allowed : 'off'
    })
    log(
      label(client) +
        (key === 'c' ? ': denied' : ': allowed, ' + (client.program ? 'summaries' : 'read only'))
    )
    say(
      key === 'a'
        ? `"${client.name}" can read your calendars now.\n`
        : `"${client.name}" cannot read your calendars. Changed your mind? Run: ${command} allow "${client.name}"\n`
    )
  }
  say('', { code: 0 })
}

function remove(name: string, store: Store, say: Say): void {
  const client = store.policy.clients.find((c) => sameName(c.name, name))
  if (!client) return say(unknown(name), { code: 1 })
  store.change((policy) => {
    policy.clients = policy.clients.filter((c) => c.id !== client.id)
  })
  log(label(client) + ': removed')
  say(
    `"${client.name}" cannot read your calendars any more. If it tries again, it must ask you.\n`,
    { code: 0 }
  )
}

const time = (ms: number): string =>
  new Date(ms).toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  })

function accountState({ provider, email, status, lastSyncAt }: Account): string {
  if (status === 'needs-sign-in') return 'THE LOGIN HAS ENDED. Run: ' + loginCommand(provider, email)
  const last = lastSyncAt ? 'synced ' + time(lastSyncAt) : 'not synced yet'
  if (status === 'error') return `the last sync failed, it tries again every two minutes. Before that: ${last}`
  return last
}

function clientState({ name, level }: Client): string {
  if (level === 'pending') return `waiting for you. Run: ${command} allow`
  if (level === 'off') return `cannot read. To allow it, run: ${command} allow "${name}"`
  return level === 'read' ? 'can read' : 'can read titles, times and the names of guests'
}

function status(store: Store, { outlook }: Logins, version: string): string {
  const accounts = listAccounts(store.db).map(
    (a) => `${a.email} (${a.provider === 'outlook' ? 'Outlook' : 'Google'}): ${accountState(a)}`
  )
  if (!accounts.length)
    accounts.push(`None yet. Add one: ${command} login name@gmail.com, or for Outlook: ${command} login outlook`)
  if (outlook?.active) accounts.push(`Outlook sign-in: open until ${time(outlook.expiresAt)}`)
  else if (outlook && !outlook.savedId)
    accounts.push('Outlook sign-in: ' + (outlook.message ?? explain(outlook.error ?? outlook.status)))
  const agents = store.policy.clients.map((c) => c.name + ': ' + clientState(c))
  if (!agents.length) agents.push('None yet. An agent asks when it reads your calendars for the first time.')
  return [
    `Busy Peasy ${version} runs on ${hostname()}.`,
    '',
    'Accounts',
    ...accounts.map((line) => '  ' + line),
    '',
    'Agents',
    ...agents.map((line) => '  ' + line),
    ''
  ].join('\n')
}

// Only this user can open the socket.
export async function terminal(
  socket: Socket,
  logins: Logins,
  client: OAuthClient,
  store: Store,
  google: Google,
  version: string
): Promise<void> {
  const input = createInterface({ input: socket, output: socket, terminal: false })
  const stopped = new AbortController()
  const { signal } = stopped
  socket.on('error', () => socket.destroy())
  input.on('error', () => socket.destroy())
  for (const end of [socket, input]) end.once('close', () => stopped.abort())
  socket.setTimeout(11 * 60_000, () => socket.destroy())
  const say: Say = (text, more) => {
    if (!socket.destroyed) socket.write(JSON.stringify({ text, ...more }) + '\n')
  }
  try {
    const request = JSON.parse(await input.question('', { signal })) as Request
    if (request.command === 'status') say(status(store, logins, version), { code: 0 })
    else if (request.command === 'allow')
      await allow(request.name, store, say, () => input.question('', { signal }))
    else if (request.command === 'remove') remove(request.name!, store, say)
    else await emailLogin(request, input, socket, say, logins, client, store, google)
  } catch (error) {
    // The user stopped the command.
    if (signal.aborted) return
    log('Command failed: ' + cause(error))
    say((error instanceof Failure ? error.message : 'The command failed. The log has the reason.') + '\n', {
      code: 1
    })
  } finally {
    input.close()
    socket.end()
  }
}
