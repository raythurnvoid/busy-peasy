import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  agent,
  click,
  clickAt,
  count,
  dragDown,
  focus,
  FREE_TIME,
  hold,
  moveTo,
  nextFrame,
  open,
  OUTSIDE,
  press,
  read,
  saves,
  SMALL_FORM,
  start,
  stop,
  type Screen
} from './window'

beforeAll(start)
afterAll(stop)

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
    const [number, unit] = await read(() =>
      ['Weeks to repeat', 'Frequency'].map((label) => {
        const { y, height } = document
          .querySelector(`[aria-label="${label}"]`)!
          .getBoundingClientRect()
        return y + height / 2
      })
    )
    expect(unit).toBe(number)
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

describe('an answer that comes late', () => {
  type Call = 'getSeries' | 'getEventDetails' | 'listEvents' | 'removeAccount'
  // From now on main answers this call only at answer().
  const wait = (call: Call, newestFirst = false): Promise<void> =>
    read(
      (call, newestFirst) => {
        const api = window.api as unknown as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >
        const now = api[call]
        const waiting: (() => void)[] = []
        api[call] = (...args) => new Promise((done) => waiting.push(() => done(now(...args))))
        window.answer = (count = waiting.length) =>
          waiting.splice(newestFirst ? -count : 0, count).forEach((end) => end())
      },
      call,
      newestFirst
    )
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
  const callHome = { id: 12, target: { key: 'story', consent: '', time: '', version: null }, start: Date.UTC(2026, 11, 24, 9), allDay: false }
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
      5,
      { start: Date.UTC(2026, 11, 21, dy === 60 ? 10 : 11, dy === 60 ? 15 : 30) },
      { scope: 'event' }
    ])
  })

  it.each([false, true])(
    'both orders of guest replies save only the last drop (newest first %s)',
    async (newest) => {
      await noGuests()
      await wait('getEventDetails', newest)
      await dragDown('Design review', 60)
      await dragDown('Design review', 120)
      await answer(1)
      expect(await saves()).toBe(newest ? 1 : 0)
      await answer()
      expect(await saves()).toBe(1)
      expect(await read(() => window.updates[0])).toMatchObject([
        1,
        { start: Date.UTC(2026, 11, 24, 13, 30) },
        { scope: 'event' }
      ])
      expect(await windows()).toEqual([])
    }
  )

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
      target: { key: 'story', consent: '', time: '', version: null },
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
        5,
        { start: Date.UTC(2026, 11, 21, 10, 15) },
        { notify: true, scope: 'event' }
      ])
    }
  })

  it('a missing rule on a loaded series needs confirmation when crossing midnight', async () => {
    await noGuests()
    await read(() => {
      // 09:00 to 10:15 UTC crosses midnight in Honolulu.
      window.api.getSeries = async () => ({
        repeat: null,
        first: Date.UTC(2026, 11, 7, 9),
        zone: 'Pacific/Honolulu'
      })
    })
    await dragDown('Weekly plan', 60)
    await expect.poll(focus).toBe('Edit recurring event')
    expect(await count('dialog input')).toBe(1)
    await press('Enter', 'Escape')
    expect(await saves()).toBe(0)
  })

  it('a missing rule needs explicit confirmation before guest mail', async () => {
    await read(() => {
      window.api.getSeries = async () => {
        throw new Error('Offline')
      }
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
    expect(await read(() => window.updates[0])).toMatchObject([
      5,
      {},
      { scope: 'event', notify: false }
    ])
  })

  it.each(['missing', 'failed'])('a %s guest read cannot authorize a move', async (how) => {
    await read((how) => {
      const details = window.api.getEventDetails
      window.api.getEventDetails = async () => {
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

  it('a guest-free occurrence still asks about the guests of the whole series', async () => {
    await read(() => {
      const details = window.api.getEventDetails
      window.api.getEventDetails = async (id) => ({ ...(await details(id))!, guests: [] })
      const rule = window.api.getSeries
      window.api.getSeries = async (id) => ({ ...(await rule(id))!, guestKey: 'series guests' })
      window.api.deleteEvent = async (...args) => {
        document.title = JSON.stringify(args)
      }
      document.title = 'nothing sent'
    })
    await deleteFromMenu()
    await expect.poll(focus).toBe('Delete recurring event')
    await click('dialog label', 'All events')
    await click('dialog button', 'OK')
    await expect.poll(focus).toContain('cancellation emails')
    await press('Enter')
    expect(await read(() => document.title)).toBe('nothing sent')
    await click('dialog button', 'Send')
    await read(() => window.dispatchEvent(new Event('pagehide')))
    expect(await read(() => JSON.parse(document.title))).toMatchObject([
      { id: 5, seriesGuests: 'series guests' },
      { notify: true, scope: 'series' }
    ])
  })

  it('guests added during the scope question need an answer', async () => {
    await read(() => {
      const list = window.api.listEvents
      window.api.listEvents = async (range) =>
        (await list(range)).map((e) => (e.id === 5 ? { ...e, attendeeCount: 0 } : e))
      window.changed!({ events: true } as never)
    })
    await nextFrame()
    await dragDown('Weekly plan', 60)
    await expect.poll(focus).toBe('Edit recurring event')
    await read(() => {
      const list = window.api.listEvents
      window.api.listEvents = async (range) =>
        (await list(range)).map((e) => (e.id === 5 ? { ...e, attendeeCount: 4 } : e))
      window.changed!({ events: true } as never)
    })
    await nextFrame()
    await click('dialog button', 'OK')
    await nextFrame()
    expect(await saves()).toBe(0)
    expect(await focus()).toContain('update emails')
  })

  it.each(['Retry', 'Send'])('%s cannot change a replacement event', async (button) => {
    if (button === 'Retry') {
      await read(() => {
        window.api.getEventDetails = async () => null
      })
    }
    await dragDown('Design review', 60)
    await expect.poll(focus).toContain(button === 'Retry' ? 'check the guests' : 'update emails')
    await read(() => {
      const list = window.api.listEvents
      window.api.listEvents = async (range) =>
        (await list(range)).map((e) =>
          e.id === 1
            ? {
                ...e,
                target: { ...e.target, key: 'other' },
                calendarId: 2,
                title: 'Other',
                attendeeCount: 0
              }
            : e
        )
      window.api.getEventDetails = async () => ({ guests: [] }) as never
      window.changed!({ events: true } as never)
    })
    await nextFrame()
    await click('dialog button', button)
    await nextFrame()
    expect(await saves()).toBe(0)
    expect(await windows()).toEqual([])
    expect(await read(() => document.querySelector('.toast')?.textContent)).toContain('changed')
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
      window.api.deleteEvent = async (...args) => {
        document.title = JSON.stringify(args)
      }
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
    expect(await read(() => JSON.parse(document.title))).toEqual([
      { id: 5, key: 'story', consent: '', time: '', version: null },
      { notify: true, scope: 'series' }
    ])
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

  it('hiding the calendar during an edit keeps the guest question', async () => {
    await openCard('Design review')
    await press('e')
    await expect.poll(focus).toBe('Title')
    await press('Ctrl+a', ...'meeting')
    await read(() => {
      const list = window.api.listCalendars
      window.api.listCalendars = async () => (await list()).map((c) => ({ ...c, visible: false }))
      window.changed!({ calendars: true } as never)
    })
    await nextFrame()
    await press('Ctrl+s')
    await nextFrame()
    expect(await saves()).toBe(0)
    expect(await focus()).toBe('Send')
    expect((await windows()).join(' ')).toContain('update emails')
    await press('Escape')
    expect(
      await read(() => document.querySelector<HTMLInputElement>('dialog [aria-label=Title]')!.value)
    ).toBe('meeting')
  })
})
