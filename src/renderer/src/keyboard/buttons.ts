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
  nextFrame,
  open,
  OUTSIDE,
  press,
  read,
  saves,
  SMALL_FORM,
  start,
  stop
} from './window'

beforeAll(start)
afterAll(stop)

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
    await expect(
      agent('click', { name: kind === 'Settings' ? 'Event settings' : 'Calendar' })
    ).rejects.toThrow('saving')
    await read(() => window.saves[0].fail())
    await expect.poll(focus).toBe(name)
    expect(await count('[role=alert]')).toBe(1)
    const value = (): Promise<string> =>
      read((q) => document.querySelector<HTMLInputElement>(q)!.value, field)
    expect(await value()).toBe('work')
    await press(submit)
    await expect.poll(saves).toBe(2)
    await click(field)
    await press('y')
    if (kind === 'Settings') await click('dialog [role=tab]', 'Event settings')
    else if (kind === 'event dialog') await click('dialog label', 'All day')
    else await click(`${SMALL_FORM} button[role=combobox]`)
    if (kind === 'Settings') expect(await count('#settings-tab-0[aria-selected=true]')).toBe(1)
    else if (kind === 'event dialog') expect(await count('input[type=time]')).toBe(2)
    else expect(await count(`${SMALL_FORM} [aria-expanded=true]`)).toBe(0)
    expect(await value()).toBe('work')
    await read(() => window.saves[1].done())
    await expect.poll(() => count('button[type=submit]')).toBe(0)
    expect(await saves()).toBe(2)
  })

  it('an agent cannot replace a saving small form from the calendar', async () => {
    await open()
    const before = await agent('snapshot', {})
    const cell = before.controls.find((c) => c.role === 'gridcell' && c.name.includes('all-day'))!
    await clickAt(FREE_TIME)
    await press(...'Lunch', 'Enter')
    await expect.poll(saves).toBe(1)
    await expect(agent('click', { ref: cell.ref })).rejects.toThrow('saving')
    const locked = await agent('snapshot', {})
    expect(locked.controls.some((c) => c.role === 'gridcell')).toBe(false)
    await expect(agent('click', { name: cell.name })).rejects.toThrow('saving')
    await read(() => window.saves[0].fail())
    await expect.poll(focus).toBe('Title')
    expect(await read(() => (document.activeElement as HTMLInputElement).value)).toBe('Lunch')
  })

  it.each(['Second time zone', 'Guests'])('Ctrl+S waits for the open %s list', async (name) => {
    await open()
    if (name === 'Guests') {
      await read(() => {
        window.api.listPeople = async () => [{ email: 'test@example.com', name: 'Test' }]
      })
      await press('c')
    } else {
      await click('button', 'Settings')
      await click('dialog label', 'Show a second time zone')
    }
    const text = name === 'Guests' ? 'tes' : 'tok'
    await click(`input[aria-label="${name}"]`)
    await press(...text)
    await expect.poll(() => count('input[aria-expanded=true]')).toBe(1)
    await press('Ctrl+s')
    await nextFrame()
    expect(await saves()).toBe(0)
    expect(await read(() => (document.activeElement as HTMLInputElement).value)).toBe(text)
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

  it.each(['Check for updates', 'Restart to update'])(
    '%s keeps keyboard focus and runs once',
    async (name) => {
      await open()
      if (name === 'Restart to update') await read(() => window.updateReady!('1.0.1'))
      await click('button', 'Settings')
      const button = '.update-row button'
      await expect.poll(() => count(button)).toBe(1)
      await read(() => {
        // Make each manual attempt wait like a save.
        window.api.checkForUpdates = window.api.saveSettings as never
        window.api.installUpdate = window.api.saveSettings as never
        document.querySelector<HTMLElement>('.update-row button')!.focus()
      })
      await press('Shift+Tab', 'Tab')
      expect(await focus()).toBe(name)
      await press('Enter')
      await expect.poll(saves).toBe(1)
      await nextFrame()
      expect(await count(button + ':focus-visible')).toBe(1)
      expect(await count(button + '[aria-disabled=true]')).toBe(1)
      await press('Enter', ' ')
      await read(() => window.saves[0].fail())
      await nextFrame()
      expect(await count(button + ':focus-visible')).toBe(1)
      expect(await saves()).toBe(1)
      await press('Enter')
      await expect.poll(saves).toBe(2)
      await click(button)
      await press('Tab')
      const next = await focus()
      await read(() => window.saves[1].fail())
      await nextFrame()
      expect(await focus()).toBe(next)
      expect(await saves()).toBe(2)
    }
  )

  it.each(['reply', 'signal'])('a ready %s moves focus from Check to the message', async (how) => {
    await open()
    await click('button', 'Settings')
    await read(() => {
      window.api.checkForUpdates = () =>
        new Promise((resolve, reject) => {
          window.saves.push({
            done: () =>
              resolve({ status: 'ready', currentVersion: '1.0.0', updateVersion: '1.0.1' }),
            fail: reject
          })
        })
      window.api.installUpdate = window.api.saveSettings as never
      document.querySelector<HTMLElement>('.update-row button')!.focus()
    })
    await press('Shift+Tab', 'Tab', 'Enter')
    await expect.poll(saves).toBe(1)
    if (how === 'signal') await read(() => window.updateReady!('1.0.1'))
    else await read(() => window.saves[0].done())
    await nextFrame()
    expect(await count('.update-row p:focus-visible')).toBe(1)
    expect(await focus()).toBe('Busy Peasy 1.0.1 is ready.')
    await press('Enter', ' ')
    expect(await saves()).toBe(1)
    await press('Tab')
    expect(await focus()).toBe('Restart to update')
    if (how === 'signal') {
      await read(() => window.saves[0].done())
      await nextFrame()
      expect(await focus()).toBe('Restart to update')
    }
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

  it('a late successful save leaves the reopened event editor and its focus alone', async () => {
    await open()
    await press('c')
    await expect.poll(focus).toBe('Title')
    await press(...'lunch', 'Ctrl+s')
    await expect.poll(saves).toBe(1)
    await press('Escape')
    await click('button', 'Discard')
    await expect.poll(() => count('dialog')).toBe(0)
    await press('c')
    await expect.poll(focus).toBe('Title')
    await press(...'dinner')
    await read(() => window.saves[0].done())
    await nextFrame()
    expect(await focus()).toBe('Title')
    expect(
      await read(
        () => document.querySelector<HTMLInputElement>('dialog[open] [aria-label=Title]')!.value
      )
    ).toBe('dinner')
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
