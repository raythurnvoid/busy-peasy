import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { Server } from 'node:net'
import { clipboard, dialog, safeStorage, shell } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteAccount, getAccount, listAccounts, upsertAccount } from './db/accounts'
import { openDb } from './db/db'
import { DesktopLogins } from './desktop-logins'
import { addGoogle, withGoogle } from './google-session'
import { agentName } from './log'
import { watchLog } from './log-lines'
import * as oauth from './providers/google/oauth'
import type { LoginState } from './server/browser-login'
import { exchange } from './server/google'
import { createSyncScheduler } from './sync/scheduler'

const settings = vi.hoisted(() => {
  vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_ID', 'fixture')
  vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_SECRET', 'fixture-secret')
  return {
    server: 'https://private.example.com',
    public: 'https://public.example.com',
    name: 'Laptop',
    // Version 0.5.19 needed one of these two fields.
    owner: 'retired',
    ownerAccountId: 99,
    key: 'a'.repeat(64)
  }
})
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  existsSync: vi.fn(() => true),
  readFileSync: () => JSON.stringify(settings),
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

async function finish(request: LoginState): Promise<Response> {
  const link = request.link!
  const tab = randomUUID()
  const send = (reply?: string): Promise<Response> =>
    fetch(link, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: new URL(link).origin },
      body: JSON.stringify({ tab, reply })
    })
  const google = new URL((await (await send()).json()).url).searchParams
  expect(google.get('scope'), 'the first Google page asks for the calendar').toContain('calendar.events')
  return send('?code=fixture&state=' + google.get('state'))
}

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
  it('refuses a remote route with no login.json', async () => {
    vi.mocked(existsSync).mockReturnValueOnce(false)
    await expect(start('private')).rejects.toThrow('login_not_configured')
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
  it.each([['private', 0], ['public', 0], ['public', 1]] as const)(
    'collects a %s login only on the private channel with %i saved accounts, then renews',
    async (via, existing) => {
      if (existing) upsertAccount(db, 'google', 'other@example.com', Buffer.from('other'), Date.now())
      const origin = via === 'private' ? settings.server : settings.public
      const requestId = '1'.repeat(64)
      const state = {
        requestId,
        via,
        status: 'waiting',
        expiresAt: Date.now() + 600000,
        link: origin + '/signin/' + requestId
      }
      const result = {
        grant: { ...grant, webClient: 'fixture-web' },
        access: { token: 'first', until: 0 }
      }
      const broker = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json(state))
        .mockRejectedValueOnce(new TypeError('connection reset'))
        .mockResolvedValueOnce(Response.json({ ...state, status: 'open', link: undefined }))
        .mockResolvedValueOnce(Response.json({ ...state, status: 'done', link: undefined, result }))
        .mockResolvedValueOnce(Response.json({}))
        .mockResolvedValueOnce(
          Response.json({
            ...result,
            grant: { ...result.grant, refresh: 'changed' },
            access: { token: 'renewed', until: 0 }
          })
        )
      const request = await start(via)
      expect(request.link).toBe(state.link)
      expect((await poll(request)).link, 'poll returns the relay link').toBe(state.link)
      expect(Object.keys(JSON.parse(String(broker.mock.calls[0][1]?.body))).sort(), 'start sends no retired field')
        .toEqual(['callerId', 'name', 'provider', 'via'])
      await vi.waitFor(async () => expect((await poll(request)).status).toBe('open'), { timeout: 4500 })
      expect((await poll(request)).link, 'an open link is not offered again').toBeUndefined()
      await vi.waitFor(async () => expect((await poll(request)).status).toBe('done'), {
        timeout: 4500
      })
      const saved = await poll(request)
      expect(saved.sync).toBe('ok')
      expect(listAccounts(db), 'the relay Add is saved').toHaveLength(existing + 1)
      expect(JSON.stringify(saved)).not.toContain('refresh')
      const id = saved.accountId!
      expect(await withGoogle(db, id, (deps) => deps.getAccessToken())).toBe('renewed')
      expect(Buffer.from(getAccount(db, id)!.secret!).toString()).toContain('changed')
      expect(broker.mock.calls.map(([url]) => url)).toEqual(
        ['start', 'poll', 'poll', 'poll', 'ack', 'renew'].map(
          (route) => settings.server + '/windows/' + route
        )
      )
      for (const [, init] of broker.mock.calls) expect(init?.redirect).toBe('error')
    },
    10000
  )
  it('refuses a broker link to an unexpected site', async () => {
    const requestId = '1'.repeat(64)
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        Response.json({
          requestId,
          via: 'private',
          status: 'waiting',
          expiresAt: Date.now() + 600000,
          link: settings.public + '/signin/' + requestId
        })
      )
      .mockResolvedValue(Response.json({}))
    await expect(start('private')).rejects.toThrow('invalid_login')
  })
})
