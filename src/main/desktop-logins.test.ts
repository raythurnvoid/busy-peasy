import { randomUUID } from 'node:crypto'
import { clipboard, dialog, safeStorage, shell } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteAccount, getAccount, listAccounts, upsertAccount } from './db/accounts'
import { openDb } from './db/db'
import { DesktopLogins } from './desktop-logins'
import { addGoogle, withGoogle } from './google-session'
import * as oauth from './providers/google/oauth'
import type { LoginState } from './server/browser-login'
import { exchange } from './server/google'
import { createSyncScheduler } from './sync/scheduler'

const settings = vi.hoisted(() => {
  vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_ID', 'fixture')
  vi.stubEnv('MAIN_VITE_GOOGLE_CLIENT_SECRET', 'fixture-secret')
  return {
    server: 'https://private.example.com',
    ownerAccountId: undefined as number | undefined,
    public: 'https://public.example.com',
    name: 'Laptop',
    owner: 'owner',
    key: 'a'.repeat(64)
  }
})
vi.mock('node:fs', async (original) => ({
  ...(await original<typeof import('node:fs')>()),
  readFileSync: () => JSON.stringify(settings)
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
  verifyOwner: vi.fn(),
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
  expect(!state.link, 'Windows start never returns a private link').toBe(true)
  if (via !== 'local') await login.showForOwner('A')
  const link = via === 'local' ? vi.mocked(shell.openExternal).mock.lastCall?.[0] : vi.mocked(clipboard.writeText).mock.lastCall?.[0]
  expect(!!link, 'the Windows owner can continue sign-in').toBe(true)
  return { ...state, link }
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
  const code = async (res: Response): Promise<string> =>
    '?code=fixture&state=' + new URL((await res.json()).url).searchParams.get('state')
  return send(await code(await send(await code(await send()))))
}

afterEach(() => {
  settings.ownerAccountId = undefined
  login.cancel()
  db.exec('DELETE FROM accounts')
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('Windows Google login', () => {
  it('keeps the URL out of retries and polls and only reopens from the tray', async () => {
    const { requestId } = await start('local')
    const retry = await login.call('startSignIn', 'A', { via: 'local', provider: 'google' }) as LoginState
    expect(retry.requestId).toBe(requestId)
    expect('link' in retry || 'link' in await poll(retry)).toBe(false)
    expect(shell.openExternal).toHaveBeenCalledTimes(1)
    await login.showForOwner('A')
    expect(shell.openExternal).toHaveBeenCalledTimes(2)
    expect('link' in await login.call('cancelSignIn', 'A', { requestId })).toBe(false)
    await login.showForOwner('A')
    expect(shell.openExternal).toHaveBeenCalledTimes(2)
    expect(clipboard.writeText).not.toHaveBeenCalled()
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
    await login.showForOwner('A')
    expect(vi.mocked(clipboard.writeText).mock.calls.length, 'stale tray dialog cannot copy a link').toBe(0)
  })
  it('uses the saved owner and stops when the owner is removed', async () => {
    vi.mocked(exchange).mockResolvedValue(grant)
    const request = await start('local')
    expect((await finish(request)).status).toBe(200)
    const id = (await poll(request)).accountId!
    settings.ownerAccountId = id
    const reconnect = await start('local', id)
    deleteAccount(db, id)
    login.removed(id)
    expect((await poll(reconnect)).status).toBe('cancelled')
    await expect(start('local')).rejects.toThrow('owner_not_configured')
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
  it.each(['private', 'public'] as const)(
    'collects a %s login only on the private channel, then renews',
    async (via) => {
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
        .mockResolvedValueOnce(Response.json({ ...state, status: 'done', result }))
        .mockResolvedValueOnce(Response.json({}))
        .mockResolvedValueOnce(
          Response.json({
            ...result,
            grant: { ...result.grant, refresh: 'changed' },
            access: { token: 'renewed', until: 0 }
          })
        )
      const request = await start(via)
      expect(request.requestId === requestId, 'keep the Windows relay ID private').toBe(false)
      expect(request.link === state.link).toBe(true)
      expect('link' in await poll(request)).toBe(false)
      await vi.waitFor(async () => expect((await poll(request)).status).toBe('done'), {
        timeout: 4500
      })
      const saved = await poll(request)
      expect(saved.sync).toBe('ok')
      expect(JSON.stringify(saved)).not.toContain('refresh')
      const id = saved.accountId!
      expect(await withGoogle(db, id, (deps) => deps.getAccessToken())).toBe('renewed')
      expect(Buffer.from(getAccount(db, id)!.secret!).toString()).toContain('changed')
      expect(broker.mock.calls.map(([url]) => url)).toEqual(
        ['start', 'poll', 'poll', 'ack', 'renew'].map(
          (route) => settings.server + '/windows/' + route
        )
      )
      for (const [, init] of broker.mock.calls) expect(init?.redirect).toBe('error')
    }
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
