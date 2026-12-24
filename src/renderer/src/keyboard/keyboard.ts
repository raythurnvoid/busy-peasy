import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { click, clickAt, open, press, read, start, stop } from './window'

beforeAll(start)
afterAll(stop)

// The name of the control with the focus.
const focus = (): Promise<string> =>
  read(() => {
    const el = document.activeElement as HTMLElement
    return el === document.body ? 'lost' : (el.ariaLabel ?? el.textContent.trim())
  })
const count = (selector: string): Promise<number> =>
  read((selector) => document.querySelectorAll(selector).length, selector)
const saves = (): Promise<number> => read(() => window.saves.length)
// Two pictures of the screen later: a browser takes the focus away from a disabled button only then.
const nextFrame = (): Promise<unknown> =>
  read(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(0))))
  )

const OUTSIDE = { x: 1150, y: 780 }

describe('menu of an event', () => {
  const EVENT = 'Planning for the next quarter'
  beforeEach(async () => {
    await open()
    await click('button', EVENT, 'right')
    await expect.poll(focus).toBe('Grape')
  })

  it('moves with the arrow keys, Home and End, and stops at both ends', async () => {
    for (const [key, item] of [
      ['ArrowDown', 'Graphite'],
      ['ArrowUp', 'Grape'],
      ['ArrowLeft', 'Blueberry'],
      ['ArrowRight', 'Grape'],
      ['Home', 'Delete'],
      ['ArrowUp', 'Delete'],
      ['End', 'Default'],
      ['ArrowDown', 'Default']
    ]) {
      await press(key)
      expect(await focus(), key).toBe(item)
    }
  })

  it.each(['Enter', ' '])('picks the color with "%s"', async (key) => {
    await press('ArrowDown', key)
    await expect.poll(focus).toContain(EVENT)
    expect(await count('[role=menu]')).toBe(0)
    expect(await saves()).toBe(1)
  })

  it.each(['Escape', 'Tab'])('closes with %s and gives the focus back', async (key) => {
    await press(key)
    await expect.poll(focus).toContain(EVENT)
    expect(await count('[role=menu]')).toBe(0)
    expect(await saves()).toBe(0)
  })

  it('closes with a press outside and gives the focus back', async () => {
    await clickAt(OUTSIDE)
    await expect.poll(() => count('[role=menu]')).toBe(0)
    expect(await focus()).toContain(EVENT)
  })
})

describe('card of an event', () => {
  it('stays in a small window when it scrolls', async () => {
    await open({ width: 720, height: 480 })
    await click('button', 'Weekly plan')
    await expect.poll(() => count('[role=dialog]')).toBe(1)
    await nextFrame()
    const card = await read(() => {
      const el = document.querySelector<HTMLElement>('[role=dialog]')!
      const { left, top, right, bottom } = el.getBoundingClientRect()
      const scrolls = el.scrollHeight > el.clientHeight
      return { scrolls, space: Math.min(left, top, innerWidth - right, innerHeight - bottom) }
    })
    expect(card).toEqual({ scrolls: true, space: 8 })
  })

  it('closes with Esc, but not the dialog around it', async () => {
    await open()
    // No dialog of the app has a popover today, so this puts the whole app in one.
    await read(() => {
      const dialog = document.body.appendChild(document.createElement('dialog'))
      dialog.append(document.getElementById('app')!)
      dialog.showModal()
    })
    await click('button', 'Design review')
    await expect.poll(() => count('[role=dialog]')).toBe(1)
    await press('Escape')
    await expect.poll(() => count('[role=dialog]')).toBe(0)
    expect(await count('dialog[open]')).toBe(1)
  })

  it('lets one Esc close a dialog over it', async () => {
    await open()
    await click('button', 'Design review')
    await expect.poll(() => count('[role=dialog]')).toBe(1)
    // An agent can open a dialog of the app while a card is open.
    await read(() => document.body.appendChild(document.createElement('dialog')).showModal())
    await press('Escape')
    await expect.poll(() => count('dialog[open]')).toBe(0)
  })
})

describe('dialog', () => {
  const EVENT = 'Weekly plan'
  beforeEach(async () => {
    await open()
    await click('button', EVENT, 'right')
    await click('[role=menuitemradio]', 'Banana')
    await expect.poll(() => count('dialog[open]')).toBe(1)
  })

  it('keeps Tab inside and gives the focus back after Esc', async () => {
    for (let i = 0; i < 6; i++) {
      await press('Tab')
      // The page itself is a stop too, but no control behind the dialog.
      expect(await read(() => document.activeElement!.matches('body, dialog[open] *'))).toBe(true)
    }
    await press('Escape')
    await expect.poll(focus).toContain(EVENT)
    expect(await saves()).toBe(0)
  })
})

describe('time zone field', () => {
  const START = '[aria-label="Event start time zone"]'
  const LISBON = '(GMT+00:00) Western European Time - Lisbon'
  const JAPAN = '(GMT+09:00) Japan Standard Time'
  const field = (): Promise<{ text: string; selected: boolean; open: boolean; row?: string }> =>
    read(() => {
      const el = document.activeElement as HTMLInputElement
      return {
        text: el.value,
        selected: el.value !== '' && el.selectionStart === 0 && el.selectionEnd === el.value.length,
        open: el.ariaExpanded === 'true',
        row: document.querySelector('[role=option][aria-selected=true] span')?.textContent
      }
    })
  const openField = async (options?: Parameters<typeof open>[0]): Promise<void> => {
    await open(options)
    await press('c')
    await click('button', 'Time zone')
    await expect.poll(focus).toBe('Event start time zone')
  }

  it('opens with Down on the picked zone, and Esc closes only the list', async () => {
    await openField()
    expect(await field()).toEqual({ text: LISBON, selected: true, open: false })
    await press('ArrowDown')
    await expect.poll(field).toMatchObject({ open: true, row: LISBON })
    await press('Escape')
    await expect.poll(field).toMatchObject({ text: LISBON, open: false })
    expect(await count('dialog[open]')).toBe(2)
    await press('Escape')
    await expect.poll(() => count('dialog[open]')).toBe(1)
  })

  it('finds a city while typing, and Enter picks it without closing the dialog', async () => {
    await openField()
    await press(...'tok')
    await expect.poll(field).toMatchObject({ text: 'tok', open: true, row: JAPAN })
    const rows = await count('[role=option]')
    // From the first row to the last one and back.
    await press('ArrowUp')
    await expect.poll(async () => (await field()).row).not.toBe(JAPAN)
    await press('ArrowDown')
    await expect.poll(field).toMatchObject({ row: JAPAN })
    expect(rows).toBeGreaterThan(1)
    await press('Enter')
    await expect.poll(field).toEqual({ text: JAPAN, selected: true, open: false })
    expect(await count('dialog[open]')).toBe(2)
  })

  it('keeps the picked zone when the text fits no city', async () => {
    await openField()
    await press(...'xyz', 'Tab')
    await expect
      .poll(() => read((start) => document.querySelector<HTMLInputElement>(start)!.value, START))
      .toBe(LISBON)
  })

  it('selects its text again with a second click', async () => {
    await openField()
    await click(START)
    await click(START)
    await press(...'tok')
    await expect.poll(field).toMatchObject({ text: 'tok', row: JAPAN })
  })

  it('keeps its list in a small window', async () => {
    await openField({ width: 720, height: 480 })
    await click('label', 'Use separate start and end time zones')
    await click('[aria-label="Event end time zone"]')
    await expect.poll(() => count('[role=option]')).toBeGreaterThan(5)
    const space = await read(() => {
      const { top, bottom } = document.querySelector('[role=listbox]')!.getBoundingClientRect()
      return Math.min(top, innerHeight - bottom)
    })
    expect(space).toBeGreaterThanOrEqual(0)
  })

  it('shows the country of the marked row in high contrast', async () => {
    await openField({ highContrast: true })
    await press('ArrowDown')
    await expect.poll(() => count('[aria-selected=true] .sub')).toBe(1)
    const [name, country] = await read(() =>
      [...document.querySelectorAll('[aria-selected=true] span')].map(
        (el) => getComputedStyle(el).color
      )
    )
    expect(country).toBe(name)
  })
})

describe('selects of the event dialog', () => {
  const CALENDAR = '.repeat-row + .field select'
  const REPEAT = '[aria-label=Recurrence]'
  const select = (selector: string): Promise<{ value: string; open: boolean }> =>
    read((selector) => {
      const el = document.querySelector<HTMLSelectElement>(selector)!
      return { value: el.selectedOptions[0].textContent.trim(), open: el.matches(':open') }
    }, selector)
  const openDialog = async (
    selector: string,
    options?: Parameters<typeof open>[0]
  ): Promise<void> => {
    await open(options)
    await press('c')
    await expect.poll(() => count(selector)).toBe(1)
    await read((selector) => document.querySelector<HTMLElement>(selector)!.focus(), selector)
  }

  it('opens the calendars with Down, and Esc keeps the calendar', async () => {
    await openDialog(CALENDAR)
    await press('ArrowDown')
    await expect.poll(() => select(CALENDAR)).toEqual({ value: 'anna@example.com', open: true })
    await press('ArrowDown', 'Escape')
    await expect.poll(() => select(CALENDAR)).toEqual({ value: 'anna@example.com', open: false })
    expect(await count('dialog[open]')).toBe(1)
    await press('ArrowDown', 'ArrowDown', 'Enter')
    await expect
      .poll(() => select(CALENDAR))
      .toEqual({ value: 'Family · anna@example.com', open: false })
  })

  it('opens the repeat rules with Down, and "Custom..." only with Enter', async () => {
    await openDialog(REPEAT)
    await press('ArrowDown')
    await expect.poll(() => select(REPEAT)).toEqual({ value: 'Does not repeat', open: true })
    await press('End')
    expect(await count('dialog[open]')).toBe(1)
    await press('Enter')
    await expect.poll(() => count('dialog[open]')).toBe(2)
  })

  it('shows the colors in high contrast', async () => {
    await openDialog('select.colors', { highContrast: true })
    await press('ArrowDown')
    await expect.poll(() => select('select.colors')).toMatchObject({ open: true })
    const colors = await read(() =>
      [...document.querySelectorAll('.colors option .dot:not(.ring)')].map(
        (el) => getComputedStyle(el).backgroundColor
      )
    )
    expect(new Set(colors).size).toBe(11)
  })
})

describe('small month', () => {
  it('moves by day, week and month, and Enter picks the day', async () => {
    await open()
    await read(() =>
      document.querySelector<HTMLElement>('[aria-label="24, Thursday, today"]')!.focus()
    )
    for (const [key, day] of [
      ['ArrowRight', '25, Friday'],
      ['ArrowLeft', '24, Thursday, today'],
      ['ArrowUp', '17, Thursday'],
      ['ArrowDown', '24, Thursday, today'],
      ['Home', '1, Tuesday'],
      ['End', '31, Thursday']
    ]) {
      await press(key)
      expect(await focus(), key).toBe(day)
    }
    await press('PageDown')
    await expect.poll(focus).toBe('31, Sunday')
    await press('Enter')
    await expect.poll(() => count('[aria-label^="Sunday, January 31"]')).toBeGreaterThan(0)
    expect(await count('[aria-label="31, Sunday"][aria-pressed=true]')).toBe(1)
  })
})

describe('buttons', () => {
  it.each([
    ['the event dialog', () => press('c')],
    ['the small form', () => clickAt({ x: 1000, y: 640 })],
    ['Settings', () => click('button', 'Settings')]
  ])('Save of %s keeps the focus and saves once', async (_, show) => {
    await open()
    await show()
    await expect.poll(() => count('button[type=submit]')).toBe(1)
    await read(() => document.querySelector<HTMLElement>('button[type=submit]')!.focus())
    await press('Enter')
    await expect.poll(saves).toBe(1)
    await nextFrame()
    expect(await focus()).toBe('Saving…')
    expect(await read(() => getComputedStyle(document.activeElement!).opacity)).toBe('0.6')
    await press('Enter')
    await read(() => window.saves[0].fail())
    await expect.poll(focus).toBe('Save')
    expect(await saves()).toBe(1)
    expect(await count('[role=alert]')).toBe(1)
  })

  it('look pale when they are disabled', async () => {
    await open()
    const looks = await read(() =>
      ['filled-btn', 'pill-btn', 'text-btn', 'icon-btn'].map((name) => {
        const button = document.body.appendChild(document.createElement('button'))
        button.className = name
        button.disabled = true
        return getComputedStyle(button).opacity
      })
    )
    expect(looks).toEqual(['0.6', '0.6', '0.6', '0.6'])
  })
})
