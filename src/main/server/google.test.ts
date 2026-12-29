import { randomBytes } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { afterEach, expect, it, onTestFinished, vi, type Mock } from 'vitest'
import { listCalendars, syncCalendarList } from '../db/accounts'
import { openDb } from '../db/db'
import { agentApi, type Body } from './api'
import * as browser from './browser'
import { BrowserLogin } from './browser-login'
import { Google } from './google'
import { hash, randomToken, Store } from './store'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps concurrent Google replies separate and reuses the SSH port after cancellation', async () => {
  const start = async (): Promise<{ login: BrowserLogin; callback: URL }> => {
    const login = new BrowserLogin({ via: 'local' }, '', { clientId: 'test', clientSecret: 'test' }, async () => 1)
    onTestFinished(() => login.cancel('test ended'))
    const { link, port } = await login.direct('')
    const args = new URL(link).searchParams
    const callback = new URL(args.get('redirect_uri')!)
    expect(callback.href).toBe(`http://127.0.0.1:${port}/callback`)
    callback.searchParams.set('state', args.get('state')!)
    callback.searchParams.set('error', 'access_denied')
    return { login, callback }
  }
  const first = await start()
  expect(first.callback.port).toBe('47181')
  const other = await start()
  expect(other.callback.port).not.toBe('47181')
  first.login.cancel('replaced')
  const next = await start()
  expect(next.callback.port).toBe('47181')
  expect(await (await fetch(first.callback)).text()).toContain('This address belongs to another link')
  expect(next.login.active).toBe(true)
  expect(await (await fetch(next.callback)).text()).toContain('Access was not allowed at Google')
  expect(other.login.active).toBe(true)
  await expect(other.login.reply(other.callback.searchParams, other.callback.origin + '/callback'))
    .rejects.toMatchObject({ code: 'consent_failed' })
})

function writer(outlook = false): {
  store: Store
  add(name: string): number
  work: number
  reopen(): Store
  create(): Promise<object>
  call(name: string, body: Body): Promise<object>
  send: Mock<(init: RequestInit) => Response>
  renew: Mock<() => Response>
} {
  const db = openDb(':memory:')
  const config = { clientId: 'test', clientSecret: 'test' }
  const key = randomBytes(32)
  const store = new Store(db, key, config.clientId, true)
  const reopen = (): Store => new Store(db, key, config.clientId, false)
  const google = new Google(store, config)
  vi.spyOn(google, 'sync').mockImplementation(() => {})
  onTestFinished(() => {
    google.stop()
    db.close()
  })
  const token = randomToken()
  store.change(({ clients }) => {
    clients.push({ id: 'one', digest: hash(token), name: 'Codex', level: 'full', program: false })
  })
  const add = (name: string): number => {
    const email = name + '@example.com'
    const id = outlook ? store.saveOutlook(email, []) : store.save({ sub: name, email, refresh: 'fixture', editable: true })
    syncCalendarList(db, id, [{
      name, remoteId: name, color: '#000000', canEdit: true, isPrimary: true, defaultReminders: [], conference: null
    }])
    return id
  }
  const work = add('Work')
  const api = agentApi(store, google, randomToken())
  const call = (name: string, body: Body): Promise<object> =>
    api({ url: '/v1/' + name, method: 'POST', headers: { authorization: 'Bearer ' + token } } as IncomingMessage, body)
  const input = { calendarId: listCalendars(db)[0].id, title: 'Focus', start: 1000, end: 2000 }
  const create = (): Promise<object> => call('createEvent', { input })
  const send = vi.fn((init: RequestInit) => Response.json(JSON.parse(init.body as string, (_, v) => v ?? undefined)))
  const renew = vi.fn(() => Response.json({ access_token: 'fixture', expires_in: 3600 }))
  vi.stubGlobal('fetch', async (url: string, { method, body }: RequestInit) =>
    url.endsWith('/token') ? renew() : send({ method, body }))
  return { store, add, work, reopen, create, call, send, renew }
}

it('rejects a saved calendar ID after replacing the account', async () => {
  const { store, add, work, reopen, create, send } = writer()
  store.remove(work)
  reopen()
  add('Home')
  await expect(create()).rejects.toThrow('This calendar no longer exists')
  expect(send).not.toHaveBeenCalled()
})

it('stops a write if the agent is removed during renewal', async () => {
  const { store, create, send, renew } = writer()
  renew.mockImplementationOnce(() => {
    store.change(({ clients }) => { clients.pop() })
    return Response.json({ access_token: 'fixture', expires_in: 3600 })
  })
  const result = await create().catch((error) => error)
  expect(renew).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
  expect(result).toMatchObject({
    status: 409, code: 'access_changed', message: expect.stringContaining('No change was made')
  })
})

it('also checks access after Outlook renews in its browser', async () => {
  const { store, create, send } = writer(true)
  const open = vi.spyOn(browser, 'openBrowser').mockImplementationOnce(async ({ onToken }) => ({
    gone: new Promise<string>(() => {}),
    host: () => 'outlook.cloud.microsoft',
    open: async () => {
      store.change(({ clients }) => { clients.pop() })
      onToken({ upn: 'Work@example.com', raw: 'fixture', exp: Date.now() + 3600000, anchor: '', tid: '' })
    },
    input: vi.fn(), resize: vi.fn(), cookies: async () => [], close: async () => {}
  }))
  const result = await create().catch((error) => error)
  expect(open).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
  expect(result).toMatchObject({ status: 409, code: 'access_changed' })
})

it('reports an uncertain result without inviting a retry after an in-flight downgrade', async () => {
  const { store, create, send } = writer()
  send.mockImplementationOnce((init) => {
    store.change(({ clients }) => { clients[0].level = 'read' })
    return Response.json(JSON.parse(init.body as string, (_, v) => v ?? undefined))
  })
  await expect(create()).rejects.toMatchObject({
    status: 409, code: 'access_changed', message: expect.stringContaining('may have')
  })
  expect(send).toHaveBeenCalledOnce()
})

it('checks access again before retrying a refused send', async () => {
  const { store, create, send } = writer()
  send.mockImplementationOnce(() => {
    store.change(({ clients }) => { clients.pop() })
    return new Response(null, { status: 401 })
  })
  const result = await create().catch((error) => error)
  expect(send).toHaveBeenCalledOnce()
  expect(result).toMatchObject({ status: 409, code: 'access_changed' })
})

it('reports a saved edit when the second color request fails and hides raw provider errors', async () => {
  const { create, call, send } = writer()
  const { result } = await create() as { result: { id: number } }
  send.mockReturnValueOnce(Response.json({ etag: 'version' }))
  send.mockImplementation(() => Response.json({ error: { status: 'private' } }, { status: 400 }))
  await expect(call('updateEvent', { eventId: result.id, patch: { title: 'Changed', colorKey: '1' } }))
    .rejects.toThrow('The event was saved, but its color could not be changed.')
  expect(send.mock.calls.map(([init]) => init.method)).toEqual(['POST', 'PATCH', 'PATCH'])
  await expect(create()).rejects.toThrow('The calendar provider did not complete the request.')
})

it('keeps an older Google login readable and requires new consent even for a full agent', async () => {
  const db = openDb(':memory:')
  const config = { clientId: 'test', clientSecret: 'test' }
  const store = new Store(db, randomBytes(32), config.clientId, true)
  const email = 'one@example.com'
  const id = store.save({ sub: 'one', email, refresh: 'old' })
  const token = randomToken()
  store.change(({ clients }) => {
    clients.push({ id: 'one', digest: hash(token), name: 'Codex', level: 'full', program: false })
  })
  const google = new Google(store, config)
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push(init.method ?? 'GET')
    if (url.endsWith('/token'))
      return Response.json({
        access_token: 'fixture',
        refresh_token: 'rotated',
        expires_in: 3600,
        scope: 'openid email https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/calendar.calendarlist.readonly'
      })
    if (url.includes('/calendarList?'))
      return Response.json({ items: [{ id: email, accessRole: 'owner', primary: true }], nextSyncToken: 'list' })
    return Response.json({ items: [], nextSyncToken: 'events' })
  })
  try {
    await google.syncAccount(id)
    expect(google.current(id)).toBe(true)
    expect(store.grant(id)).toEqual({ sub: 'one', email, refresh: 'rotated' })
    const [calendar] = listCalendars(db)
    expect(calendar.canEdit).toBe(false)
    const api = agentApi(store, google, randomToken())
    const call = (name: string, body = {}): Promise<object> =>
      api({ url: '/v1/' + name, method: 'POST', headers: { authorization: 'Bearer ' + token } } as IncomingMessage, body)
    expect(await call('listCalendars')).toMatchObject({ result: [{ canEdit: false }] })
    const input = { calendarId: calendar.id, title: 'Focus', start: 1000, end: 2000 }
    await expect(call('createEvent', { input })).rejects.toMatchObject({
      code: 'read_only_login',
      message: expect.stringContaining('busy-peasy login google one@example.com')
    })
    expect(calls).toEqual(['POST', 'GET', 'GET'])
  } finally {
    google.stop()
    db.close()
  }
})
