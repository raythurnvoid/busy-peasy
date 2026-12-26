import electron from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, inject } from 'vitest'

// Real keys and a real mouse for the tests, in a hidden Electron window (electron.mjs).

let folder: string
let child: ChildProcess

export async function start(): Promise<void> {
  folder = await mkdtemp(join(tmpdir(), 'busy-peasy-keyboard-'))
  // In Node, the electron package gives the path of electron.exe.
  child = spawn(
    electron as unknown as string,
    [join(import.meta.dirname, 'electron.mjs'), join(folder, 'profile')],
    {
      // An agent's shell can have this set, and then Electron starts as plain Node.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    }
  )
  await once(child, 'message')
  await command('Emulation.setFocusEmulationEnabled', { enabled: true })
  // The same texts on every PC.
  await command('Emulation.setTimezoneOverride', { timezoneId: 'Europe/Lisbon' })
  await command('Emulation.setLocaleOverride', { locale: 'en-US' })
  // The app remembers its last view.
  await command('Page.enable')
  await command('Page.addScriptToEvaluateOnNewDocument', { source: 'localStorage.clear()' })
}

export async function stop(): Promise<void> {
  if (child?.connected) {
    child.disconnect()
    await once(child, 'exit')
  }
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}

let lastId = 0
function command<T>(method: string, params: object = {}): Promise<T> {
  const id = ++lastId
  return new Promise((resolve, reject) => {
    const answer = (message: { id: number; result: T; error?: string }): void => {
      if (message.id !== id) return
      child.off('message', answer)
      if (message.error) reject(new Error(`${method}: ${message.error}`))
      else resolve(message.result)
    }
    child.on('message', answer)
    child.send({ id, method, params })
  })
}

// Runs a function in the page. It cannot use variables of the test, only its arguments.
export async function read<T, A extends unknown[]>(
  run: (...args: A) => T,
  ...args: A
): Promise<Awaited<T>> {
  const { result, exceptionDetails } = await command<{
    result: { value: Awaited<T> }
    exceptionDetails?: { exception?: { description?: string } }
  }>('Runtime.evaluate', {
    expression: `(${run})(...${JSON.stringify(args)})`,
    awaitPromise: true,
    returnByValue: true
  })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description)
  return result.value
}

// The name of the control with the focus.
export const focus = (): Promise<string> =>
  read(() => {
    const el = document.activeElement as HTMLElement
    if (el === document.body) return 'lost'
    return el.ariaLabel ?? (el.closest('label') ?? el).textContent!.trim()
  })
export const count = (selector: string): Promise<number> =>
  read((selector) => document.querySelectorAll(selector).length, selector)
export const saves = (): Promise<number> => read(() => window.saves.length)
// Two pictures of the screen later: a browser takes the focus away from a disabled button only then.
export const nextFrame = (): Promise<unknown> =>
  read(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(0))))
  )

export const OUTSIDE = { x: 1150, y: 780 }
export const FREE_TIME = { x: 1000, y: 640 }
export const SMALL_FORM = '[role=dialog][aria-label="New event"]'

export type Screen = {
  messages: string[]
  controls: {
    ref: number
    role: string
    name: string
    value?: string
    active?: true
    expanded?: boolean
  }[]
}
export const agent = (name: string, args: Record<string, unknown>): Promise<Screen> =>
  read((name, args) => window.agent(name, args) as Promise<Screen>, name, args)

// Opens the app new, in week view. hash: another window of the app, like in main.ts.
export async function open({
  width = 1200,
  height = 800,
  highContrast = false,
  hash = ''
} = {}): Promise<void> {
  await command('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false
  })
  await command('Emulation.setEmulatedMedia', {
    features: [
      { name: 'prefers-color-scheme', value: 'light' },
      { name: 'forced-colors', value: highContrast ? 'active' : 'none' }
    ]
  })
  // The time makes each address new: a new hash alone does not load the page again.
  const page = pathToFileURL(inject('keyboardPage')).href
  await command('Page.navigate', { url: `${page}?${Date.now()}${hash}` })
  await find('button', 'Design review')
}

// Waits for the first visible element with this selector and this text in its name. Gives the middle of it.
async function find(selector: string, text = ''): Promise<{ x: number; y: number }> {
  let place: { x: number; y: number } | null = null
  await expect
    .poll(
      async () =>
        (place = await read(
          (selector, text) => {
            const el = [...document.querySelectorAll<HTMLElement>(selector)].find(
              (el) => el.checkVisibility() && (el.ariaLabel ?? el.textContent).includes(text)
            )
            el?.scrollIntoView({ block: 'nearest' })
            const box = el?.getBoundingClientRect()
            return box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null
          },
          selector,
          text
        )),
      { message: `${selector} "${text}"` }
    )
    .not.toBeNull()
  return place!
}

export async function click(selector: string, text?: string, button = 'left'): Promise<void> {
  await clickAt(await find(selector, text), button)
}

export async function clickAt(place: { x: number; y: number }, button = 'left'): Promise<void> {
  for (const type of ['mousePressed', 'mouseReleased'])
    await command('Input.dispatchMouseEvent', { type, ...place, button, clickCount: 1 })
}

export async function dragDown(
  from: string | { x: number; y: number },
  distance: number,
  // Runs while the button is still down.
  before?: () => Promise<void>
): Promise<void> {
  const { x, y } = typeof from === 'string' ? await find('button', from) : from
  const mouse = (type: string, y: number, buttons: number): Promise<void> =>
    command('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 })
  await mouse('mousePressed', y, 1)
  await mouse('mouseMoved', y + distance / 2, 1)
  await mouse('mouseMoved', y + distance, 1)
  await before?.()
  await mouse('mouseReleased', y + distance, 0)
}

export async function moveTo(place: { x: number; y: number }): Promise<void> {
  await command('Input.dispatchMouseEvent', { type: 'mouseMoved', ...place })
}

const CODES: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  ' ': 32,
  PageDown: 34,
  End: 35,
  Home: 36,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
  '.': 190
}

async function send(name: string, type: 'down' | 'up', autoRepeat = false): Promise<void> {
  const key = name.replace(/^(Ctrl|Shift)\+/, '')
  const modifiers = key === name ? 0 : name.startsWith('Ctrl') ? 2 : 8
  const text = key === 'Enter' ? '\r' : key.length === 1 ? key : undefined
  await command('Input.dispatchKeyEvent', {
    type: type === 'up' ? 'keyUp' : text ? 'keyDown' : 'rawKeyDown',
    key,
    code: key,
    windowsVirtualKeyCode: CODES[key] ?? key.toUpperCase().charCodeAt(0),
    modifiers,
    text: type === 'up' ? undefined : text,
    autoRepeat
  })
}

// Presses keys one after the other: names like 'ArrowDown', single letters, 'Ctrl+s' or 'Shift+Tab'.
export async function press(...keys: string[]): Promise<void> {
  for (const name of keys) {
    await send(name, 'down')
    await send(name, 'up')
  }
}

// Holds a key down: Windows sends it again and again. between: runs after each time.
// elsewhere: it went down in another program, so the first time here is already a repeat.
export async function hold(
  name: string,
  between?: () => Promise<unknown>,
  elsewhere = false
): Promise<void> {
  await send(name, 'down', elsewhere)
  for (let i = 0; i < 7; i++) {
    await between?.()
    // Time for a new dialog to take the focus.
    await read(() => new Promise((done) => setTimeout(done, 30)))
    await send(name, 'down', true)
  }
  await send(name, 'up')
}
