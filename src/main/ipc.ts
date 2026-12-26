import { randomUUID } from 'node:crypto'
import { BrowserWindow, ipcMain, type WebContents } from 'electron'
import type { Api, DataChanged, SignIn } from '../shared/api'
import { EVENT_CHANGED } from '../shared/events'
import {
  APPROVAL_ARM_MS,
  levelsOf,
  type AccessLevel,
  type AccountQuestion,
  type ApprovalAnswer,
  type ApprovalRequest,
  type Question
} from '../shared/approval'
import { isAppOrigin } from './security'

// An agent command waits this long for the page.
const COMMAND_MS = 30_000

// Writes in progress: creates, edits, deletes and answers. Quit waits for them, so a series change is not cut in the
// middle, and the page sends a pending (Undo) delete when it closes.
const writes = new Set<Promise<unknown>>()

// Agent commands for a page, by id, until it answers. sent: false while the page is still starting.
const commands = new Map<
  number,
  { contents: WebContents; sent: boolean; send(): void; done(reply: { result?: unknown; error?: string }): void }
>()
let lastCommand = 0
// Pages whose App.svelte listens for agent commands.
const listening = new WeakSet<WebContents>()
// The open prompt of askApproval. sentAt: when main last sent it to the page.
let approval: {
  request: Question
  contents: WebContents
  sentAt: number
  closed: Promise<void>
  done(answer: ApprovalAnswer | boolean): void
} | null = null

export function askingUser(): boolean {
  return approval !== null
}

let signIn: { contents: WebContents; state: SignIn } | null = null

export function notifySignIn(contents: WebContents, state: SignIn): void {
  signIn = state && { contents, state }
  if (!contents.isDestroyed()) contents.send('sign-in', state)
}

// Agent writes come here too (agent.ts), so Quit waits for them as well.
export function trackWrite(write: Promise<unknown>): void {
  writes.add(write)
  const done = (): boolean => writes.delete(write)
  write.then(done, done)
}

export function writesDone(ms: number): Promise<void> {
  return Promise.race([Promise.allSettled([...writes]).then(() => {}), new Promise<void>((r) => setTimeout(r, ms))])
}

// One channel for the whole Api. Only our own page may call it.
export function registerApi(api: Api, devUrl: string | undefined): void {
  ipcMain.handle('api', (event, name: unknown, args: unknown) => {
    // Check the origin, not the URL: a sandboxed frame can have our URL but a "null" origin.
    const origin = event.senderFrame?.origin ?? 'null'
    if (origin === 'null' || !isAppOrigin(origin, devUrl)) throw new Error('Blocked IPC from ' + origin)
    if (typeof name !== 'string' || !Object.hasOwn(api, name) || !Array.isArray(args)) {
      throw new Error('Unknown API call')
    }
    if (
      ['getEventDetails', 'getSeries', 'updateEvent', 'deleteEvent', 'respondEvent'].includes(name)
    ) {
      if (!args[0] || typeof args[0] !== 'object') throw new Error('Missing event reference')
    }
    const method = api[name as keyof Api] as (...a: unknown[]) => Promise<unknown>
    const result = method(...args).catch((error: unknown) => {
      if (error instanceof Error && error.message === EVENT_CHANGED)
        notifyDataChanged({
          accounts: false,
          calendars: false,
          events: true,
          reminders: false,
          settings: false
        })
      throw error
    })
    if (
      ['createEvent', 'updateEvent', 'deleteEvent', 'respondEvent', 'removeAccount'].includes(name)
    )
      trackWrite(result)
    return result
  })
  // The page listens now: send what waited for it. A command sent before that would be lost.
  ipcMain.on('agent-ready', (event) => {
    listening.add(event.sender)
    // A reload closes a local discard dialog without sending its close event.
    if (isAppOrigin(event.senderFrame?.origin ?? 'null', devUrl))
      void api.questionOpen(askingUser())
    if (signIn?.contents === event.sender) event.sender.send('sign-in', signIn.state)
    for (const command of commands.values()) if (command.contents === event.sender && !command.sent) command.send()
  })
  // The answer to askPage. Only the page that was asked may answer.
  ipcMain.on('agent-reply', (event, id: unknown, reply: unknown) => {
    const command = commands.get(id as number)
    if (!command || event.sender !== command.contents || typeof reply !== 'object' || reply === null) return
    commands.delete(id as number)
    command.done(reply)
  })
  // The page shows prompts now: send the open one again, also after a reload.
  ipcMain.on('agent-approval-ready', (event) => {
    if (approval?.contents === event.sender) sendApproval()
  })
  // The user's answer to askApproval. Only from our page, for the question that is open now, once, and not sooner
  // than APPROVAL_ARM_MS after main sent the prompt: keys that were already on their way must not answer.
  ipcMain.on('agent-approval-answer', (event, id: unknown, answer: unknown) => {
    const origin = event.senderFrame?.origin ?? 'null'
    if (!approval || event.sender !== approval.contents || origin === 'null' || !isAppOrigin(origin, devUrl)) return
    if ('kind' in approval.request) {
      if (id !== approval.request.id || typeof answer !== 'boolean') return
    } else if (
      id !== approval.request.id ||
      !levelsOf(approval.request).includes(answer as AccessLevel)
    )
      return
    if (Date.now() - approval.sentAt < APPROVAL_ARM_MS) return
    approval.done(answer as ApprovalAnswer | boolean)
  })
}

function sendApproval(): void {
  if (!approval) return
  approval.sentAt = Date.now()
  approval.contents.send('agent-approval', approval.request)
}

// One protected question at a time. A password offer can arrive while the user is answering another question.
export function askApproval(
  contents: WebContents,
  asked: Omit<ApprovalRequest, 'id'>,
  signal: AbortSignal
): Promise<ApprovalAnswer>
export function askApproval(
  contents: WebContents,
  asked: Omit<AccountQuestion, 'id'>,
  current: () => boolean
): Promise<boolean | null>
export async function askApproval(
  contents: WebContents,
  asked: Omit<ApprovalRequest, 'id'> | Omit<AccountQuestion, 'id'>,
  guard: AbortSignal | (() => boolean)
): Promise<ApprovalAnswer | boolean> {
  while (approval) await approval.closed
  if (contents.isDestroyed() || (typeof guard === 'function' ? !guard() : guard.aborted))
    return null
  const signal = typeof guard === 'function' ? undefined : guard
  return new Promise((resolve) => {
    const closed = Promise.withResolvers<void>()
    const done = (answer: ApprovalAnswer | boolean): void => {
      approval = null
      signal?.removeEventListener('abort', cancel)
      contents.off('destroyed', cancel)
      if (!contents.isDestroyed()) contents.send('agent-approval', null)
      resolve(answer)
      // Let the caller apply the answer (such as removing the account) before checking the next question.
      setImmediate(closed.resolve)
    }
    const cancel = (): void => {
      done(null)
    }
    approval = {
      request: { ...asked, id: randomUUID() },
      contents,
      sentAt: 0,
      done,
      closed: closed.promise
    }
    signal?.addEventListener('abort', cancel)
    contents.once('destroyed', cancel)
    // A page that is not listening yet gets it on agent-approval-ready.
    sendApproval()
  })
}

// Runs an agent command in the page (App.svelte, onAgentCommand) and returns its answer.
export function askPage(contents: WebContents, name: string, args: Record<string, unknown>): Promise<unknown> {
  const id = ++lastCommand
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      commands.delete(id)
      reject(new Error('The app did not answer. It may be starting, or waiting for the user to answer a question in its window.'))
    }, COMMAND_MS)
    const command = {
      contents,
      sent: false,
      send: () => {
        command.sent = true
        contents.send('agent-command', id, name, args)
      },
      done: ({ result, error }: { result?: unknown; error?: string }) => {
        clearTimeout(timer)
        if (error === undefined) resolve(result)
        else reject(new Error(String(error)))
      }
    }
    commands.set(id, command)
    if (listening.has(contents)) command.send()
  })
}

export function notifyDataChanged(change: DataChanged): void {
  for (const window of BrowserWindow.getAllWindows()) window.webContents.send('data-changed', change)
}
