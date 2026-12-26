import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Api } from '../shared/api'
import type { ApprovalRequest } from '../shared/approval'
import { askApproval, askingUser, registerApi, writesDone } from './ipc'

const ipc = vi.hoisted(() => ({ handle: vi.fn(), on: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: ipc, BrowserWindow: { getAllWindows: () => [] } }))

// Calls one Api method the way our page does, from the dev origin.
function call(
  api: Partial<Api>,
  name: keyof Api,
  arg: unknown = { id: 1, key: 'one', version: null, time: '', consent: '' }
): Promise<unknown> {
  registerApi(api as Api, 'http://localhost:5173/')
  return ipc.handle.mock.lastCall![1]({ senderFrame: { origin: 'http://localhost:5173' } }, name, [
    arg
  ])
}

it.each(['getEventDetails', 'getSeries', 'updateEvent', 'deleteEvent', 'respondEvent'] as const)(
  'refuses a bare event number from the page for %s',
  (name) => {
    const method = vi.fn()
    expect(() => call({ [name]: method }, name, 1)).toThrow('Missing event reference')
    expect(method).not.toHaveBeenCalled()
  }
)

// Quit waits on writesDone: true once it has given up or the writes are done.
function waiting(ms: number): () => boolean {
  let done = false
  void writesDone(ms).then(() => (done = true))
  return () => !done
}

describe('writesDone', () => {
  afterEach(() => vi.useRealTimers())

  it('waits for a delete in progress', async () => {
    vi.useFakeTimers()
    let finish!: () => void
    const result = call({ deleteEvent: () => new Promise<void>((r) => (finish = r)) }, 'deleteEvent')
    const stillWaiting = waiting(1000)
    await vi.advanceTimersByTimeAsync(10)
    expect(stillWaiting()).toBe(true)
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(stillWaiting()).toBe(false)
    await result
  })

  it('lets a failed answer go without an unhandled rejection', async () => {
    const result = call({ respondEvent: () => Promise.reject(new Error('Offline')) }, 'respondEvent')
    await expect(result).rejects.toThrow('Offline')
    await writesDone(1000)
  })

  it.each(['createEvent', 'updateEvent'] as const)('waits for %s in progress', async (name) => {
    vi.useFakeTimers()
    let finish!: () => void
    const result = call({ [name]: () => new Promise<void>((r) => (finish = r)) }, name)
    const stillWaiting = waiting(1000)
    await vi.advanceTimersByTimeAsync(10)
    expect(stillWaiting()).toBe(true)
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(stillWaiting()).toBe(false)
    await result
  })

  it('never waits for a sync', async () => {
    vi.useFakeTimers()
    call({ syncNow: () => new Promise(() => {}) }, 'syncNow')
    const stillWaiting = waiting(1000)
    await vi.advanceTimersByTimeAsync(0)
    expect(stillWaiting()).toBe(false)
  })

  it('gives up at its time limit', async () => {
    vi.useFakeTimers()
    let finish!: () => void
    const result = call({ deleteEvent: () => new Promise<void>((r) => (finish = r)) }, 'deleteEvent')
    const stillWaiting = waiting(50)
    await vi.advanceTimersByTimeAsync(49)
    expect(stillWaiting()).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(stillWaiting()).toBe(false)
    finish()
    await result
  })
})

describe('askApproval', () => {
  afterEach(() => vi.useRealTimers())

  const request: Omit<ApprovalRequest, 'id'> = { name: 'Claude Code', twin: false, trayAccess: 'full' }
  const appFrame = { origin: 'http://localhost:5173' }

  // A page: send records what main sends; destroy() closes it.
  type Page = { send: Mock; once: Mock; off: Mock; isDestroyed(): boolean; destroy(): void }
  function page(): Page {
    let destroyed = (): void => {}
    return {
      send: vi.fn(),
      once: vi.fn((_: string, f: () => void) => (destroyed = f)),
      off: vi.fn(),
      isDestroyed: () => false,
      destroy: () => destroyed()
    }
  }

  // Opens a prompt on a page, and gives the page's ready and answer messages.
  function open(
    contents = page(),
    signal = new AbortController().signal,
    asked = request
  ): {
    contents: Page
    // The id that main sent to the page with this question.
    id: string
    answered(): Promise<unknown>
    ready(sender?: unknown): void
    answer(id: unknown, value: unknown, event?: object): void
  } {
    vi.useFakeTimers()
    registerApi({} as Api, 'http://localhost:5173/')
    const on = (channel: string): ((...args: unknown[]) => void) => ipc.on.mock.calls.findLast(([c]) => c === channel)![1]
    let answer: unknown = 'none'
    void askApproval(contents as never, asked, signal).then((a) => (answer = a))
    return {
      contents,
      id: contents.send.mock.lastCall![1].id,
      answered: async () => (await vi.advanceTimersByTimeAsync(0), answer),
      ready: (sender: unknown = contents) => on('agent-approval-ready')({ sender }),
      answer: (id: unknown, value: unknown, event: object = {}) =>
        on('agent-approval-answer')({ sender: contents, senderFrame: appFrame, ...event }, id, value)
    }
  }

  it('sends the prompt, and again when the page is ready (after a start or a reload)', () => {
    const prompt = open()
    expect(prompt.contents.send).toHaveBeenCalledWith('agent-approval', { ...request, id: prompt.id })
    prompt.ready()
    prompt.ready(page())
    expect(prompt.contents.send).toHaveBeenCalledTimes(2)
    prompt.contents.destroy()
  })

  it.each(['remove', 'password'] as const)(
    'protects %s from early, wrong-page and stale answers',
    async (kind) => {
      vi.useFakeTimers()
      registerApi({} as Api, 'http://localhost:5173/')
      const contents = page()
      const answer = ipc.on.mock.calls.findLast(([name]) => name === 'agent-approval-answer')![1]
      const result = askApproval(
        contents as never,
        { kind, provider: 'outlook', email: 'me@example.com' },
        () => true
      )
      const id = contents.send.mock.lastCall![1].id
      const event = { sender: contents, senderFrame: appFrame }
      answer(event, id, true)
      expect(askingUser()).toBe(true)
      vi.advanceTimersByTime(1000)
      answer(event, 'previous', true)
      answer({ ...event, sender: page() }, id, true)
      answer(event, id, 'full')
      expect(askingUser()).toBe(true)
      answer(event, id, false)
      expect(await result).toBe(false)
      expect(askingUser()).toBe(false)
    }
  )

  it('clears a lost discard on reload but keeps a protected question above Microsoft', async () => {
    const questionOpen = vi.fn()
    registerApi({ questionOpen } as unknown as Api, 'http://localhost:5173/')
    const contents = page()
    const ready = ipc.on.mock.calls.findLast(([name]) => name === 'agent-ready')![1]
    const event = { sender: contents, senderFrame: appFrame }
    ready(event)
    expect(questionOpen).toHaveBeenLastCalledWith(false)
    const prompt = askApproval(contents as never, request, new AbortController().signal)
    ready(event)
    contents.destroy()
    await prompt
    expect(questionOpen).toHaveBeenLastCalledWith(true)
  })

  it('drops a queued password question after removal', async () => {
    vi.useFakeTimers()
    registerApi({} as Api, 'http://localhost:5173/')
    const contents = page()
    const answer = ipc.on.mock.calls.findLast(([name]) => name === 'agent-approval-answer')![1]
    let present = true
    const account = { provider: 'outlook', email: 'me@example.com' } as const
    const remove = askApproval(
      contents as never,
      { ...account, kind: 'remove' },
      () => present
    ).then((yes) => {
      if (yes) present = false
    })
    const password = askApproval(contents as never, { ...account, kind: 'password' }, () => present)
    vi.advanceTimersByTime(1000)
    answer({ sender: contents, senderFrame: appFrame }, contents.send.mock.lastCall![1].id, true)
    await remove
    await vi.advanceTimersByTimeAsync(0)
    expect(askingUser()).toBe(false)
    expect(await password).toBeNull()
  })

  it('takes the right answer from the page after 1 s, once', async () => {
    const prompt = open()
    vi.advanceTimersByTime(1000)
    prompt.answer(prompt.id, 'read')
    prompt.answer(prompt.id, 'full')
    expect(await prompt.answered()).toBe('read')
  })

  it('ignores an answer sooner than 1 s after the prompt was sent', async () => {
    const prompt = open()
    vi.advanceTimersByTime(999)
    prompt.answer(prompt.id, 'full')
    expect(await prompt.answered()).toBe('none')
    expect(prompt.contents.send).not.toHaveBeenCalledWith('agent-approval', null)
    vi.advanceTimersByTime(1)
    prompt.answer(prompt.id, 'full')
    expect(await prompt.answered()).toBe('full')
    expect(prompt.contents.send).toHaveBeenLastCalledWith('agent-approval', null)
  })

  it('ignores an answer for another agent, from another page or origin, or with a wrong value', async () => {
    const prompt = open()
    vi.advanceTimersByTime(1000)
    prompt.answer('b2', 'full')
    prompt.answer(prompt.id, 'full', { sender: page() })
    prompt.answer(prompt.id, 'full', { senderFrame: { origin: 'https://example.com' } })
    prompt.answer(prompt.id, 'full', { senderFrame: { origin: 'null' } })
    prompt.answer(prompt.id, 'admin')
    // The prompt has no Not now: the page cannot close it without a level.
    prompt.answer(prompt.id, null)
    expect(await prompt.answered()).toBe('none')
    prompt.answer(prompt.id, 'off')
    expect(await prompt.answered()).toBe('off')
  })

  it('takes only the levels of an agent for an agent, and of a program for a program', async () => {
    const agent = open()
    vi.advanceTimersByTime(1000)
    agent.answer(agent.id, 'calendar')
    expect(await agent.answered()).toBe('none')
    agent.contents.destroy()
    const program = open(page(), undefined, { ...request, program: true })
    vi.advanceTimersByTime(1000)
    program.answer(program.id, 'read')
    program.answer(program.id, 'full')
    expect(await program.answered()).toBe('none')
    program.answer(program.id, 'calendar')
    expect(await program.answered()).toBe('calendar')
  })

  it('closes on abort, and a late answer finds nothing', async () => {
    const abort = new AbortController()
    const prompt = open(page(), abort.signal)
    abort.abort()
    expect(await prompt.answered()).toBe(null)
    expect(prompt.contents.send).toHaveBeenLastCalledWith('agent-approval', null)
    vi.advanceTimersByTime(1000)
    prompt.answer(prompt.id, 'full')
    expect(await prompt.answered()).toBe(null)
  })

  it('gives each question its own id: a late answer to an older question of the same app does nothing', async () => {
    const app = { ...request, name: 'Example app', program: true as const }
    const contents = page()
    const abort = new AbortController()
    const first = open(contents, abort.signal, app)
    abort.abort()
    expect(await first.answered()).toBe(null)
    const second = open(contents, undefined, app)
    vi.advanceTimersByTime(1001)
    second.answer(first.id, 'calendar')
    expect(await second.answered()).toBe('none')
    second.answer(second.id, 'calendar')
    expect(await second.answered()).toBe('calendar')
  })

  it('stays open until the user answers, however long it takes', async () => {
    const prompt = open()
    vi.advanceTimersByTime(24 * 60 * 60_000)
    expect(await prompt.answered()).toBe('none')
    expect(prompt.contents.send).not.toHaveBeenCalledWith('agent-approval', null)
    prompt.answer(prompt.id, 'full')
    expect(await prompt.answered()).toBe('full')
  })

  it('answers Not now when the page is gone', async () => {
    const prompt = open()
    prompt.contents.destroy()
    expect(await prompt.answered()).toBe(null)
  })
})
