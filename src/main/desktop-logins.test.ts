import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { Server } from 'node:net'
import { clipboard, dialog, safeStorage, shell } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteAccount, getAccount, listAccounts, upsertAccount } from './db/accounts'
import { openDb } from './db/db'
import { DesktopLogins } from './desktop-logins'
import { addGoogle } from './google-session'
import { agentName } from './log'
import { watchLog } from './log-lines'
import * as oauth from './providers/google/oauth'
import type { LoginState } from './server/browser-login'
import { exchange } from './server/google'
import { createSyncScheduler } from './sync/scheduler'

vi.hoisted(() => {
  vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_ID', 'fixture')
  vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_SECRET', 'fixture-secret')
})
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  existsSync: vi.fn(() => true),
  readFileSync: () => JSON.stringify({ name: 'Laptop' }),
  writeFileSync: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath: () => 'fixture' },
  net: { fetch: vi.fn() },
  shell: { openExternal: vi.fn() },
  dialog: { showMessageBox: vi.fn(async () => ({ response: 1 })) },
  clipboard: { writeText: vi.fn() },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: vi.fn(async (value: string) => Buffer.from(value)),
    decryptStringAsync: async (bytes: Buffer) => ({ result: bytes.toString() })
  }
}))
vi.mock('./server/google', async (original) => ({
  ...(await original<typeof import('./server/google')>()),
  exchange: vi.fn(),
  renew: async (_: unknown, grant: unknown) => ({
    grant,
    access: { token: 'access', until: Date.now() + 600000 }
  })
}))

const grant = { sub: 'one', email: 'one@example.com', refresh: 'refresh' }
const db = openDb(':memory:')
const syncAccount = vi.fn(async () => {})
const scheduler = createSyncScheduler({
  db,
  syncAccount,
  now: Date.now,
  notify: vi.fn(),
  onNeedsSignIn: vi.fn()
})
const login = new DesktopLogins(db, scheduler)
async function start(via: string, accountId?: number): Promise<LoginState> {
  const state = await login.call(
    'startSignIn',
    'A',
    accountId ? { via, accountId } : { via, provider: 'google' }
  ) as LoginState
  expect(state.link, 'start returns the link').toMatch(/\/signin\/[a-f0-9]{64}$/)
  return state
}
const poll = ({ requestId }: LoginState): Promise<LoginState & { sync?: string }> =>
  login.call('getSignIn', 'A', { requestId }) as Promise<LoginState & { sync?: string }>

function post({ link }: LoginState, body: object, origin = new URL(link!).origin): Promise<Response> {
  const headers = { 'content-type': 'application/json', origin }
  return fetch(link!, { method: 'POST', headers, body: JSON.stringify(body) })
}
// Clicks Sign in with Google. finish also brings Google's reply back.
async function click(request: LoginState): Promise<() => Promise<Response>> {
  const tab = randomUUID()
  const send = (reply?: string): Promise<Response> => post(request, { tab, reply })
  const google = new URL((await (await send()).json()).url).searchParams
  expect(google.get('scope'), 'the first Google page asks for the calendar').toContain('calendar.events')
  return () => send('?code=fixture&state=' + google.get('state'))
}
const finish = async (request: LoginState): Promise<Response> => (await click(request))()

afterEach(() => {
  login.cancel()
  db.exec('DELETE FROM accounts')
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('Windows Google login', () => {
  it('returns the same link from start, retry and poll until it is cancelled', async () => {
    const { requestId, link } = await start('local')
    expect((await start('local')).link, 'retry returns the same link').toBe(link)
    expect((await poll({ requestId } as LoginState)).link, 'poll returns the same link').toBe(link)
    await expect(login.call('getSignIn', 'B', { requestId })).rejects.toThrow('request_not_found')
    expect(shell.openExternal).toHaveBeenCalledTimes(1)
    expect(shell.openExternal).toHaveBeenLastCalledWith(link)
    await login.showLink('A')
    expect(shell.openExternal).toHaveBeenCalledTimes(2)
    expect('link' in await login.call('cancelSignIn', 'A', { requestId })).toBe(false)
    await login.showLink('A')
    expect(shell.openExternal).toHaveBeenCalledTimes(2)
    expect(clipboard.writeText).not.toHaveBeenCalled()
  })
  it.each(['local', 'ssh'])('adds the first account over %s with no login.json', async (via) => {
    vi.mocked(existsSync).mockReturnValueOnce(false)
    vi.mocked(exchange).mockResolvedValue(grant)
    const request = await start(via)
    expect((await finish(request)).status).toBe(200)
    expect(await poll(request), 'saved without a setup file').toMatchObject({ status: 'done', sync: 'ok' })
    expect(listAccounts(db)).toHaveLength(1)
    expect(writeFileSync, 'never write the settings file').not.toHaveBeenCalled()
  })
  it('does not copy a cancelled or replaced SSH request from a stale dialog', async () => {
    const params = { via: 'ssh', provider: 'google' }
    const state = await login.call('startSignIn', 'A', params) as LoginState
    expect(clipboard.writeText).not.toHaveBeenCalled()
    vi.mocked(dialog.showMessageBox).mockImplementationOnce(async () => {
      await login.call('cancelSignIn', 'A', { requestId: state.requestId })
      await login.call('startSignIn', 'A', params)
      return { response: 1, checkboxChecked: false }
    })
    await login.showLink('A')
    expect(vi.mocked(clipboard.writeText).mock.calls.length, 'stale tray dialog cannot copy a link').toBe(0)
  })
  it('logs each step and ending of a login that an agent started', async () => {
    const lines = watchLog()
    vi.mocked(exchange).mockResolvedValue(grant)
    syncAccount.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 50)))
    await agentName.run('Claude', async () => {
      expect((await finish(await start('local'))).status).toBe(200)
      const id = listAccounts(db)[0].id
      await vi.waitFor(() => expect(lines().at(-1)).toContain('first sync'))
      vi.mocked(exchange).mockResolvedValueOnce({ ...grant, sub: 'other' })
      expect((await finish(await start('ssh', id))).status).toBe(409)
      await login.call('cancelSignIn', 'A', { requestId: (await start('local')).requestId })
      await start('local')
      login.cancel('A')
      await start('local')
      login.removed(id)
    })
    const open = 'Login ID: link ready on port N, open until TIME'
    const local = 'Login ID: started with agent Claude (A) over local, new account'
    expect(lines().map((line) => line.replace(/#\d+/, '#N'))).toEqual([
      local,
      open,
      'Login ID: the browser went to Google',
      'Login ID: Google replied with a code',
      'Login ID: code exchange ok, Google account one@example.com',
      'Login ID: trial renewal ok, token lasts 720 s',
      'Login ID: saved account #N one@example.com',
      'Login ID: first sync ok in N s',
      'Login ID: started with agent Claude (A) over ssh, account #N one@example.com',
      open,
      'Login ID: the browser went to Google',
      'Login ID: Google replied with a code',
      'Login ID: code exchange ok, Google account one@example.com, the email matches',
      'Login ID: trial renewal ok, token lasts 720 s',
      'Login ID: failed at save: wrong_account: another Google user ID',
      local,
      open,
      'Login ID: cancelled at browser sign-in: by its caller, and no browser opened the link',
      local,
      open,
      'Login ID: cancelled at browser sign-in: the agent or its access changed, and no browser opened the link',
      local,
      open,
      'Login ID: cancelled at browser sign-in: an account was removed, and no browser opened the link'
    ])
  })
  it('logs how far a login got that nobody finished', async () => {
    const lines = watchLog()
    const cancel = ({ requestId }: LoginState): Promise<object> =>
      login.call('cancelSignIn', 'A', { requestId })
    const forwarded = await start('ssh')
    // As through an SSH command that forwards another port, the browser uses another address.
    const other = forwarded.link!.replace('127.0.0.1', 'localhost')
    expect((await fetch(other)).status).toBe(403)
    await cancel(forwarded)
    const opened = await start('local')
    expect((await fetch(opened.link!)).status).toBe(200)
    await cancel(opened)
    const clicked = await start('local')
    expect((await post(clicked, { tab: randomUUID() }, 'http://example.com')).status).toBe(400)
    await click(clicked)
    expect((await post(clicked, { tab: randomUUID() })).status, 'a second tab').toBe(400)
    const back = await fetch(new URL('/callback?code=fixture', clicked.link!))
    expect(await back.text()).toContain('Keep this tab open.')
    await cancel(clicked)
    const open = 'Login ID: link ready on port N, open until TIME'
    const cancelled = 'Login ID: cancelled at browser sign-in: by its caller, and '
    expect(lines()).toEqual([
      'Login ID: started with agent  (A) over ssh, new account',
      open,
      `Login ID: a browser was refused, it did not use ${new URL(forwarded.link!).host}. The login stays open`,
      cancelled + 'no browser opened the link through SSH',
      'Login ID: started with agent  (A) over local, new account',
      open,
      'Login ID: the browser opened the link',
      cancelled + 'nobody clicked Sign in with Google',
      'Login ID: started with agent  (A) over local, new account',
      open,
      'Login ID: the browser went to Google',
      'Login ID: another browser tab was refused. The login stays open',
      'Login ID: the browser came back from Google',
      cancelled + 'no reply from Google arrived'
    ])
  })
  it('accepts a login without the box for calendar labels', async () => {
    const { renew } = await vi.importActual<typeof import('./server/google')>('./server/google')
    const scope = ['openid', 'email', ...oauth.GOOGLE_SCOPES].join(' ')
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({ access_token: 'access', expires_in: 3600, scope })
    )
    const client = { clientId: 'fixture', clientSecret: 'fixture-secret', windows: true }
    expect((await renew(client, grant, AbortSignal.timeout(1000))).access.token).toBe('access')
  })
  it('logs why a login could not open', async () => {
    const lines = watchLog()
    vi.mocked(shell.openExternal).mockRejectedValueOnce(
      new Error('Failed to open: http://127.0.0.1:1/signin/private')
    )
    await expect(start('local')).rejects.toThrow('login_unavailable')
    vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server) {
      const error = Object.assign(new Error('listen EACCES 127.0.0.1'), { code: 'EACCES' })
      queueMicrotask(() => this.emit('error', error))
      return this
    })
    await expect(start('local')).rejects.toThrow('callback_unavailable')
    const local = 'Login ID: started with agent  (A) over local, new account'
    expect(lines()).toEqual([
      local,
      'Login ID: link ready on port N, open until TIME',
      expect.stringMatching(
        /^Login ID: cancelled at browser sign-in: could not open it: Error at \S*desktop-logins\.test\.ts:\d+, and no browser opened the link$/
      ),
      local,
      'Login ID: failed at browser sign-in: EACCES: listen EACCES 127.0.0.1'
    ])
  })
  it('stops a reconnect when its account is removed and still allows Add', async () => {
    vi.mocked(exchange).mockResolvedValue(grant)
    const request = await start('local')
    expect((await finish(request)).status).toBe(200)
    const id = (await poll(request)).accountId!
    const reconnect = await start('local', id)
    deleteAccount(db, id)
    login.removed(id)
    expect((await poll(reconnect)).status).toBe('cancelled')
    expect((await finish(await start('local'))).status).toBe(200)
  })
  it('does not re-add a removed account through a pending Add', async () => {
    vi.mocked(exchange).mockResolvedValue(grant)
    const id = upsertAccount(db, 'google', grant.email, Buffer.from('old'), Date.now())
    const request = await start('local')
    deleteAccount(db, id)
    login.removed(id)
    await finish(request).catch(() => {})
    expect(listAccounts(db), 'removed during sign-in').toHaveLength(0)
  })
  it('retains the Google ID through a normal window reconnect', async () => {
    vi.mocked(exchange).mockResolvedValue(grant)
    const request = await start('local')
    expect((await finish(request)).status).toBe(200)
    const saved = await poll(request)
    vi.spyOn(oauth, 'signInGoogle').mockImplementationOnce(async (_, deps, signal) =>
      deps.save(
        {
          email: grant.email,
          sub: grant.sub,
          refreshToken: 'new',
          accessToken: 'new',
          expiresAt: 0
        },
        signal
      )
    )
    await addGoogle(db, new AbortController().signal, grant.email)
    vi.mocked(exchange).mockResolvedValueOnce({ ...grant, sub: 'other' })
    expect((await finish(await start('local', saved.accountId))).status).toBe(409)
  })
  it.each(['local', 'ssh'])('saves and reconnects only the same identity over %s', async (via) => {
    vi.mocked(exchange).mockResolvedValue(grant)
    const request = await start(via)
    expect(await (await fetch(request.link!)).text()).toContain('on Laptop')
    expect(request.link?.endsWith(request.requestId), 'Windows request ID cannot open the browser').toBe(false)
    await expect(login.call('getSignIn', 'B', { requestId: request.requestId })).rejects.toThrow(
      'request_not_found'
    )
    expect((await finish(request)).status).toBe(200)
    const saved = await poll(request)
    expect(saved).toMatchObject({ status: 'done', sync: 'ok' })
    expect(syncAccount).toHaveBeenCalledWith(expect.objectContaining({ id: saved.accountId }))
    expect(getAccount(db, saved.accountId!)?.lastSyncAt).toBeGreaterThan(0)
    await expect(fetch(request.link!)).rejects.toThrow()
    const original = getAccount(db, saved.accountId!)!.secret
    const wrong = await start(via, saved.accountId)
    vi.mocked(exchange).mockResolvedValueOnce({ ...grant, sub: 'other' })
    expect((await finish(wrong)).status).toBe(409)
    expect((await poll(wrong)).error).toBe('wrong_account')
    expect(getAccount(db, saved.accountId!)!.secret).toEqual(original)
    const again = await start(via, saved.accountId)
    expect((await finish(again)).status).toBe(200)
    expect((await poll(again)).accountId).toBe(saved.accountId)
    expect(listAccounts(db)).toHaveLength(1)
  })
  it('refuses a revoked login even during Windows encryption', async () => {
    vi.mocked(exchange).mockResolvedValue(grant)
    const request = await start('local')
    const reached = Promise.withResolvers<void>()
    vi.mocked(safeStorage.encryptStringAsync).mockImplementationOnce(async () => {
      login.cancel('A')
      reached.resolve()
      return Buffer.from('cancelled')
    })
    await finish(request).catch(() => {})
    await reached.promise
    expect(listAccounts(db), 'revoked before save').toHaveLength(0)
  })
  it('preserves a legacy grant when the selected email differs', async () => {
    const old = Buffer.from('legacy')
    const accountId = upsertAccount(db, 'google', 'original@example.com', old, Date.now())
    vi.mocked(exchange).mockResolvedValue(grant)
    const request = await start('local', accountId)
    expect((await finish(request)).status).toBe(409)
    expect(getAccount(db, accountId)!.secret).toEqual(new Uint8Array(old))
  })
})
