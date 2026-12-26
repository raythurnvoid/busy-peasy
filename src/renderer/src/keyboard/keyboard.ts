import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { click, clickAt, dragDown, hold, moveTo, open, press, read, start, stop } from './window'

beforeAll(start)
afterAll(stop)

// The name of the control with the focus.
const focus = (): Promise<string> =>
  read(() => {
    const el = document.activeElement as HTMLElement
    if (el === document.body) return 'lost'
    return el.ariaLabel ?? (el.closest('label') ?? el).textContent!.trim()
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
const FREE_TIME = { x: 1000, y: 640 }
const SMALL_FORM = '[role=dialog][aria-label="New event"]'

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
        row: document.querySelector('[data-active-item] .names span')?.textContent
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
    // From the first row to the last one and back.
    const last = await read(
      (start) => document.querySelector(`${start} [role=option]:last-child .names span`)!.textContent,
      START
    )
    expect(last).not.toBe(JAPAN)
    await press('ArrowUp')
    await expect.poll(field).toMatchObject({ row: last })
    await press('ArrowDown')
    await expect.poll(field).toMatchObject({ row: JAPAN })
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

  it('keeps the marked row with a second click', async () => {
    await openField()
    await click(START)
    await press('ArrowDown')
    await expect.poll(async () => (await field()).row).not.toBe(LISBON)
    const { row } = await field()
    await click(START)
    await nextFrame()
    expect(await field()).toMatchObject({ open: true, row })
  })

  it('picks a zone with the mouse and keeps the focus', async () => {
    await openField()
    await press(...'tok')
    await click('[role=option]', 'Japan')
    await expect.poll(field).toMatchObject({ text: JAPAN, open: false })
    expect(await focus()).toBe('Event start time zone')
  })

  it('keeps a marked row for Enter when the list gets shorter under the mouse', async () => {
    await openField()
    await press('ArrowDown')
    await expect.poll(field).toMatchObject({ open: true })
    await moveTo(
      await read((start) => {
        const { x, bottom } = document
          .querySelector(`[role=listbox]${start}`)!
          .getBoundingClientRect()
        return { x: x + 40, y: bottom - 20 }
      }, START)
    )
    await press(...'tok')
    await nextFrame()
    await expect.poll(field).toMatchObject({ text: 'tok', row: JAPAN })
    await press('Enter')
    await expect.poll(field).toMatchObject({ text: JAPAN, open: false })
  })

  it('gives the focus to the next control with Tab', async () => {
    await openField()
    await press('ArrowDown')
    await expect.poll(field).toMatchObject({ open: true })
    await press('Tab')
    await expect.poll(focus).toBe('Use current time zone')
  })

  it('keeps its list in a small window', async () => {
    await openField({ width: 720, height: 480 })
    await click('label', 'Use separate start and end time zones')
    await click('[aria-label="Event end time zone"]')
    const LIST = '[role=listbox][aria-label="Event end time zone"]'
    await expect.poll(() => count(`${LIST} [role=option]`)).toBeGreaterThan(5)
    const space = await read((list) => {
      const { top, bottom } = document.querySelector(list)!.getBoundingClientRect()
      return Math.min(top, innerHeight - bottom)
    }, LIST)
    expect(space).toBeGreaterThanOrEqual(0)
  })

  it('shows the marked row and its country in high contrast', async () => {
    await openField({ highContrast: true })
    await press('ArrowDown')
    await expect.poll(() => count('[data-active-item] .sub')).toBe(1)
    const [name, country] = await read(() =>
      [...document.querySelectorAll('[data-active-item] .names span')].map(
        (el) => getComputedStyle(el).color
      )
    )
    expect(country).toBe(name)
    // The row has no background there.
    expect(
      await read(() => getComputedStyle(document.querySelector('[data-active-item]')!).outlineStyle)
    ).toBe('solid')
  })
})

describe('guest field', () => {
  const LIST = '[role=listbox][aria-label=Suggestions]'
  beforeEach(async () => {
    await open({ width: 720, height: 480 })
    await read(() => {
      window.api.listPeople = async () =>
        [1, 2, 3, 4, 5].map((i) => ({ email: `guest${i}@example.com`, name: `Guest ${i}` }))
    })
    await press('c')
    await click('[aria-label=Guests]')
    // Here the list has the least room above and below the field.
    await read(() => document.activeElement!.scrollIntoView({ block: 'center' }))
    await press('e')
    await expect.poll(() => count(`${LIST} [role=option]`)).toBe(5)
  })

  it('shows its whole list and the row that Enter takes in a small window', async () => {
    const seen = (): Promise<{ list?: boolean; row?: boolean; name?: string }> =>
      read((selector) => {
        const list = document.querySelector(selector)
        const row = list?.querySelector('[data-active-item]')
        const [listSeen, rowSeen] = [list, row].map((el) => {
          const { x = 0, top = 0, bottom = 0 } = el?.getBoundingClientRect() ?? {}
          return [top + 2, bottom - 2].every((y) =>
            el?.contains(document.elementFromPoint(x + 2, y))
          )
        })
        const name = row?.querySelector('.who span')?.textContent
        return { list: listSeen, row: rowSeen, name }
      }, LIST)
    await expect.poll(seen).toEqual({ list: true, row: true, name: 'Guest 1' })
    await press('ArrowUp')
    await expect.poll(seen).toEqual({ list: true, row: true, name: 'Guest 5' })
    await press('ArrowDown')
    await expect.poll(seen).toEqual({ list: true, row: true, name: 'Guest 1' })
  })

  it('gives the focus to the next control with Tab', async () => {
    await press('Tab')
    await expect.poll(focus).toBe('Modify event')
  })

  it('keeps the focus when the mouse uses its list', async () => {
    const scrollBar = await read((list) => {
      const { right, top } = document.querySelector(list)!.getBoundingClientRect()
      return { x: right - 6, y: top + 60 }
    }, LIST)
    await clickAt(scrollBar)
    await nextFrame()
    expect(await count(`${LIST} [role=option]`)).toBe(5)
    await click(`${LIST} [role=option]`, 'Guest 1')
    await expect.poll(() => count('[aria-label^="Remove guest1@"]')).toBe(1)
    expect(await focus()).toBe('Guests')
  })

  it('keeps the focus when an agent clicks in its list', async () => {
    await agent('click', { name: 'G Guest 1 guest1@example.com' })
    await expect.poll(() => count('[aria-label^="Remove guest1@"]')).toBe(1)
    expect(await focus()).toBe('Guests')
  })

  it.each([
    ['guest1@example.co', ['Enter']],
    ['guest1@example.com', ['ArrowDown', 'Enter']]
  ])('adds %s after an address typed in full and %s', async (added, keys) => {
    await press('Backspace', ...'guest1@example.co')
    await expect.poll(() => count(`${LIST} [role=option]`)).toBe(1)
    await press(...keys)
    await expect.poll(() => count(`[aria-label="Remove ${added} from guest list"]`)).toBe(1)
  })
})

const select = (selector: string): Promise<{ value?: string; open?: boolean }> =>
  read((selector) => {
    const el = document.querySelector(selector)
    const list = document.getElementById(el?.getAttribute('aria-controls') ?? '')
    return { value: el?.textContent.trim(), open: !!list?.checkVisibility() }
  }, selector)

describe('selects', () => {
  it.each([
    ['the event dialog', '[aria-label="Reminder 1 unit"]', () => press('c')],
    ['the small form', '[aria-label=Calendar]', () => clickAt(FREE_TIME)],
    ['Settings', 'dialog .field .select', () => click('button', 'Settings')],
    [
      'the custom repeat',
      '[aria-label=Frequency]',
      async () => {
        await press('c')
        await expect.poll(() => count('[aria-label=Recurrence]')).toBeGreaterThan(0)
        await read(() => document.querySelector<HTMLElement>('[aria-label=Recurrence]')!.focus())
        await press('ArrowDown', 'End', 'Enter')
      }
    ],
    [
      'an alarm',
      '[aria-label^=Snooze]',
      () => open({ width: 520, height: 216, hash: '#reminder=alert' })
    ]
  ])('of %s open with Down, and Esc closes only the list', async (_, selector, show) => {
    await open()
    await show()
    await expect.poll(() => count(selector)).toBeGreaterThan(0)
    await read((selector) => document.querySelector<HTMLElement>(selector)!.focus(), selector)
    const { value } = await select(selector)
    await press('ArrowDown')
    await expect.poll(() => select(selector)).toEqual({ value, open: true })
    await press('ArrowDown', 'Escape')
    await expect.poll(() => select(selector)).toEqual({ value, open: false })
    await press('ArrowDown', 'ArrowDown', 'Enter')
    await expect.poll(async () => (await select(selector)).open).toBe(false)
    expect((await select(selector)).value).not.toBe(value)
    expect(await saves()).toBe(0)
  })

  it.each([
    ['the event dialog', '[aria-label="Reminder 1 unit"]', () => press('c')],
    ['Settings', 'dialog .field .select', () => click('button', 'Settings')]
  ])('of %s let Ctrl+S save only when they are closed', async (_, selector, show) => {
    await open()
    await show()
    await expect.poll(() => count(selector)).toBeGreaterThan(0)
    await read((selector) => document.querySelector<HTMLElement>(selector)!.focus(), selector)
    await press('ArrowDown')
    await expect.poll(() => select(selector)).toMatchObject({ open: true })
    await press('ArrowDown', 'Ctrl+s')
    await nextFrame()
    expect(await saves()).toBe(0)
    await press('Enter', 'Ctrl+s')
    await expect.poll(saves).toBe(1)
  })
})

it('a press outside the calendars of the small form closes only the list', async () => {
  const CALENDAR = '.select[aria-label=Calendar]'
  await open()
  await clickAt(FREE_TIME)
  await click(CALENDAR)
  await expect.poll(() => select(CALENDAR)).toMatchObject({ open: true })
  await clickAt(OUTSIDE)
  await expect.poll(() => select(CALENDAR)).toMatchObject({ open: false })
  expect(await count(SMALL_FORM)).toBe(1)
  expect(await focus()).toBe('Calendar')
  await clickAt(OUTSIDE)
  await expect.poll(() => count(SMALL_FORM)).toBe(0)
})

it('the snooze list of a small alarm shows all its rows', async () => {
  await open({ width: 520, height: 216, hash: '#reminder=alert' })
  await click('.select')
  const seen = (): Promise<boolean[]> =>
    read(() =>
      [...document.querySelectorAll('[role=option]')].map((row) => {
        const { x, top, bottom } = row.getBoundingClientRect()
        return [top + 2, bottom - 2].every((y) => row.contains(document.elementFromPoint(x + 9, y)))
      })
    )
  await expect.poll(seen).toEqual([true, true, true, true, true, true])
  // And the field: the list is above it.
  const field = await read(() => {
    const { x, y } = document.querySelector('.select')!.getBoundingClientRect()
    return document
      .elementFromPoint(x + 9, y + 2)
      ?.closest('.select')
      ?.textContent.trim()
  })
  expect(field).toBe('1 min before start')
})

type Screen = {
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
const agent = (name: string, args: Record<string, unknown>): Promise<Screen> =>
  read((name, args) => window.agent(name, args) as Promise<Screen>, name, args)

it('an agent sees which option Enter picks', async () => {
  await open()
  await press('c')
  await click('button', 'Time zone')
  await agent('fill', { name: 'Event start time zone', value: 'tok' })
  const active = async (): Promise<string[]> =>
    (await agent('snapshot', {})).controls.filter((c) => c.active).map((c) => c.name)
  await expect.poll(active).toEqual(['(GMT+09:00) Japan Standard Time, Japan'])
})

it('an agent opens the zones with a click', async () => {
  await open()
  await press('c')
  await click('button', 'Time zone')
  await agent('click', { name: 'Event start time zone' })
  await expect.poll(() => count('[role=option]')).toBeGreaterThan(5)
  expect(await focus()).toBe('Event start time zone')
})

it('an agent fills a closed select by its text, and sees only the lists that are open', async () => {
  await open()
  await press('c')
  await expect.poll(() => count('[aria-label="Reminder 1 unit"]')).toBeGreaterThan(0)
  const { controls } = await agent('fill', { name: 'Calendar', value: 'family · ANNA@example.com' })
  expect(controls.filter(({ role }) => role === 'option')).toEqual([])
  expect(controls.find(({ name }) => name === 'Calendar')).toMatchObject({
    role: 'combobox',
    value: 'Family · anna@example.com'
  })
  await expect(agent('fill', { name: 'Reminder 1 unit', value: 'year' })).rejects.toThrow(
    'No option "year". Options: minutes, hours, days, weeks'
  )
  const lists = async (): Promise<Screen['controls']> => {
    await nextFrame()
    const { controls } = await agent('snapshot', {})
    return controls.filter((c) => c.role === 'option' || c.expanded)
  }
  expect(await lists()).toEqual([])
  await agent('click', { name: 'Calendar' })
  expect(await lists()).not.toEqual([])
  await agent('fill', { name: 'All day', value: 'true' })
  expect(await lists()).toEqual([])
})

describe('selects of the event dialog', () => {
  const CALENDAR = '.repeat-row + .field .select'
  const REPEAT = '.select[aria-label=Recurrence]'
  const COLOR = '.field:has(.dot) .select'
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

  it('closes the calendars with Shift+Tab and stays on the field, and with Tab goes on', async () => {
    await openDialog(CALENDAR)
    for (const [key, next] of [
      ['Shift+Tab', 'Calendar'],
      ['Tab', 'Color']
    ]) {
      await press('ArrowDown')
      await expect.poll(() => select(CALENDAR)).toMatchObject({ open: true })
      await press('ArrowDown', key)
      await expect
        .poll(() => select(CALENDAR), { message: key })
        .toEqual({ value: 'anna@example.com', open: false })
      const name = await read(() => document.activeElement!.getAttribute('aria-labelledby') ?? '')
      expect(await read((id) => document.getElementById(id)?.textContent, name), key).toBe(next)
    }
  })

  it('takes the focus with a click on the label, and no key changes a closed field', async () => {
    await openDialog(CALENDAR)
    await press('Tab')
    await click('.repeat-row + .field div', 'Calendar')
    for (const key of ['f', 'Home', 'End', 'PageDown', 'ArrowLeft', 'ArrowRight']) {
      await press(key)
      await nextFrame()
      expect(await select(CALENDAR), key).toEqual({ value: 'anna@example.com', open: false })
    }
    await press('ArrowDown')
    await expect.poll(() => select(CALENDAR)).toMatchObject({ open: true })
  })

  it('a key right after Esc does not change the closed field', async () => {
    await openDialog(CALENDAR)
    await press('ArrowDown')
    await expect.poll(() => select(CALENDAR)).toMatchObject({ open: true })
    await press('Escape', 'f')
    await nextFrame()
    expect(await select(CALENDAR)).toEqual({ value: 'anna@example.com', open: false })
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
    await openDialog(COLOR, { highContrast: true })
    await press('ArrowDown')
    await expect.poll(() => select(COLOR)).toMatchObject({ open: true })
    const colors = await read(() =>
      [...document.querySelectorAll('[role=option] .dot:not(.ring)')].map(
        (el) => getComputedStyle(el).backgroundColor
      )
    )
    expect(new Set(colors).size).toBe(11)
  })
})

describe('wrong fields', () => {
  const field = (name: string): Promise<void> =>
    read((name) => {
      const el = document.querySelector<HTMLInputElement>(`dialog [aria-label="${name}"]`)!
      el.focus()
      if (el.type === 'number' || el.type === 'text') el.select()
    }, name)
  // Empties the first part of a date or time, such as the month. The rest stays.
  const halve = async (name: string): Promise<void> => {
    await field(name)
    await press('Backspace')
  }
  const amount = async (value: string, n = 1): Promise<void> => {
    await field(`Reminder ${n} time`)
    await press('Backspace', ...value)
  }
  // Each wrong field with the text it points to, or nothing for a field without one.
  const wrong = (): Promise<Record<string, string | undefined>> =>
    read(() =>
      Object.fromEntries(
        [...document.querySelectorAll('dialog [aria-invalid=true]')].map((el) => [
          el.ariaLabel,
          document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent
        ])
      )
    )
  const countBubbles = (): Promise<void> =>
    read(() => {
      window.bubbles = 0
      addEventListener(
        'invalid',
        (e) => setTimeout(() => e.defaultPrevented || window.bubbles!++),
        true
      )
    })
  const bubbles = async (): Promise<number | undefined> => {
    await nextFrame()
    return read(() => window.bubbles)
  }
  const START = { 'Start date': 'Enter a start date.' }
  const END = { 'End time': 'Enter an end time.' }
  const openEvent = async (options?: Parameters<typeof open>[0]): Promise<void> => {
    await open(options)
    await press('c')
    await expect.poll(() => count('dialog [aria-label="Start date"]')).toBe(1)
  }
  // The dialog is on the tab "Event settings".
  const openSettings = async (): Promise<void> => {
    await open()
    await click('button', 'Settings')
    await click('[role=tab]', 'Event settings')
    await click('button', 'Add reminder')
    await click('button', 'Add reminder')
  }

  it.each([
    ['Save', () => click('button', 'Save')],
    ['Enter', () => press('Enter')],
    ['Ctrl+S', () => press('Ctrl+s')]
  ])('of an event stop %s, and each one has its text until it is right', async (_, save) => {
    await openEvent()
    await countBubbles()
    await halve('End time')
    await halve('Start date')
    await press('Tab')
    expect(await wrong()).toEqual({})
    await save()
    await expect.poll(wrong).toEqual({ ...START, ...END })
    expect(await focus()).toBe('Start date')
    expect((await agent('snapshot', {})).messages).toEqual(Object.values({ ...START, ...END }))
    expect(await bubbles()).toBe(0)
    // Another part of the date: the month is still missing.
    await press('ArrowRight', 'ArrowUp')
    expect(await wrong()).toEqual({ ...START, ...END })
    await field('End time')
    await press('1', '1')
    await expect.poll(wrong).toEqual(START)
    await press('Ctrl+s')
    await expect.poll(focus).toBe('Start date')
    expect(await saves()).toBe(0)
    await press('1', '2')
    await expect.poll(wrong).toEqual({})
    // Wrong again: no text before the next Save.
    await press('ArrowLeft', 'Backspace')
    expect(await wrong()).toEqual({})
    await press('1', '2', 'Ctrl+s')
    await expect.poll(saves).toBe(1)
  })

  it('of an event do not move its row in a small window', async () => {
    const row = (): Promise<string> =>
      read(() =>
        JSON.stringify(
          [...document.querySelectorAll('.when input, .when span')].map((el) =>
            el.getBoundingClientRect()
          )
        )
      )
    await openEvent({ width: 720, height: 480 })
    const before = await row()
    await halve('Start date')
    await halve('End time')
    await press('Ctrl+s')
    await expect.poll(wrong).toEqual({ ...START, ...END })
    expect(await row()).toBe(before)
    // Empty is still wrong.
    await agent('fill', { name: 'End time', value: '' })
    expect(await wrong()).toEqual({ ...START, ...END })
  })

  it('the text of a reminder is in view, and goes with another amount or unit', async () => {
    await openEvent({ width: 720, height: 480 })
    await amount('41000')
    // At the lower edge: the browser scrolls only to a field that is out of view.
    await read(() =>
      document.querySelector('[aria-label="Reminder 1 time"]')!.scrollIntoView({ block: 'end' })
    )
    await press('Enter')
    const text = 'Enter a whole number from 0 to 40320.'
    await expect.poll(wrong).toEqual({ 'Reminder 1 time': text })
    await nextFrame()
    const seen = await read(() => {
      const el = document.querySelector('dialog [role=alert]')!
      const { x, top, bottom } = el.getBoundingClientRect()
      return [top + 2, bottom - 2].every((y) => el.contains(document.elementFromPoint(x + 2, y)))
    })
    expect(seen).toBe(true)
    expect(await focus()).toBe('Reminder 1 time')
    await press('Backspace')
    await expect.poll(wrong).toEqual({})
    await agent('fill', { name: 'Reminder 1 unit', value: 'weeks' })
    await press('Ctrl+s')
    await expect.poll(wrong).toEqual({ 'Reminder 1 time': 'Enter a whole number from 0 to 4.' })
    await agent('fill', { name: 'Reminder 1 unit', value: 'minutes' })
    await expect.poll(wrong).toEqual({})
    expect(await saves()).toBe(0)
  })

  // This hidden window has no tooltips. Chromium takes the nearest title, and its own message when there is none.
  it('have no tooltip with the message of the browser', async () => {
    await openEvent()
    await halve('End time')
    const titles = await read(() =>
      [...document.querySelectorAll('dialog input:invalid')].map((el) =>
        el.closest('[title]')?.getAttribute('title')
      )
    )
    expect(titles).toEqual([''])
  })

  it('of Settings show their tab, and an agent sees the texts at once', async () => {
    await openSettings()
    await amount('')
    await amount('1.5', 2)
    await click('[role=tab]', 'General')
    const { messages } = await agent('click', { name: 'Save' })
    const text = 'Enter a whole number from 0 to 40320.'
    expect(messages).toEqual([text, text])
    expect(await focus()).toBe('Reminder 1 time')
    await press('5')
    await expect.poll(() => count('dialog .field-error')).toBe(1)
    await amount('1', 2)
    await expect.poll(() => count('dialog .field-error')).toBe(0)
    await press('Ctrl+s')
    await expect.poll(saves).toBe(1)
  })

  it('of Go to date keep it open until the date is right', async () => {
    await open()
    await countBubbles()
    await press('g')
    await expect.poll(focus).toBe('Date')
    await press(...'2/31/2026')
    expect(await wrong()).toEqual({})
    await press('Enter')
    await expect.poll(wrong).toEqual({ Date: 'Enter a date like 12/24/2026.' })
    expect(await bubbles()).toBe(0)
    await field('Date')
    await press('Backspace')
    expect(await wrong()).toEqual({ Date: 'Enter a date like 12/24/2026.' })
    await press('Enter')
    expect(await count('dialog')).toBe(1)
    await press(...'2/28/2026')
    await expect.poll(wrong).toEqual({})
    await press('Enter')
    await expect.poll(() => count('dialog')).toBe(0)
    expect(await count('[aria-label^="Saturday, February 28"]')).toBeGreaterThan(0)
  })
})

describe('a new start of an event', () => {
  // Start date, start time, end time, end date. An all-day event has only the dates.
  const when = (): Promise<string[]> =>
    read(() =>
      [...document.querySelectorAll<HTMLInputElement>('.when input')].map((el) => el.value)
    )
  // Puts the focus on a part of a date (0 month, 1 day, 2 year) or time.
  const part = async (name: string, n: number): Promise<void> => {
    await read((name) => {
      ;(document.activeElement as HTMLElement).blur()
      document.querySelector<HTMLElement>(`dialog [aria-label="${name}"]`)!.focus()
    }, name)
    for (let i = 0; i < n; i++) await press('Tab')
  }
  // From 24 Dec 09:00 to 26 Dec 17:00.
  const openEvent = async (): Promise<void> => {
    await open()
    await press('c')
    for (const [name, value] of [
      ['Start date', '2026-12-24'],
      ['Start time', '09:00'],
      ['End date', '2026-12-26'],
      ['End time', '17:00']
    ])
      await agent('fill', { name, value })
  }

  it('keeps the length when its year is typed', async () => {
    await openEvent()
    await part('Start date', 2)
    for (const [key, year] of [
      ['2', '0002'],
      ['0', '0020'],
      ['2', '0202']
    ]) {
      await press(key)
      expect(await when()).toEqual([`${year}-12-24`, '09:00', '17:00', '2026-12-26'])
    }
    await press('7')
    expect(await when()).toEqual(['2027-12-24', '09:00', '17:00', '2027-12-26'])
    // One digit too many.
    await press('7')
    expect(await when()).toEqual(['20277-12-24', '09:00', '17:00', '2027-12-26'])
    await part('Start date', 2)
    await press(...'2026', 'Enter')
    expect(await when()).toEqual(['2026-12-24', '09:00', '17:00', '2026-12-26'])
    await expect.poll(saves).toBe(1)
  })

  it('keeps the days of an all-day event when its year is typed', async () => {
    await openEvent()
    // The hidden time does not count.
    await part('Start time', 0)
    await press('Delete')
    await click('label', 'All day')
    await part('Start date', 2)
    for (const key of '202') {
      await press(key)
      expect((await when())[1]).toBe('2026-12-26')
    }
    await press('7')
    expect(await when()).toEqual(['2027-12-24', '2027-12-26'])
    // The length is still there when the time comes back.
    await click('label', 'All day')
    await part('Start time', 0)
    await press(...'1100a')
    expect(await when()).toEqual(['2027-12-24', '11:00', '19:00', '2027-12-26'])
  })

  it.each([
    ['timed', '26'],
    ['timed', '20266'],
    ['all-day', '26'],
    ['all-day', '20266']
  ])('stops Save of a %s event in the year %s', async (kind, year) => {
    await openEvent()
    if (kind === 'all-day') await click('label', 'All day')
    await part('Start date', 2)
    await press(...year, 'Ctrl+s')
    await expect.poll(() => count('dialog .field-error')).toBe(1)
    expect((await agent('snapshot', {})).messages).toEqual(['Enter a start date.'])
    expect(await focus()).toBe('Start date')
    expect(await saves()).toBe(0)
  })

  it('does not change an end that is half typed', async () => {
    await openEvent()
    await part('End date', 2)
    await press('2', '0')
    await part('Start time', 0)
    await press('1', '1')
    expect(await when()).toEqual(['2026-12-24', '11:00', '17:00', '0020-12-26'])
    await part('End date', 2)
    await press(...'2026')
    // The length counts from the start of now.
    await part('Start time', 0)
    await press('1', '0')
    expect(await when()).toEqual(['2026-12-24', '10:00', '16:00', '2026-12-26'])
    // Only its year is missing: the month and the day stay in the field.
    await part('End date', 2)
    await press('Delete')
    await part('Start date', 1)
    await press('2', '5')
    await part('End date', 2)
    await press(...'2026')
    expect(await when()).toEqual(['2026-12-25', '10:00', '16:00', '2026-12-26'])
    // One digit too many.
    await part('End date', 2)
    await press(...'20266')
    await part('Start time', 0)
    await press('1', '1')
    expect(await when()).toEqual(['2026-12-25', '11:00', '16:00', '20266-12-26'])
  })

  it('does not change the end of an all-day event that is half typed', async () => {
    await openEvent()
    await click('label', 'All day')
    await part('End date', 2)
    await press('Delete')
    await part('Start date', 1)
    await press('2', '5')
    await part('End date', 2)
    await press(...'2026')
    expect(await when()).toEqual(['2026-12-25', '2026-12-26'])
  })

  it('does not add the days of the years on the way to a weekly rule', async () => {
    await openEvent()
    await click('.repeat-row .select', 'Recurrence')
    await click('[role=option]', 'Custom...')
    await click('dialog button', 'Monday')
    await click('dialog button', 'Done')
    await part('Start date', 2)
    await press(...'2026')
    expect(
      await read(() => document.querySelector('.repeat-row .select')!.textContent!.trim())
    ).toBe('Weekly on Monday, Thursday')
  })

  it('stops Done of a custom repeat that ends in the year 20266', async () => {
    await openEvent()
    await click('.repeat-row .select', 'Recurrence')
    await click('[role=option]', 'Custom...')
    await click('dialog label', 'On')
    await read(() => document.querySelector<HTMLElement>('dialog dialog [type=date]')!.focus())
    await press('Tab', 'Tab', ...'20266')
    await click('dialog button', 'Done')
    expect(await read(() => document.querySelector('#repeat-error')?.textContent)).toBe(
      'Choose an end date.'
    )
    await press('Tab', 'Tab', ...'2027')
    await click('dialog button', 'Done')
    await expect.poll(() => count('dialog')).toBe(1)
  })
})

describe('reminders of an event', () => {
  const amounts = (): Promise<string[]> =>
    read(() =>
      [...document.querySelectorAll<HTMLInputElement>('dialog .reminder input')]
        .filter((el) => el.checkVisibility())
        .map((el) => el.value)
    )
  const texts = (): Promise<string[]> =>
    read(() =>
      [...document.querySelectorAll<HTMLElement>('dialog .reminders .field-error')]
        .filter((el) => el.checkVisibility())
        .map((el) => el.textContent)
    )
  const type = async (name: string, value: string): Promise<void> => {
    await read((name) => {
      const el = [
        ...document.querySelectorAll<HTMLInputElement>(`dialog [aria-label="${name}"]`)
      ].find((el) => el.checkVisibility())!
      el.focus()
      el.select()
    }, name)
    await press('Backspace', ...value)
  }
  const addGuest = async (): Promise<void> => {
    await read(() =>
      document.querySelector<HTMLElement>('dialog input[aria-label=Guests]')!.focus()
    )
    await press(...'a@example.com', 'Enter')
    await expect.poll(() => count('.guest-list')).toBe(1)
  }
  const TEXT = 'Enter a whole number from 0 to 40320.'

  it('an agent sees and changes only the list in use', async () => {
    await open()
    await press('c')
    await type('Reminder 1 time', '')
    await press('Ctrl+s')
    await expect.poll(texts).toEqual([TEXT])
    // The dialog scrolls to the text first.
    await nextFrame()
    const { messages, controls } = await agent('snapshot', {})
    expect(messages).toContain(TEXT)
    const { ref } = controls.find((c) => c.name === 'Reminder 1 time')!
    await click('label', 'All day')
    await expect.poll(texts).toEqual([])
    await expect(agent('fill', { ref, value: '7' })).rejects.toThrow('This ref is gone')
    expect((await agent('snapshot', {})).messages).not.toContain(TEXT)
    await click('label', 'All day')
    await expect.poll(amounts).toEqual([''])
  })

  it.each([
    ['', 'the first guest', addGuest],
    ['99999', 'the first guest', addGuest],
    ['1.5', 'the first guest', addGuest],
    ['99999', 'a video call', () => click('dialog button', 'Add Google Meet')],
    [
      '99999',
      'another calendar',
      async () => {
        await click('.repeat-row + .field .select')
        await press('ArrowDown', 'Enter')
      }
    ]
  ])('keep the wrong number "%s" after %s', async (value, _, change) => {
    await open()
    await press('c')
    await type('Reminder 1 time', value)
    await press('Ctrl+s')
    await expect.poll(texts).toEqual([TEXT])
    await change()
    await nextFrame()
    expect(await amounts()).toEqual([value])
    expect(await texts()).toEqual([TEXT])
    await press('Ctrl+s')
    await nextFrame()
    expect(await saves()).toBe(0)
  })

  // The minutes of an empty amount were 0, like this default.
  it('keep an emptied number also when the default is 0', async () => {
    await open()
    await press('s')
    await click('[role=tab]', 'Event settings')
    await click('[aria-label="Other timed events"] button', 'Add reminder')
    // From the type of the new row to its number.
    await press('Tab', '0', 'Ctrl+s')
    await expect.poll(saves).toBe(1)
    await read(() => window.saves[0].done())
    await expect.poll(() => count('dialog')).toBe(0)
    // In Settings too: emptying it is a change, so Esc asks.
    await press('s')
    await click('[role=tab]', 'Event settings')
    await read(() =>
      document.querySelector<HTMLElement>('[aria-label="Other timed events"] input')!.focus()
    )
    await press('Backspace', 'Escape')
    await expect.poll(focus).toBe('Keep editing')
    await click('dialog button', 'Discard changes')
    await expect.poll(() => count('dialog')).toBe(0)
    await press('c')
    await expect.poll(amounts).toEqual(['10', '0'])
    await type('Reminder 2 time', '')
    await addGuest()
    expect(await amounts()).toEqual(['10', ''])
  })

  it('keep wrong numbers of both kinds while All day goes on and off', async () => {
    await open()
    await press('c')
    await type('Reminder 1 time', '')
    await press('Ctrl+s')
    await expect.poll(texts).toEqual([TEXT])
    // The dialog scrolls to the text first.
    await nextFrame()
    await click('label', 'All day')
    await click('dialog button', 'Add reminder')
    await type('Reminder 1 days or weeks before', '99')
    expect(await texts()).toEqual([])
    await click('label', 'All day')
    await expect.poll(amounts).toEqual([''])
    expect(await texts()).toEqual([TEXT])
    await click('label', 'All day')
    await expect.poll(amounts).toEqual(['99'])
    // The wrong number of the other kind does not stop Save.
    await type('Reminder 1 days or weeks before', '1')
    await press('Ctrl+s')
    await expect.poll(saves).toBe(1)
  })

  it('follow the defaults of a meeting while they are untouched', async () => {
    await open()
    await press('c')
    await expect.poll(amounts).toEqual(['10'])
    await addGuest()
    expect(await amounts()).toEqual(['10', '2'])
  })
})

describe('a held key', () => {
  const FREE_DAY = 'main [role=gridcell]:not([aria-hidden])'
  const focusOn = async (selector: string, name = ''): Promise<void> => {
    await expect.poll(() => count(selector)).toBeGreaterThan(0)
    await read(
      (selector, name) =>
        [...document.querySelectorAll<HTMLElement>(selector)]
          .find((el) => el.checkVisibility() && (el.ariaLabel ?? el.textContent!).includes(name))!
          .focus(),
      selector,
      name
    )
  }
  const title = (): Promise<string | undefined> =>
    read(() => document.querySelector<HTMLInputElement>('input[aria-label=Title]')?.value)
  // Ends each save at once, so the form closes while the key is still down.
  const saved = (): Promise<void> => read(() => window.saves.forEach((save) => save.done()))
  const refused = (): Promise<void> => read(() => window.saves.forEach((save) => save.fail()))

  it.each(['Enter', ' '])(
    '"%s" on a free day opens the small form, and saves and types nothing',
    async (key) => {
      await open()
      await focusOn(FREE_DAY)
      await hold(key, saved)
      expect(await count(SMALL_FORM)).toBe(1)
      expect(await title()).toBe('')
      expect(await saves()).toBe(0)
    }
  )

  it.each([
    ['the small form', 'Enter', () => press('Enter')],
    ['the event dialog', 'Enter', () => press('c')],
    ['the event dialog', 'Ctrl+s', () => press('c')]
  ])('of %s saves once with %s, and opens nothing after it', async (_, key, show) => {
    await open()
    await focusOn(FREE_DAY)
    await show()
    await expect.poll(title).toBe('')
    await press(...'lunch')
    await hold(key, saved)
    expect(await saves()).toBe(1)
    await expect.poll(() => count(`${SMALL_FORM}, dialog`)).toBe(0)
  })

  it.each([
    ['the small form', 'Enter', () => press('Enter')],
    ['the event dialog', 'Enter', () => press('c')],
    ['the event dialog', 'Ctrl+s', () => press('c')],
    ['Settings', 'Ctrl+s', () => press('s')]
  ])('of %s does not save again with %s after a failed save', async (_, key, show) => {
    await open()
    await focusOn(FREE_DAY)
    await show()
    await expect.poll(() => count('button[type=submit]')).toBe(1)
    await hold(key, refused)
    expect(await saves()).toBe(1)
    // A new press does.
    await press(key)
    await expect.poll(saves).toBe(2)
  })

  it.each([
    ['c', '[aria-label=Title]', ''],
    ['g', '[aria-label=Date]', '12/24/2026'],
    ['/', '[aria-label=Search]', '']
  ])('"%s" does not type in the field that it opens', async (key, field, value) => {
    await open()
    await focusOn(FREE_DAY)
    await hold(key)
    expect(
      await read((field) => document.querySelector<HTMLInputElement>(`input${field}`)?.value, field)
    ).toBe(value)
  })

  it('Enter deletes, but does not answer the question about the guests', async () => {
    await open()
    await click('button', 'Design review')
    await focusOn('[role=dialog] button', 'Delete event')
    await hold('Enter')
    expect(await focus()).toContain('cancellation emails')
    await press('Enter')
    expect(await count('dialog')).toBe(1)
    expect(await count('.toast')).toBe(0)
  })

  it('Delete deletes once, also when it waits for the repeat rule', async () => {
    await open()
    await read(() => {
      const waiting: (() => void)[] = []
      window.api.getSeries = () =>
        new Promise((_, reject) => waiting.push(() => reject(new Error('No connection'))))
      window.endSeries = () => waiting.forEach((end) => end())
      const details = window.api.getEventDetails
      window.api.getEventDetails = async (id) => ({ ...(await details(id))!, guests: [] })
      window.api.deleteEvent = () => {
        document.title = 'sent'
        return new Promise(() => {})
      }
    })
    await click('button', 'Weekly plan')
    await expect.poll(() => count('[role=dialog]')).toBe(1)
    await hold('Delete')
    await read(() => window.endSeries!())
    await expect.poll(focus).toBe('Delete recurring event')
    await press('Enter')
    expect(await count('.toast')).toBe(0)
    await click('dialog button', 'OK')
    await expect.poll(() => count('.toast button')).toBe(2)
    // A second delete would send the first one, and its Undo would be gone.
    expect(await read(() => document.title)).not.toBe('sent')
  })

  it('Enter deletes an event, and makes no new one', async () => {
    await open()
    await click('button', 'Dentist')
    await focusOn('[role=dialog] button', 'Delete event')
    await hold('Enter', saved)
    await expect.poll(() => count('.toast button')).toBe(2)
    expect(await count(SMALL_FORM)).toBe(0)
    expect(await saves()).toBe(0)
  })

  it.each([
    ['Enter', 'the event dialog', 'c'],
    ['Escape', 'the event dialog', 'c'],
    ['Enter', 'Settings', 's'],
    ['Escape', 'Settings', 's']
  ])('%s that closes %s does not answer "Discard changes?"', async (key, form, shortcut) => {
    await open()
    await press(shortcut)
    if (form === 'Settings') await click('[role=tab]', 'Event settings')
    await click('dialog button', 'Add reminder')
    if (key === 'Enter') await focusOn('dialog button', 'Cancel')
    await hold(key)
    expect(await focus()).toBe('Keep editing')
  })

  it('Escape closes a list, but not the dialog around it', async () => {
    await open()
    await press('c')
    await click('dialog button', 'Time zone')
    await press('t', 'o')
    await expect.poll(() => count('[role=option]')).toBeGreaterThan(0)
    await hold('Escape')
    expect(await count('dialog')).toBe(2)
  })

  it.each([
    ['guest', () => focusOn('.guest-list button', 'Remove a@example.com'), '.guest-list .remove'],
    ['reminder', () => focusOn('button', 'Remove reminder 1'), 'dialog .reminder']
  ])('Enter removes one %s', async (_, prepare, rows) => {
    await open()
    await press('c')
    await click('dialog button', 'Add reminder')
    await focusOn('dialog input[aria-label=Guests]')
    for (const name of 'abc') await press(...`${name}@example.com`, 'Enter')
    await prepare()
    const before = await count(rows)
    await hold('Enter')
    expect(await count(rows)).toBe(before - 1)
  })

  it.each(['Enter', ' '])('"%s" from another program does nothing in an alarm', async (key) => {
    await open({ width: 520, height: 260, hash: '#reminder=alert' })
    await read(() => {
      window.api.answerReminder = async () => void (document.title += 'answered ')
    })
    await focusOn('button', 'Dismiss')
    await hold(key, undefined, true)
    expect(await read(() => document.title)).not.toContain('answered')
    await press(key)
    await expect.poll(() => read(() => document.title)).toContain('answered')
  })

  it('Space from another program presses no button, also after it was pressed here', async () => {
    const week = (): Promise<string> =>
      read(() => document.querySelector('main [role=columnheader] button')!.ariaLabel!)
    await open()
    await focusOn('header button', 'Next week')
    await press(' ')
    await expect.poll(week).toContain('December 27')
    await read(() => window.dispatchEvent(new Event('blur')))
    await hold(' ', undefined, true)
    await nextFrame()
    expect(await week()).toContain('December 27')
    await press(' ')
    await expect.poll(week).toContain('January 3')
  })

  it('moves with the arrows and "j", and types and erases in its own field', async () => {
    await open()
    await focusOn(FREE_DAY)
    await hold('j')
    // Eight weeks after December 24.
    await expect.poll(() => count('[aria-label$="Thursday, February 18"]')).toBeGreaterThan(0)
    await press('t')
    await press('m')
    await focusOn(FREE_DAY)
    const first = await focus()
    await hold('ArrowRight')
    // Eight days on.
    await press('ArrowUp', 'ArrowLeft')
    expect(await focus()).toBe(first)
    await press('c')
    await expect.poll(title).toBe('')
    await hold('x')
    expect(await title()).toBe('x'.repeat(8))
    await hold(' ')
    expect(await title()).toBe('x'.repeat(8) + ' '.repeat(8))
    await hold('Backspace')
    expect(await title()).toBe('x'.repeat(8))
    await focusOn('dialog textarea')
    await hold('Enter')
    expect(await read(() => document.querySelector('textarea')!.value)).toBe('\n'.repeat(8))
  })
})

describe('an answer that comes late', () => {
  type Call = 'getSeries' | 'getEventDetails' | 'listEvents' | 'removeAccount'
  // From now on main answers this call only at answer().
  const wait = (call: Call, newestFirst = false): Promise<void> =>
    read((call, newestFirst) => {
      const api = window.api as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>
      const now = api[call]
      const waiting: (() => void)[] = []
      api[call] = (...args) => new Promise((done) => waiting.push(() => done(now(...args))))
      window.answer = (count = waiting.length) => waiting.splice(newestFirst ? -count : 0, count).forEach((end) => end())
    }, call, newestFirst)
  // count: only the first ones.
  const answer = async (count = 9): Promise<void> => {
    await read((count) => window.answer!(count), count)
    await nextFrame()
  }
  // The names of the open windows.
  const windows = (): Promise<string[]> =>
    read(() =>
      [...document.querySelectorAll('dialog[open], [role=dialog], [role=menu]')].map((el) => {
        const title = document.getElementById(el.getAttribute('aria-labelledby') ?? '')
        return (title?.textContent ?? el.ariaLabel)!.trim()
      })
    )
  const openCard = async (name: string): Promise<void> => {
    await click('main button', name)
    await expect.poll(windows).toEqual([name])
  }
  const lunch = async (): Promise<void> => {
    await press('Escape')
    await expect.poll(windows).toEqual([])
    await clickAt(FREE_TIME)
    await expect.poll(focus).toBe('Title')
    await press(...'lunch')
  }
  const search = async (): Promise<void> => {
    await click('button', 'Search')
    await expect.poll(focus).toBe('Search')
    await press('m', 'e')
  }
  const deleteFromMenu = async (): Promise<void> => {
    await click('main button', 'Weekly plan', 'right')
    await click('[role=menu] button', 'Delete')
  }
  const noGuests = (): Promise<void> =>
    read(() => {
      const details = window.api.getEventDetails
      window.api.getEventDetails = async (id) => ({ ...(await details(id))!, guests: [] })
    })
  const callHome = { id: 12, start: Date.UTC(2026, 11, 24, 9), allDay: false }
  const showCallHome = (): Promise<void> => read((event) => window.show(event as never), callHome)

  beforeEach(async () => {
    await open()
    await read(() => {
      const repeat = {
        freq: 'weekly',
        interval: 1,
        days: [1],
        monthly: 'day',
        until: null,
        count: null
      }
      window.api.getSeries = async () =>
        ({ repeat, first: Date.UTC(2026, 11, 7, 9), zone: 'Europe/Lisbon' }) as never
    })
  })

  const PLACES: [string, Call, () => Promise<void>, string][] = [
    [
      '"e" on a series',
      'getSeries',
      () => openCard('Weekly plan').then(() => press('e')),
      'Edit event'
    ],
    [
      'the pencil',
      'getEventDetails',
      () => openCard('Dentist').then(() => click('button', 'Edit event')),
      'Edit event'
    ],
    [
      'Delete on a series',
      'getSeries',
      () => openCard('Weekly plan').then(() => press('Delete')),
      'Delete recurring event'
    ],
    [
      'Delete on a meeting',
      'getEventDetails',
      () => openCard('Design review').then(() => press('Delete')),
      'cancellation emails'
    ],
    ['Delete in the menu', 'getSeries', deleteFromMenu, 'Delete recurring event'],
    ['a drag of a series', 'getSeries', () => dragDown('Weekly plan', 60), 'Edit recurring event'],
    [
      'a drag of a meeting',
      'getEventDetails',
      () => dragDown('Design review', 60),
      'update emails'
    ],
    ['a click on a reminder', 'listEvents', showCallHome, 'Call home']
  ]

  it.each(PLACES)('%s still opens its window', async (_, call, act, name) => {
    await wait(call)
    await act()
    // The start of Alt+Tab to another program, and a volume key.
    await press('Alt', 'AudioVolumeUp')
    await answer()
    await expect.poll(async () => (await windows()).at(-1)).toContain(name)
    expect(await saves()).toBe(0)
  })

  it.each(PLACES)('%s does not cover a new event that the user types', async (_, call, act) => {
    await wait(call)
    await act()
    await lunch()
    await answer()
    expect(await windows()).toEqual(['New event'])
    await press('!')
    expect(
      await read(() => document.querySelector<HTMLInputElement>('[aria-label=Title]')!.value)
    ).toBe('lunch!')
    expect(await saves()).toBe(0)
  })

  it.each(PLACES)('%s does not replace the card that the user opens', async (_, call, act) => {
    await wait(call)
    await act()
    if (await count('[role=dialog]')) await press('Escape')
    await openCard('Movie night')
    await answer()
    expect(await windows()).toEqual(['Movie night'])
  })

  it.each(PLACES)('%s opens nothing after Esc and a search', async (_, call, act) => {
    await wait(call)
    await act()
    await press('Escape')
    await expect.poll(windows).toEqual([])
    await search()
    await answer()
    expect(await windows()).toEqual([])
    expect(await focus()).toBe('Search')
  })

  it.each([
    ['Delete', 'e', 'Edit event'],
    ['e', 'Delete', 'Delete recurring event']
  ])(
    'after %s and then "%s", only the second one opens its window',
    async (first, second, name) => {
      await openCard('Weekly plan')
      await wait('getSeries')
      await press(first, second)
      await answer(1)
      expect(await windows()).toEqual(['Weekly plan'])
      await answer()
      await expect.poll(async () => (await windows()).at(-1)).toBe(name)
    }
  )

  it.each([
    ['e', 'Edit event', []],
    ['Delete', 'Delete recurring event', ['Weekly plan']]
  ])('"%s" pressed again opens its window at the first answer, once', async (key, name, left) => {
    await openCard('Weekly plan')
    await wait('getSeries')
    await press(key, key)
    await answer(1)
    await expect.poll(async () => (await windows()).at(-1)).toBe(name)
    await press('Escape')
    await expect.poll(windows).toEqual(left)
    await answer()
    expect(await windows()).toEqual(left)
  })

  it.each([
    ['Delete in the menu', deleteFromMenu, 'Delete recurring event'],
    ['a drag', () => dragDown('Weekly plan', 60), 'Edit recurring event']
  ])('%s done again opens its window at the first answer, once', async (_, act, name) => {
    await wait('getSeries')
    await act()
    await act()
    await answer(1)
    await expect.poll(windows).toEqual([name])
    await press('Escape')
    await expect.poll(windows).toEqual([])
    await answer()
    expect(await windows()).toEqual([])
    expect(await saves()).toBe(0)
  })

  it('an answer in the middle of a second try opens its window', async () => {
    await wait('getSeries')
    await dragDown('Weekly plan', 60)
    await dragDown('Weekly plan', 60, answer)
    await expect.poll(windows).toEqual(['Edit recurring event'])
    await press('Escape')
    await expect.poll(windows).toEqual([])

    await deleteFromMenu()
    await click('main button', 'Weekly plan', 'right')
    await answer()
    // On top of the menu.
    await expect.poll(windows).toEqual(['Weekly plan', 'Delete recurring event'])
  })

  it.each([
    ['Close on an older message', () => click('.toast button', 'Close')],
    ['the scroll bar', () => clickAt({ x: 1179, y: 400 })],
    ['a click on nothing', () => click('header .logo')],
    ['"j"', () => press('j')]
  ])('%s does not end a drag that waits', async (_, act) => {
    await openCard('Design review')
    await click('button', 'Copy meeting link')
    await expect.poll(() => count('.toast')).toBe(1)
    await press('Escape')
    await wait('getSeries')
    await dragDown('Weekly plan', 60)
    await act()
    await answer()
    await expect.poll(windows).toEqual(['Edit recurring event'])
  })

  it('an answer for an older card does not open the edit window', async () => {
    await openCard('Weekly plan')
    await wait('getSeries')
    await press('e', 'Escape')
    await expect.poll(windows).toEqual([])
    await openCard('Weekly plan')
    await press('e')
    await answer(1)
    expect(await windows()).toEqual(['Weekly plan'])
    await answer()
    await expect.poll(windows).toEqual(['Edit event'])
  })

  it('the edit window has the times that a sync changed meanwhile', async () => {
    await openCard('Weekly plan')
    await wait('getSeries')
    await press('e')
    await read(() => {
      const list = window.api.listEvents
      window.api.listEvents = async (range) =>
        (await list(range)).map((e) =>
          e.title === 'Weekly plan' ? { ...e, start: e.start - 3_600_000 } : e
        )
      window.changed!({ events: true } as never)
    })
    await expect
      .poll(() => read(() => document.querySelector('[role=dialog]')!.textContent))
      .toContain('8:00')
    await answer()
    await expect.poll(windows).toEqual(['Edit event'])
    const start = await read(
      () => document.querySelector<HTMLInputElement>('dialog [aria-label="Start time"]')!.value
    )
    expect(start).toBe('08:00')
  })

  it('the edit window has the times of a move that still saves', async () => {
    await dragDown('Dentist', 60)
    await expect.poll(saves).toBe(1)
    await openCard('Dentist')
    // A sync of something else reads the stored events again, with the old times.
    await read(() => window.changed!({ events: true } as never))
    await nextFrame()
    await press('e')
    await expect.poll(windows).toEqual(['Edit event'])
    const start = await read(
      () => document.querySelector<HTMLInputElement>('dialog [aria-label="Start time"]')!.value
    )
    expect(start).toBe('16:15')
  })

  it('a location edit does not rename an event or retry a failed move', async () => {
    await dragDown('Dentist', 60)
    await openCard('Dentist')
    await read(() => {
      const list = window.api.listEvents
      window.api.listEvents = async (range) =>
        (await list(range)).map((e) => (e.id === 6 ? { ...e, title: 'Dentist new' } : e))
      const details = window.api.getEventDetails
      window.api.getEventDetails = async (id) => ({ ...(await details(id))!, guests: [] })
      window.changed!({ events: true } as never)
    })
    await nextFrame()
    await press('e')
    await expect.poll(focus).toBe('Title')
    const title = await read(() => (document.activeElement as HTMLInputElement).value)
    await read(() => {
      window.saves[0].fail()
      window.changed!({ events: true } as never)
    })
    await nextFrame()
    await click('dialog label.field', 'Location')
    await press(...'Lab')
    await click('dialog button', 'Save')
    await nextFrame()
    expect(await read(() => window.updates[1])).toEqual([6, { location: 'Lab' }, {}])
    expect(title).toBe('Dentist new')
  })

  it('a title edit keeps the time that synced while the form was open', async () => {
    await read(() => {
      const details = window.api.getEventDetails
      window.api.getEventDetails = async (id) => ({ ...(await details(id))!, guests: [] })
    })
    await openCard('Dentist')
    await press('e')
    await expect.poll(focus).toBe('Title')
    await read(() => {
      const list = window.api.listEvents
      window.api.listEvents = async (range) =>
        (await list(range)).map((e) =>
          e.id === 6 ? { ...e, start: e.start + 3_600_000, end: e.end + 3_600_000 } : e
        )
      window.changed!({ events: true } as never)
    })
    await nextFrame()
    await press('End', '!')
    await click('dialog button', 'Save')
    await nextFrame()
    expect(await read(() => window.updates[0])).toEqual([6, { title: 'Dentist!' }, {}])
  })

  it.each([60, 120])('two slow reads for a move save only the last drop (%i px)', async (dy) => {
    await noGuests()
    await read(() => {
      window.api.getSeries = async () => null
    })
    await wait('getSeries')
    await dragDown('Weekly plan', 60)
    await dragDown('Weekly plan', dy)
    await answer(1)
    expect(await saves()).toBe(0)
    expect(await count('dialog')).toBe(dy === 60 ? 1 : 0)
    await answer()
    await click('dialog button', 'OK')
    expect(await saves()).toBe(1)
    expect(await read(() => window.updates[0])).toMatchObject([
      5, { start: Date.UTC(2026, 11, 21, dy === 60 ? 10 : 11, dy === 60 ? 15 : 30) }, { scope: 'event' }
    ])
  })

  it.each([false, true])('both orders of guest replies save only the last drop (newest first %s)', async (newest) => {
    await noGuests()
    await wait('getEventDetails', newest)
    await dragDown('Design review', 60)
    await dragDown('Design review', 120)
    await answer(1)
    expect(await saves()).toBe(newest ? 1 : 0)
    await answer()
    expect(await saves()).toBe(1)
    expect(await read(() => window.updates[0])).toMatchObject([
      1, { start: Date.UTC(2026, 11, 24, 13, 30) }, { scope: 'event' }
    ])
    expect(await windows()).toEqual([])
  })

  it('an agent cannot scroll the grid during a move', async () => {
    await dragDown('Dentist', 60, async () => {
      await read(
        (event) => Promise.resolve(window.agent('openEvent', { event })).catch(() => null),
        callHome
      )
      await nextFrame()
    })
    await nextFrame()
    expect(await read(() => window.updates[0])).toMatchObject([
      6,
      { start: Date.UTC(2026, 11, 22, 16, 15) },
      { scope: 'event' }
    ])
  })

  it('Undo moves the same event back and cancels its pending menu Delete', async () => {
    await noGuests()
    await read(() => {
      const series = window.api.getSeries
      window.api.getSeries = async () => {
        window.api.getSeries = series
        return null
      }
    })
    await dragDown('Weekly plan', 60)
    await click('dialog button', 'OK')
    await read(() => window.saves[0].done())
    await wait('getSeries')
    await deleteFromMenu()
    await click('.toast button', 'Undo')
    await answer()
    expect(await windows()).toEqual([])
    expect(await read(() => window.updates[1])).toMatchObject([
      5,
      { start: Date.UTC(2026, 11, 21, 9) },
      { scope: 'event' }
    ])
  })

  it.each(['move', 'delete'])('a menu Delete cancelled by %s names the event', async (act) => {
    await wait('getSeries')
    await deleteFromMenu()
    if (act === 'move') await dragDown('Dentist', 60)
    else {
      await click('main button', 'Dentist', 'right')
      await click('[role=menu] button', 'Delete')
    }
    await answer()
    expect(await windows()).toEqual([])
    const message = await read(() => document.querySelector('.toast')?.textContent)
    expect(message).toContain('Delete cancelled for "Weekly plan"')
    if (act === 'delete') {
      expect(message).toContain('Dentist')
      await click('.toast button', 'Undo')
      await expect.poll(() => count('main [data-id="6"]')).toBe(1)
    }
  })

  it.each(['card', 'menu'])('Delete on a new card survives the old %s reply', async (from) => {
    await wait('getSeries')
    if (from === 'menu') await deleteFromMenu()
    else {
      await openCard('Weekly plan')
      await press('Delete', 'Escape')
    }
    await openCard('Weekly plan')
    await press('Delete')
    await answer(1)
    expect(await windows()).toEqual(['Weekly plan'])
    await answer()
    expect(await windows()).toEqual(['Weekly plan', 'Delete recurring event'])
    expect(await count('.toast')).toBe(0)
  })

  it.each(['drag', 'menu Delete'])('a new event drawn during %s keeps its title', async (act) => {
    await wait('getSeries')
    if (act === 'drag') await dragDown('Weekly plan', 60)
    else await deleteFromMenu()
    await dragDown(FREE_TIME, 48, () => answer())
    await nextFrame()
    await press(...'Lunch')
    const title = await read(() => document.querySelector<HTMLInputElement>('[aria-label=Title]')?.value)
    expect(title).toBe('Lunch')
    expect(await windows()).toEqual(['New event'])
    expect(await saves()).toBe(0)
  })

  it('the second of two clicks on reminders opens its event', async () => {
    await wait('listEvents')
    await showCallHome()
    await read((event) => window.show(event as never), {
      id: 13,
      start: Date.UTC(2026, 11, 26, 19),
      allDay: false
    })
    await answer()
    await expect.poll(windows).toEqual(['Movie night'])
  })

  it('a held "e" asks for the rule once', async () => {
    await openCard('Weekly plan')
    await read(() => {
      window.api.getSeries = () => {
        document.title += 'asked '
        return new Promise(() => {})
      }
    })
    await hold('e')
    expect((await read(() => document.title)).split('asked')).toHaveLength(2)
  })

  it.each([
    [
      'a question of main',
      () => read(() => window.ask({ id: '1', name: 'Agent', trayAccess: 'full' } as never)),
      'Allow "Agent" to use Busy Peasy?'
    ],
    [
      'a form that an agent opens',
      () => read(() => document.querySelector<HTMLElement>('main [role=gridcell]')!.click()),
      'New event'
    ],
    [
      'Settings that an agent opens',
      () =>
        read(() => {
          const buttons = [...document.querySelectorAll('button')]
          buttons.find((el) => (el.ariaLabel ?? el.textContent).trim() === 'Settings')!.click()
        }),
      'Settings'
    ]
  ])('a drag does not cover %s', async (_, open, name) => {
    await wait('getSeries')
    await dragDown('Weekly plan', 60)
    await open()
    await expect.poll(windows).toEqual([name])
    await answer()
    expect(await windows()).toEqual([name])
  })

  it.each([
    ['goes to the next alarm', () => click('button', 'Dismiss Al'), /^In .+Bravo/],
    [
      'goes there from the card too',
      () =>
        read(() => {
          document.querySelector<HTMLElement>('.card')!.focus()
          document.querySelector<HTMLElement>('[aria-label="Dismiss Al"]')!.click()
        }),
      /^In .+Bravo/
    ],
    [
      'stays where the user is by now',
      () => click('button', 'Dismiss Al').then(() => press('Tab', 'Tab', 'Tab')),
      /^Snooze Bravo$/
    ]
  ])('after Dismiss the focus %s', async (_, dismiss, name) => {
    await open({ width: 520, height: 400, hash: '#reminder=alert' })
    const show = (...titles: string[]): Promise<void> =>
      read((titles) => {
        const alarm = { start: Date.now() + 600_000, end: Date.now() + 1_200_000, allDay: false }
        const alerts = titles.map((title) => ({
          ...alarm,
          title,
          eventId: title.length,
          stale: []
        }))
        window.api.listReminders = async () => ({ headsUp: [], alerts }) as never
        window.changed!({ reminders: true } as never)
      }, titles)
    await show('Al', 'Bravo', 'Charlie')
    await dismiss()
    await show('Bravo', 'Charlie')
    await expect.poll(() => count('.alert-row')).toBe(2)
    await nextFrame()
    expect(await focus()).toMatch(name)
  })

  it('an answer in the middle of another drag opens its question, and only that one', async () => {
    await wait('getSeries')
    await dragDown('Weekly plan', 60)
    let during: string[] | undefined
    await dragDown('Design review', 60, async () => {
      await answer()
      during = await windows()
    })
    expect(during).toEqual(['Edit recurring event'])
    await nextFrame()
    expect(await windows()).toEqual(['Edit recurring event'])
    expect(await saves()).toBe(0)
  })

  it('the question about the guests does not come over a new event either', async () => {
    await dragDown('Weekly plan', 60)
    await expect.poll(async () => (await windows()).join()).toBe('Edit recurring event')
    await wait('getEventDetails')
    await click('dialog button', 'OK')
    await expect.poll(windows).toEqual([])
    await lunch()
    await answer()
    expect(await windows()).toEqual(['New event'])
    expect(await saves()).toBe(0)
  })

  it.each(['drag', 'delete'])('a %s without a question', async (kind) => {
    await noGuests()
    await wait('getEventDetails')
    if (kind === 'drag') await dragDown('Design review', 60)
    else await openCard('Design review').then(() => press('Delete'))
    await press('Escape')
    await openCard('Movie night')
    await answer()
    // The drag is saved: no window opens for it. A late delete would close the card.
    await expect.poll(saves).toBe(kind === 'drag' ? 1 : 0)
    expect(await count('.toast')).toBe(kind === 'drag' ? 1 : 0)
    expect(await windows()).toEqual(['Movie night'])
  })

  it.each(['move', 'delete'])('safe opening of both questions for a late %s', async (kind) => {
    await wait('getSeries')
    if (kind === 'move') await dragDown('Weekly plan', 60)
    else await deleteFromMenu()
    await answer()
    await expect.poll(focus).toContain('recurring event')
    expect(await read(() => document.querySelector('dialog')?.textContent)).toContain('Weekly plan')
    await press('Enter', ' ', 'ArrowDown', 'Enter')
    expect(await count('dialog input:checked')).toBe(1)
    expect(await saves()).toBe(0)
    await wait('getEventDetails')
    await press('Tab', 'ArrowDown', 'ArrowUp', 'Enter')
    await expect.poll(windows).toEqual([])
    await answer()
    await expect.poll(focus).toContain('emails')
    await press('Enter', ' ', 'ArrowRight', 'Enter')
    expect(await count('dialog')).toBe(1)
    expect(await count('.toast')).toBe(0)
    expect(await saves()).toBe(0)
    if (kind === 'delete') {
      await press('Escape')
      expect(await count('.toast')).toBe(0)
      expect(await windows()).toEqual([])
    } else {
      await press('Tab', 'Tab', 'Tab', 'Enter')
      await expect.poll(saves).toBe(1)
      expect(await read(() => window.updates[0])).toMatchObject([
        5, { start: Date.UTC(2026, 11, 21, 10, 15) }, { notify: true, scope: 'event' }
      ])
    }
  })

  it('a missing rule needs explicit confirmation before guest mail', async () => {
    await read(() => {
      window.api.getSeries = async () => { throw new Error('Offline') }
    })
    await dragDown('Weekly plan', 60)
    await expect.poll(focus).toBe('Edit recurring event')
    expect(await read(() => document.querySelector('dialog')?.textContent)).toContain('repeat rule')
    expect(await count('dialog input')).toBe(1)
    await press('Enter', 'Escape')
    expect(await windows()).toEqual([])
    expect(await saves()).toBe(0)
    await dragDown('Weekly plan', 60)
    await click('dialog button', 'OK')
    await click('dialog button', 'Do not send')
    await expect.poll(saves).toBe(1)
    expect(await read(() => window.updates[0])).toMatchObject([5, {}, { scope: 'event', notify: false }])
  })

  it.each(['missing', 'failed'])('a %s guest read cannot authorize a move', async (how) => {
    await read((how) => {
      const details = window.api.getEventDetails
      window.api.getEventDetails = async (id) => {
        window.api.getEventDetails = details
        if (how === 'failed') throw new Error('Offline')
        return null
      }
    }, how)
    await dragDown('Design review', 60)
    await expect.poll(focus).toContain('guests')
    expect(await saves()).toBe(0)
    await press('Enter')
    await click('dialog button', 'Retry')
    await expect.poll(focus).toContain('update emails')
    await click('dialog button', 'Cancel')
    expect(await windows()).toEqual([])
    expect(await saves()).toBe(0)
  })

  it('a guest read failure after choosing a series keeps that scope on retry', async () => {
    await deleteFromMenu()
    await expect.poll(focus).toBe('Delete recurring event')
    await read(() => {
      const details = window.api.getEventDetails
      window.api.getEventDetails = async () => {
        window.api.getEventDetails = details
        return null
      }
      window.api.deleteEvent = async (...args) => { document.title = JSON.stringify(args) }
      document.title = 'nothing sent'
    })
    await click('dialog label', 'All events')
    await click('dialog button', 'OK')
    await expect.poll(focus).toContain('guests')
    await press('Enter')
    expect(await read(() => document.title)).toBe('nothing sent')
    expect(await count('.toast')).toBe(0)
    await click('dialog button', 'Retry')
    await expect.poll(focus).toContain('cancellation emails')
    await click('dialog button', 'Send')
    await read(() => window.dispatchEvent(new Event('pagehide')))
    expect(await read(() => JSON.parse(document.title))).toEqual([5, { notify: true, scope: 'series' }])
  })

  it.each(['openEvent', 'editEvent'])('an agent hears that %s did not open', async (command) => {
    await wait('listEvents')
    const says = read(
      (command, event) =>
        Promise.resolve(window.agent(command, { event })).then(
          () => 'done',
          (e) => String(e)
        ),
      command,
      callHome
    )
    await search()
    await answer()
    expect(await says).toContain('something else was opened or done')
    expect(await windows()).toEqual([])
  })

  it('an agent hears that the edit window did not open', async () => {
    await wait('getEventDetails')
    const says = read(
      (event) =>
        Promise.resolve(window.agent('editEvent', { event })).then(
          () => 'done',
          (e) => String(e)
        ),
      callHome
    )
    await expect.poll(windows).toEqual(['Call home'])
    await lunch()
    await answer()
    expect(await says).toContain('something else was opened or done')
    expect(await windows()).toEqual(['New event'])
  })

  it('gives the focus back to the event after an edit', async () => {
    await openCard('Weekly plan')
    await press('e')
    await expect.poll(focus).toBe('Title')
    await press('Escape')
    await expect.poll(focus).toContain('Weekly plan')
  })

  it.each([
    ['a new event', lunch, 'lunch'],
    ['a search', search, 'me']
  ])('an account that goes away leaves the focus in %s', async (_, act, text) => {
    await wait('removeAccount')
    await read(() => {
      const now = window.api.removeAccount
      window.api.removeAccount = (id) => now(id).then(() => true)
    })
    await click('button', 'Remove account')
    await act()
    await answer()
    expect(await read(() => (document.activeElement as HTMLInputElement).value)).toBe(text)
  })

  it('an account that goes away gives the focus to "Add account"', async () => {
    await read(() => {
      window.api.removeAccount = async () => true
    })
    await click('button', 'Remove account')
    await expect.poll(focus).toBe('Add account')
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
  it.each(['small form', 'event dialog', 'Settings'])('locked save in %s', async (kind) => {
    await open()
    const name = kind === 'Settings' ? 'Label for second time zone' : 'Title'
    if (kind === 'small form') await clickAt(FREE_TIME)
    else if (kind === 'event dialog') await press('c')
    else {
      await click('button', 'Settings')
      await click('dialog label', 'Show a second time zone')
    }
    const field = `input[aria-label="${name}"]`
    await click(field)
    await press(...'work')
    const before = await agent('snapshot', {})
    const ref = before.controls.find((c) => c.name === name)!.ref
    const submit = kind === 'small form' ? 'Enter' : 'Ctrl+s'
    await press(submit)
    await expect.poll(saves).toBe(1)
    await nextFrame()
    expect(await focus()).toBe('Saving…')
    await press('x', 'Enter')
    await expect(agent('fill', { ref, value: 'gone' })).rejects.toThrow('saving')
    await expect(agent('click', { ref })).rejects.toThrow('saving')
    const locked = await agent('snapshot', {})
    expect(locked.controls.some((c) => c.name === name)).toBe(false)
    await expect(agent('fill', { name, value: 'gone' })).rejects.toThrow('saving')
    await expect(agent('click', { name: kind === 'Settings' ? 'Event settings' : 'Calendar' })).rejects.toThrow('saving')
    await read(() => window.saves[0].fail())
    await expect.poll(focus).toBe(name)
    expect(await count('[role=alert]')).toBe(1)
    const value = (): Promise<string> => read((q) => document.querySelector<HTMLInputElement>(q)!.value, field)
    expect(await value()).toBe('work')
    await press(submit)
    await expect.poll(saves).toBe(2)
    await click(field)
    await press('y')
    if (kind === 'Settings') await click('dialog [role=tab]', 'Event settings')
    else if (kind === 'event dialog') await click('dialog label', 'All day')
    else await click(`${SMALL_FORM} button[role=combobox]`)
    expect(await count('[role=listbox], [role=tab][aria-selected=true]:not(#settings-tab-0)')).toBe(0)
    if (kind === 'event dialog') expect(await count('input[type=time]')).toBe(2)
    expect(await value()).toBe('work')
    await read(() => window.saves[1].done())
    await expect.poll(() => count('button[type=submit]')).toBe(0)
    expect(await saves()).toBe(2)
  })

  it('moving focus while saving keeps it on Cancel after a failure', async () => {
    await open()
    await press('c')
    await click('dialog .title')
    await press('a', 'Ctrl+s')
    await expect.poll(focus).toBe('Saving…')
    await press('Shift+Tab')
    await expect.poll(focus).toBe('Cancel')
    await read(() => window.saves[0].fail())
    await expect.poll(() => count('[role=alert]')).toBe(1)
    expect(await focus()).toBe('Cancel')
  })

  it.each([
    ['the event dialog', () => press('c')],
    ['the small form', () => clickAt(FREE_TIME)],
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
    expect(await count('.toast')).toBe(0)
  })

  it('More options waits while the small form saves, and works after a failed save', async () => {
    await open()
    await clickAt(FREE_TIME)
    await expect.poll(() => count(SMALL_FORM)).toBe(1)
    await press(...'lunch', 'Enter')
    await expect.poll(saves).toBe(1)
    await click('button', 'More options')
    await nextFrame()
    expect(await count('dialog')).toBe(0)
    expect(await focus()).toBe('More options')
    expect(await read(() => getComputedStyle(document.activeElement!).opacity)).toBe('0.6')
    await press('Enter', ' ')
    await expect(agent('click', { name: 'More options' })).rejects.toThrow('disabled')
    await nextFrame()
    expect(await count('dialog')).toBe(0)
    expect(await focus()).toBe('More options')
    await read(() => window.saves[0].fail())
    await expect.poll(() => count('[role=alert]')).toBe(1)
    await press('Enter')
    await expect
      .poll(() =>
        read(() => document.querySelector<HTMLInputElement>('dialog [aria-label=Title]')?.value)
      )
      .toBe('lunch')
    expect(await saves()).toBe(1)
  })

  const failed = (): Promise<{ toast?: string; alerts: number }> =>
    read(() => ({
      toast: document.querySelector('.toast span')?.textContent,
      alerts: document.querySelectorAll('[role=alert]').length
    }))

  it.each([
    ['Esc', () => press('Escape')],
    ['a press outside', () => clickAt(OUTSIDE)]
  ])('a save that fails after %s closed the small form shows a message', async (_, close) => {
    await open()
    await clickAt(FREE_TIME)
    await expect.poll(() => count(SMALL_FORM)).toBe(1)
    await press(...'lunch', 'Enter')
    await expect.poll(saves).toBe(1)
    await close()
    await expect.poll(() => count(SMALL_FORM)).toBe(0)
    await read(() => window.saves[0].fail())
    await expect.poll(failed).toEqual({ toast: 'Could not save "lunch". No connection', alerts: 0 })
  })

  it('a save that fails after its event dialog was closed shows a message, and a new dialog stays as it is', async () => {
    const title = (): Promise<string | undefined> =>
      read(() => document.querySelector<HTMLInputElement>('dialog[open] [aria-label=Title]')?.value)
    await open()
    await press('c')
    await expect.poll(title).toBe('')
    await press(...'lunch', 'Ctrl+s')
    await expect.poll(saves).toBe(1)
    await press('Escape')
    await click('button', 'Discard')
    await expect.poll(() => count('dialog')).toBe(0)
    await press('c')
    await expect.poll(title).toBe('')
    await press(...'dinner')
    await read(() => window.saves[0].fail())
    await expect.poll(failed).toEqual({ toast: 'Could not save "lunch". No connection', alerts: 0 })
    expect(await title()).toBe('dinner')
    // Behind the new dialog nobody saw it, so the note of the new event does not replace it.
    await press('Ctrl+s')
    await expect.poll(saves).toBe(2)
    await read(() => window.saves[1].done())
    await expect.poll(() => count('dialog')).toBe(0)
    await nextFrame()
    expect((await failed()).toast).toBe('Could not save "lunch". No connection')
  })

  // Saves an event two times. The first save fails after its dialog was closed, with the second dialog open.
  const saveTwice = async (): Promise<void> => {
    for (const n of [1, 2]) {
      await click('button', 'Dentist')
      await expect.poll(() => count('[role=dialog]')).toBe(1)
      await press('e')
      await expect.poll(() => count('dialog')).toBe(1)
      await agent('fill', { name: 'Reminder 1 time', value: '25' })
      await press('Ctrl+s')
      await expect.poll(saves).toBe(n)
      if (n === 2) break
      await press('Escape')
      await click('button', 'Discard')
      await expect.poll(() => count('dialog')).toBe(0)
    }
    await read(() => window.saves[0].fail())
    await expect.poll(failed).toMatchObject({ toast: 'Could not save "Dentist". No connection' })
  }

  it('a save that works replaces the error of an older save of the same event', async () => {
    await open()
    await saveTwice()
    await read(() => window.saves[1].done())
    await expect.poll(() => count('dialog')).toBe(0)
    await nextFrame()
    expect((await failed()).toast).toMatch('Event saved')
  })

  describe('an error and other messages', () => {
    const LUNCH = 'Could not save "lunch". No connection'
    // Deletes the event. The test ends the 8 seconds of Undo itself.
    const deleteEvent = async (name: string): Promise<void> => {
      await read(() => {
        const wait = window.setTimeout
        window.setTimeout = ((run: () => void, ms: number) =>
          ms === 8000 ? void (window.endUndo = run) : wait(run, ms)) as never
      })
      await click('button', name)
      await expect.poll(() => count('[role=dialog]')).toBe(1)
      await press('Delete')
      if (name === 'Design review') await click('dialog button', 'Send')
      await expect.poll(failed).toMatchObject({ toast: 'Event deleted' })
    }
    const saveNew = async (title: string, n: number): Promise<void> => {
      await clickAt(FREE_TIME)
      await expect.poll(() => count(SMALL_FORM)).toBe(1)
      await press(...title, 'Enter')
      await expect.poll(saves).toBe(n)
    }
    const saveLunch = (): Promise<void> => saveNew('lunch', 1)
    const pickColor = async (): Promise<void> => {
      await click('button', 'Dentist', 'right')
      await expect.poll(() => count('[role=menu]')).toBe(1)
      await click('[role=menuitemradio]', 'Banana')
    }
    // It must not come back when another dialog closes.
    const closeError = async (): Promise<void> => {
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      await click('.toast [aria-label=Close]')
      await press('c')
      await expect.poll(() => count('dialog')).toBe(1)
      await press('Escape')
      await expect.poll(() => count('dialog')).toBe(0)
      await nextFrame()
      expect(await count('.toast')).toBe(0)
    }
    beforeEach(() => open())

    it.each(['', ', also after a key'])(
      'the error of a late save stays when the time of a delete ends%s',
      async (key) => {
        await deleteEvent('Dentist')
        await saveLunch()
        await press('Escape')
        await read(() => window.saves[0].fail())
        await expect.poll(failed).toMatchObject({ toast: LUNCH })
        if (key) await press('Tab')
        expect(await count('.toast button')).toBe(2)
        await read(() => window.endUndo!())
        await nextFrame()
        expect(await failed()).toMatchObject({ toast: LUNCH })
        expect(await count('.toast button')).toBe(1)
      }
    )

    it('a save that works takes its older error away, also while a delete waits', async () => {
      await deleteEvent('Design review')
      await saveTwice()
      await read(() => window.saves[1].done())
      await expect.poll(() => count('dialog')).toBe(0)
      await nextFrame()
      expect(await failed()).toMatchObject({ toast: 'Event deleted' })
      expect(await count('.toast button')).toBe(2)
    })

    it('a save that works takes away an older error that the user saw, also while a delete waits', async () => {
      await pickColor()
      await expect.poll(saves).toBe(1)
      await deleteEvent('Design review')
      await read(() => window.saves[0].fail())
      const toast = 'Could not save "Dentist". No connection'
      await expect.poll(failed).toMatchObject({ toast })
      await click('button', 'Dentist')
      await expect.poll(() => count('[role=dialog]')).toBe(1)
      expect(await failed()).toMatchObject({ toast })
      await press('e')
      await expect.poll(() => count('dialog')).toBe(1)
      await agent('fill', { name: 'Reminder 1 time', value: '25' })
      await press('Ctrl+s')
      await expect.poll(saves).toBe(2)
      await read(() => window.saves[1].done())
      await expect.poll(() => count('dialog')).toBe(0)
      await nextFrame()
      expect(await failed()).toMatchObject({ toast: 'Event deleted' })
      expect(await count('.toast button')).toBe(2)
    })

    it('an error behind a question shows after the answer', async () => {
      await saveLunch()
      await press('Escape')
      await click('button', 'Planning for the next quarter')
      await expect.poll(() => count('[role=dialog]')).toBe(1)
      await press('Delete')
      await expect.poll(() => count('dialog')).toBe(1)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      await click('dialog button', 'Send')
      await expect.poll(() => count('dialog')).toBe(0)
      await nextFrame()
      expect(await failed()).toMatchObject({ toast: LUNCH })
      // Undo of the delete.
      expect(await count('.toast button')).toBe(2)
    })

    it('an error behind Settings shows after it, and only once', async () => {
      await saveLunch()
      await press('Escape')
      await saveNew('dinner', 2)
      await press('Escape')
      await click('button', 'Settings')
      await expect.poll(() => count('dialog')).toBe(1)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      await read(() => window.saves[1].done())
      await nextFrame()
      await press('Escape')
      await expect.poll(() => count('dialog')).toBe(0)
      await closeError()
    })

    it('an error behind a question of main shows after it, and only once', async () => {
      await saveLunch()
      await press('Escape')
      await read(() => window.ask({ id: '1', name: 'Agent', twin: false, trayAccess: 'read' }))
      await expect.poll(() => count('dialog')).toBe(1)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      expect(await agent('getState', {})).toMatchObject({ toast: LUNCH })
      await read(() => {
        window.spoken = 0
        new MutationObserver(() => window.spoken!++).observe(
          document.querySelector('[aria-atomic]')!,
          { childList: true }
        )
        window.ask(null)
      })
      await expect.poll(() => count('dialog')).toBe(0)
      await press('Tab')
      // A screen reader does not read the page behind a dialog, so the text comes again after it.
      await expect.poll(() => read(() => window.spoken)).toBe(1)
      await new Promise((done) => setTimeout(done, 1200))
      expect(await read(() => window.spoken)).toBe(1)
      await closeError()
    })

    it('an error behind two questions shows after the last answer', async () => {
      await read(() => {
        window.api.getSeries = () =>
          Promise.resolve({
            repeat: {
              freq: 'weekly',
              interval: 1,
              days: [1],
              monthly: 'day',
              until: null,
              count: null
            },
            start: Date.parse('2026-11-30T09:00Z'),
            end: Date.parse('2026-11-30T10:00Z'),
            startDate: null,
            zone: 'Europe/Lisbon'
          } as never)
      })
      await saveLunch()
      await press('Escape')
      // The second question comes some frames after the first.
      await read(() => {
        const details = window.api.getEventDetails
        window.api.getEventDetails = async (id) => {
          for (let n = 0; n < 3; n++) await new Promise(requestAnimationFrame)
          return details(id)
        }
      })
      await click('button', 'Weekly plan')
      await expect.poll(() => count('[role=dialog]')).toBe(1)
      await press('Delete')
      await expect.poll(() => count('dialog')).toBe(1)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      await click('dialog button', 'OK')
      await click('dialog button', 'Send')
      await expect.poll(() => count('dialog')).toBe(0)
      await nextFrame()
      expect(await failed()).toMatchObject({ toast: LUNCH })
      expect(await count('.toast button')).toBe(2)
    })

    it('the note of a move does not replace an error that came behind its question', async () => {
      await saveLunch()
      await press('Escape')
      await dragDown('Design review', 48)
      await expect.poll(() => count('dialog')).toBe(1)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      await click('dialog button', 'Send')
      await expect.poll(saves).toBe(2)
      await nextFrame()
      await read(() => window.saves[1].done())
      await nextFrame()
      expect(await failed()).toMatchObject({ toast: LUNCH })
    })

    it('a move keeps its Undo next to an error of another event', async () => {
      await saveLunch()
      await press('Escape')
      await dragDown('Dentist', 48)
      await expect.poll(saves).toBe(2)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      await read(() => window.saves[1].done())
      await nextFrame()
      expect(await failed()).toMatchObject({ toast: LUNCH })
      expect(await count('.toast button')).toBe(2)
      await click('.toast button', 'Undo')
      await expect.poll(saves).toBe(3)
      await expect.poll(failed).toMatchObject({ toast: 'Undoing…' })
    })

    it.each([
      ['move', () => dragDown('Dentist', 48), 'Event rescheduled'],
      ['delete', () => deleteEvent('Dentist'), 'Event deleted']
    ])('a later save takes away an error over the Undo of a %s', async (name, change, toast) => {
      await saveLunch()
      await press('Escape')
      await change()
      if (name === 'move') await read(() => window.saves[1].done())
      await expect.poll(async () => (await failed()).toast).toMatch(toast)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      const n = (await saves()) + 1
      await saveNew('lunch', n)
      await read((n) => window.saves[n - 1].done(), n)
      await expect.poll(async () => (await failed()).toast).toMatch(toast)
      expect(await count('.toast button')).toBe(2)
    })

    it('the note of the small form does not replace an error that just came, but a later one does', async () => {
      await saveLunch()
      await press('Escape')
      await saveNew('dinner', 2)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      // The user looks at the form.
      await press('Tab')
      await read(() => window.saves[1].done())
      await expect.poll(() => count(SMALL_FORM)).toBe(0)
      await nextFrame()
      expect(await failed()).toMatchObject({ toast: LUNCH })
      await saveNew('dinner', 3)
      await read(() => window.saves[2].done())
      await expect.poll(failed).toMatchObject({ toast: 'Event saved' })
    })

    it.each([
      ['key', () => press('Tab')],
      ['drag', () => dragDown(FREE_TIME, 48)],
      ['click of an agent', () => agent('click', { name: 'Today' })]
    ])('a note replaces an error after a %s in the page', async (_, use) => {
      await saveLunch()
      await press('Escape')
      await dragDown('Dentist', 48)
      await expect.poll(saves).toBe(2)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      await use()
      await read(() => window.saves[1].done())
      await expect.poll(async () => (await failed()).toast).toMatch('Event rescheduled')
    })

    it('an older error does not replace a newer one when the window shows again', async () => {
      await saveLunch()
      await press('Escape')
      await saveNew('dinner', 2)
      await press('Escape')
      await press('c')
      await expect.poll(() => count('dialog')).toBe(1)
      await read(() => window.saves[0].fail())
      await expect.poll(failed).toMatchObject({ toast: LUNCH })
      // A hidden window draws nothing.
      await read(() => {
        const frames: FrameRequestCallback[] = []
        const draw = window.requestAnimationFrame
        window.requestAnimationFrame = (run) => frames.push(run)
        window.endUndo = () => {
          window.requestAnimationFrame = draw
          for (const run of frames) run(0)
        }
      })
      await press('Escape')
      await expect.poll(() => count('dialog')).toBe(0)
      await read(() => window.saves[1].fail())
      const toast = 'Could not save "dinner". No connection'
      await expect.poll(failed).toMatchObject({ toast })
      await read(() => window.endUndo!())
      await nextFrame()
      expect(await failed()).toMatchObject({ toast })
    })

    it.each([
      ['color', pickColor],
      ['move', () => dragDown('Dentist', 48)]
    ])(
      'a save that works takes away the error of an older %s of the same event',
      async (_, change) => {
        await change()
        await expect.poll(saves).toBe(1)
        await click('button', 'Dentist')
        await expect.poll(() => count('[role=dialog]')).toBe(1)
        await press('e')
        await expect.poll(() => count('dialog')).toBe(1)
        await agent('fill', { name: 'Reminder 1 time', value: '25' })
        await read(() => window.saves[0].fail())
        await expect.poll(async () => (await failed()).toast).toMatch(/^Could not .* "Dentist"/)
        await press('Ctrl+s')
        await expect.poll(saves).toBe(2)
        await read(() => window.saves[1].done())
        await expect.poll(() => count('dialog')).toBe(0)
        await nextFrame()
        expect((await failed()).toast).toMatch('Event saved')
      }
    )

    it('a delete that fails behind a dialog shows its error after it', async () => {
      const toast = 'Could not delete "Dentist". No connection'
      await read(() => {
        window.api.deleteEvent = () => Promise.reject(new Error('No connection'))
      })
      await deleteEvent('Dentist')
      await press('c')
      await expect.poll(() => count('dialog')).toBe(1)
      await read(() => window.endUndo!())
      await expect.poll(failed).toMatchObject({ toast })
      await press(...'lunch', 'Ctrl+s')
      await expect.poll(saves).toBe(1)
      await read(() => window.saves[0].done())
      await expect.poll(() => count('dialog')).toBe(0)
      await nextFrame()
      expect(await failed()).toMatchObject({ toast })
    })
  })

  it('Settings that fail after they were closed show their names, and the old values', async () => {
    const checked = (): Promise<string[]> =>
      read(() =>
        [...document.querySelectorAll('dialog :checked')].map((el) =>
          el.parentElement!.textContent.trim()
        )
      )
    await open()
    await click('button', 'Settings')
    await click('[role=tab]', 'Appearance')
    const old = await checked()
    await click('label', 'Dark')
    await click('label', 'Show weekends')
    await press('Ctrl+s')
    await expect.poll(saves).toBe(1)
    // Still open: the dialog shows the error itself.
    await read(() => window.saves[0].fail())
    await expect.poll(failed).toEqual({ alerts: 1 })
    await press('Ctrl+s')
    await expect.poll(saves).toBe(2)
    await press('Escape')
    await click('button', 'Discard')
    await expect.poll(() => count('dialog')).toBe(0)
    await click('button', 'Settings')
    await click('[role=tab]', 'Appearance')
    await read(() => window.saves[1].fail())
    const toast = 'Could not save Settings: Theme, Show weekends. No connection'
    await expect.poll(failed).toEqual({ toast, alerts: 0 })
    expect(await checked()).toEqual(old)
    // A later save that works takes the error away.
    await click('label', 'Show declined events')
    await press('Ctrl+s')
    await expect.poll(saves).toBe(3)
    await read(() => window.saves[2].done())
    await expect.poll(() => count('dialog')).toBe(0)
    await nextFrame()
    expect(await count('.toast')).toBe(0)
  })

  it('Settings that fail after they were closed show nothing when nothing was changed', async () => {
    await open()
    await click('button', 'Settings')
    await press('Ctrl+s')
    await expect.poll(saves).toBe(1)
    await press('Escape')
    await expect.poll(() => count('dialog')).toBe(0)
    await read(() => window.saves[0].fail())
    await nextFrame()
    expect(await count('.toast')).toBe(0)
  })

  it('a restart that fails after Settings were closed shows a message', async () => {
    await open()
    await read(() => {
      window.api.checkForUpdates = async () => ({
        status: 'ready',
        currentVersion: '1.0.0',
        updateVersion: '1.0.1'
      })
      // It waits like a save.
      window.api.installUpdate = window.api.saveSettings as never
    })
    await click('button', 'Settings')
    await click('dialog button', 'Restart to update')
    await expect.poll(saves).toBe(1)
    await press('Escape')
    await expect.poll(() => count('dialog')).toBe(0)
    await read(() => window.saves[0].fail())
    await expect
      .poll(failed)
      .toEqual({ toast: 'Could not restart to update. No connection', alerts: 0 })
  })

  it('a save that fails after its event dialog was closed shows a message, with the small form open', async () => {
    await open()
    await click('button', 'Weekly plan')
    await expect.poll(() => count('[role=dialog]')).toBe(1)
    await press('e')
    await expect.poll(() => count('dialog')).toBe(1)
    await agent('fill', { name: 'Reminder 1 time', value: '25' })
    await press('Ctrl+s')
    await expect.poll(saves).toBe(1)
    await press('Escape')
    await click('button', 'Discard')
    await expect.poll(() => count('dialog')).toBe(0)
    await clickAt(FREE_TIME)
    await expect.poll(() => count(SMALL_FORM)).toBe(1)
    await read(() => window.saves[0].fail())
    await expect
      .poll(failed)
      .toEqual({ toast: 'Could not save "Weekly plan". No connection', alerts: 0 })
    expect(await count(SMALL_FORM)).toBe(1)
  })

  it('Save of a closed small form does not close a new one', async () => {
    await open()
    const save = async (): Promise<void> => {
      await clickAt(FREE_TIME)
      await expect.poll(() => count(SMALL_FORM)).toBe(1)
      await press('Enter')
    }
    await save()
    await expect.poll(saves).toBe(1)
    await press('Escape')
    await expect.poll(() => count(SMALL_FORM)).toBe(0)
    await save()
    await expect.poll(saves).toBe(2)
    await read(() => window.saves[0].done())
    await expect.poll(() => count('.toast')).toBe(1)
    await nextFrame()
    expect(await count(SMALL_FORM)).toBe(1)
    await read(() => window.saves[1].done())
    await expect.poll(() => count(SMALL_FORM)).toBe(0)
  })

  // Shows and hides "Family" like main: it stores the change and sends the list again. fails: which calls fail.
  const CALENDAR = 'label.calendar'
  const storeCalendars = (fails: number[]): Promise<void> =>
    read((fails) => {
      let calls = 0
      let stored: Awaited<ReturnType<typeof window.api.listCalendars>>
      const list = window.api.listCalendars
      window.api.listCalendars = async () => structuredClone((stored ??= await list()))
      window.api.setCalendarVisible = async (id, visible) => {
        const n = ++calls
        await window.api.listCalendars()
        await new Promise((done) => setTimeout(done, 100))
        if (fails.includes(n)) throw new Error('database is locked')
        stored.find((calendar) => calendar.id === id)!.visible = visible
        window.changed!({
          accounts: false,
          calendars: true,
          events: true,
          reminders: false,
          settings: false
        })
      }
    }, fails)
  const shown = (): Promise<boolean> =>
    read(
      (calendar) =>
        [...document.querySelectorAll(calendar)]
          .find((el) => el.textContent.includes('Family'))!
          .querySelector('input')!.checked,
      CALENDAR
    )

  it('a calendar that cannot be hidden stays checked, with a message', async () => {
    await open()
    await storeCalendars([1])
    await click(CALENDAR, 'Family')
    expect(await shown()).toBe(false)
    const toast = 'Could not hide "Family". database is locked'
    await expect.poll(failed).toMatchObject({ toast })
    expect(await shown()).toBe(true)
    // The next click works, and the way back fails.
    await storeCalendars([2])
    await click(CALENDAR, 'Family')
    await expect.poll(shown).toBe(false)
    await click('.toast [aria-label=Close]')
    await click(CALENDAR, 'Family')
    await expect.poll(failed).toMatchObject({ toast: toast.replace('hide', 'show') })
    expect(await shown()).toBe(false)
  })

  // Fast clicks: hide, show, hide.
  it.each([
    [[1], false],
    [[2], false],
    [[3], true],
    [[2, 3], false],
    [[1, 3], true],
    [[1, 2, 3], true]
  ])('the check mark is right after three fast clicks when %j fail', async (fails, checked) => {
    await open()
    await storeCalendars(fails)
    for (let i = 0; i < 3; i++) await click(CALENDAR, 'Family')
    await expect.poll(async () => (await failed()).toast).toMatch('"Family". database is locked')
    await read(() => new Promise((done) => setTimeout(done, 300)))
    expect(await shown()).toBe(checked)
  })

  it('a restart from the update card that fails says why, and the button works again', async () => {
    await open()
    await read(() => {
      window.api.installUpdate = () =>
        new Promise((_, reject) =>
          window.saves.push({ done: () => {}, fail: () => reject(new Error('Invalid arguments')) })
        )
      window.updateReady!('9.9.9')
    })
    for (const n of [1, 2]) {
      await click('button', 'Restart to update')
      await expect.poll(saves).toBe(n)
      await read(() => window.saves.at(-1)!.fail())
      await expect
        .poll(failed)
        .toMatchObject({ toast: 'Could not restart to update. Invalid arguments' })
      await click('.toast [aria-label=Close]')
    }
  })

  // Settings save that weekends hide, and are opened again before the save ends.
  const oldSettings = async (): Promise<void> => {
    await open()
    await read(() => {
      const save = window.api.saveSettings
      window.api.saveSettings = (settings) => {
        document.title = `weekends ${settings.showWeekends}, declined ${settings.showDeclined}`
        return save(settings)
      }
    })
    await press('s')
    await click('[role=tab]', 'Appearance')
    await click('dialog label', 'Show weekends')
    await press('Ctrl+s', 'Escape')
    await click('button', 'Discard changes')
    await press('s')
    await click('[role=tab]', 'Appearance')
    await read(() => window.saves[0].done())
    await nextFrame()
  }

  it('an old Save of Settings does not close Settings that were opened again', async () => {
    await oldSettings()
    expect(await count('dialog[open]')).toBe(1)
    // Nothing changed here, so no question.
    await press('Escape')
    await expect.poll(() => count('dialog')).toBe(0)
  })

  it('Settings that were opened during an older Save do not undo it', async () => {
    await oldSettings()
    await click('dialog label', 'Show declined events')
    await press('Ctrl+s')
    await expect.poll(saves).toBe(2)
    expect(await read(() => document.title)).toBe('weekends false, declined false')
    await read(() => window.saves[1].done())
    await expect.poll(() => count('dialog')).toBe(0)
  })

  it.each([
    ['the event dialog', () => press('c'), 'End date', 'Enter an end date.'],
    [
      'Settings',
      async () => {
        await press('s')
        await click('[role=tab]', 'Event settings')
      },
      'Reminder 1 time',
      'Enter a whole number from 0 to 40320.'
    ]
  ])(
    'Save of %s takes its older error away, also when it finds a wrong field',
    async (_, show, field, text) => {
      const alerts = (): Promise<string[]> =>
        read(() => [...document.querySelectorAll('[role=alert]')].map((el) => el.textContent))
      await open()
      await show()
      await press('Ctrl+s')
      await expect.poll(saves).toBe(1)
      await read(() => window.saves[0].fail())
      await expect.poll(alerts).toEqual(['No connection'])
      await read(
        (field) => document.querySelector<HTMLElement>(`dialog [aria-label="${field}"]`)!.focus(),
        field
      )
      await press('Backspace', 'Ctrl+s')
      await expect.poll(alerts).toEqual([text])
      expect(await saves()).toBe(1)
    }
  )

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
