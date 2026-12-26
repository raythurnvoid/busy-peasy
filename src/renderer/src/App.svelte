<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { SvelteMap } from 'svelte/reactivity'
  import type {
    Account,
    Answer,
    Calendar,
    CalendarEvent,
    EventDetails,
    EventInput,
    EventPatch,
    EventRef,
    EventReminder,
    GuestEdit,
    Scope,
    Series,
    Settings,
    Times
  } from '../../shared/api'
  import { refuseWhileAsking, type Question } from '../../shared/approval'
  import {
    ANSWER_LABELS,
    calendarName,
    canChangeTime,
    EVENT_CHANGED,
    eventRef,
    hasGuests,
    isInvite,
    isOwnSeries
  } from '../../shared/events'
  import { mergeReminders } from '../../shared/reminders'
  import AgentApproval from './components/AgentApproval.svelte'
  import ColorMenu from './components/ColorMenu.svelte'
  import ConfirmDialog from './components/ConfirmDialog.svelte'
  import EventDialog from './components/EventDialog.svelte'
  import EventPopover from './components/EventPopover.svelte'
  import GoToDate from './components/GoToDate.svelte'
  import MonthView from './components/MonthView.svelte'
  import QuickCreate from './components/QuickCreate.svelte'
  import ScheduleList from './components/ScheduleList.svelte'
  import ScopeDialog from './components/ScopeDialog.svelte'
  import SendUpdates from './components/SendUpdates.svelte'
  import SettingsDialog from './components/SettingsDialog.svelte'
  import ShortcutHelp from './components/ShortcutHelp.svelte'
  import Sidebar from './components/Sidebar.svelte'
  import WeekView from './components/WeekView.svelte'
  import { click, fill, openDialog, snapshot } from './lib/agent'
  import { gridPress } from './lib/drag'
  import { scheduleDays } from './lib/layout'
  import { asksScope, choicesFor } from './lib/repeat'
  import { onTop } from './lib/on-top'
  import { formats, loadSettings, prefs } from './lib/settings.svelte'
  import { errorMessage, signIn } from './lib/sign-in.svelte'
  import { tip } from './lib/tip'
  import {
    addDays,
    addMonths,
    allDayTimes,
    dateKey,
    daysBetween,
    fromDateKey,
    localeWeekStart,
    monthGridStart,
    rangeTitle,
    shownDays,
    startOfDay,
    startOfWeek,
    syncedDates
  } from './lib/time'

  type View = 'day' | 'week' | 'month' | 'schedule'
  // undo: what the Undo button does. null: no Undo button.
  type Toast = { text: string; undo: (() => void) | null }

  const VIEWS: { id: View; label: string; key: string }[] = [
    { id: 'day', label: 'Day', key: 'D' },
    { id: 'week', label: 'Week', key: 'W' },
    { id: 'month', label: 'Month', key: 'M' },
    { id: 'schedule', label: 'Schedule', key: 'A' }
  ]
  // Delete waits this long, so Undo can still stop it. A moved event's toast with Undo stays as long.
  const UNDO_MS = 8000
  // Notes (info toasts from showNote) hide after this long.
  const NOTE_MS = 5000
  // The longest Schedule read. main allows 430 days (MAX_RANGE in main/api.ts), with room for a DST hour.
  const SCHEDULE_DAYS = 425
  // For an agent whose window did not open.
  const WENT_ON = 'It did not open, because something else was opened or done in Busy Peasy meanwhile. Try again.'

  // Small per-device preferences. Storage can be blocked, so never rely on it.
  function stored(key: string): string | null {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  }
  function store(key: string, value: string): void {
    try {
      localStorage.setItem(key, value)
    } catch {
      // Ignore.
    }
  }

  let view: View = $state((['day', 'week', 'month', 'schedule'] as const).find((v) => v === stored('view')) ?? 'week')
  let anchor = $state(new Date())
  let accounts: Account[] = $state([])
  let accountsLoaded = $state(false)
  let calendars: Calendar[] = $state([])
  let events: CalendarEvent[] = $state([])

  let selected: { event: CalendarEvent; anchor: DOMRect } | null = $state(null)
  // The right-click menu: Delete and the event colors.
  let colorMenu: { event: CalendarEvent; anchor: DOMRect } | null = $state(null)
  // Events whose new color is being saved: no menu on them until that ends.
  let coloring: number[] = $state([])
  // "Event saved" after a color pick, for screen readers only, like Google (no toast).
  let colorSaved = $state(false)
  // Counts the picks, so only the newest one's timer clears "Event saved".
  let colorSaves = 0
  let draft: { input: EventInput; anchor: DOMRect } | null = $state(null)
  // details, organizer and joinUrl: only for an edit.
  let dialog: {
    initial: EventInput
    ref: EventRef | null
    recurring: boolean
    viewOnly: boolean
    timesLocked: boolean
    details?: EventDetails
    organizer?: boolean
    joinUrl?: string | null
    // The user's own series: its rule (null: it did not load).
    series?: Series | null
  } | null = $state(null)
  // Loaded in main.ts before mount (the defaults if that fails).
  const settings = $derived(prefs.settings)
  let settingsOpen = $state(false)
  let helpOpen = $state(false)
  let goToOpen = $state(false)
  let gear: HTMLButtonElement | undefined = $state()
  let magnifier: HTMLButtonElement | undefined = $state()
  let searchBox: HTMLInputElement | undefined = $state()
  let results: ScheduleList | undefined = $state()
  let schedule: ScheduleList | undefined = $state()
  let week: WeekView | undefined = $state()
  let month: MonthView | undefined = $state()
  let popover: EventPopover | undefined = $state()
  // Search mode. ran: the text of the last search. events: its results, null until the first Enter. more: over 200.
  // The type is on $state, so TypeScript does not take search as always null in the code below.
  let search = $state<{ text: string; ran: string; events: CalendarEvent[] | null; more: boolean } | null>(null)
  // decline: an Outlook "No" waiting to be sent, not a delete. notify: the answer to the cancellation question.
  let pendingDelete: {
    event: CalendarEvent
    timer: ReturnType<typeof setTimeout>
    scope: Scope
    decline: boolean
    notify?: boolean
  } | null = $state(null)
  // Sent deletes stay hidden until the delete and the reload after it finish.
  let deleting: number[] = $state([])
  let toast = $state<Toast | null>(null)
  // An error shows in place of the toast, with the toast's Undo. A newer toast replaces it only after the user can have
  // seen it. of: the event it is about, or the Settings dialog. seen: a click or key came in the page, with no form or dialog open.
  let failed = $state<{
    text: string
    of: number | 'settings' | 'delete' | null
    seen: boolean
  } | null>(null)
  const message = $derived.by(() => {
    if (failed?.of !== 'delete' || !toast) return failed ?? toast
    const other = pendingDelete ? ` "${pendingDelete.event.title || '(No title)'}"` : ''
    return { text: `${failed.text} ${toast.text}${other}` }
  })
  // A downloaded update's version, for the update card. Close hides it until the next download.
  let appUpdate: string | null = $state(null)
  // Only the times are pending. Keep the title and other fields from the latest sync.
  let moved: (Times & { id: number })[] = $state([])
  function withMove(event: CalendarEvent): CalendarEvent {
    const move = moved.find((m) => m.id === event.id)
    return move ? { ...event, ...move } : event
  }
  // The "send updates" question for a meeting the user organizes, asked before the write. times null: a delete.
  let asking: {
    event: CalendarEvent
    times: Times | null
    scope: Scope
    retry?: () => void
  } | null = $state(null)
  // The "which events" question for a drag or a delete of one event of the user's own series, asked first. guests: the
  // note says they get mail. color: a color pick waits for the answer (key null: Default).
  let scoping: { event: CalendarEvent; times: Times | null; choices: Scope[]; guests: boolean; color?: { key: string | null } } | null = $state(null)
  let approval: Question | null = $state(null)

  const weekStartDay = $derived(settings.weekStart ?? localeWeekStart())
  const showWeekends = $derived(settings.showWeekends)
  // The dates every visible calendar has synced. Nothing outside them is stored.
  const synced = $derived(syncedDates(calendars))
  const range = $derived.by(() => {
    if (view === 'day') return { start: startOfDay(anchor), days: 1 }
    if (view === 'week') return { start: startOfWeek(anchor, weekStartDay), days: 7 }
    if (view === 'schedule') {
      // From the start day to the end of the synced dates in one read, so the list and its title never change while
      // scrolling. It starts at the synced start if the start day is earlier, so it is never longer than the window.
      const start = synced && synced.from > startOfDay(anchor) ? synced.from : startOfDay(anchor)
      return { start, days: synced ? Math.min(SCHEDULE_DAYS, Math.max(1, daysBetween(start, synced.to))) : 1 }
    }
    return { start: monthGridStart(anchor, weekStartDay), days: 42 }
  })
  // The day view always shows its day, like Google Calendar.
  const days = $derived(shownDays(range.start, range.days, view === 'day' || showWeekends))
  const title = $derived(
    view === 'day'
      ? formats.date.format(anchor)
      : view === 'week'
        ? rangeTitle(days[0], days[days.length - 1])
        : view === 'schedule'
          ? rangeTitle(startOfDay(anchor), addDays(range.start, range.days - 1))
          : formats.month.format(anchor)
  )
  // New events go to calendars the user can write to and can see.
  const writable = $derived(
    calendars
      .filter((c) => c.canEdit && c.visible)
      .map((c) => ({ ...c, name: calendarName(c, accounts, true) }))
  )
  // Day, week and month show no events on days outside the synced dates, so a note says why.
  const outside = $derived(
    !search?.events && view !== 'schedule' && synced !== null && (days[0] < synced.from || days[days.length - 1] >= synced.to)
  )
  // While quick create is open, a placeholder box shows where the event will go.
  const shown = $derived.by(() => {
    const list = present(events)
    return draft ? [...list, ghost(draft.input)] : list
  })
  // Search results, with the same rules as the views. null: no search has run.
  const found = $derived(search?.events ? present(search.events) : null)
  // Every loaded copy of every event: the view's and the search results'.
  const loaded = $derived([...events, ...(search?.events ?? [])])

  // Hides events being deleted and, if the setting says so, declined ones. Moved events show at their new times.
  function present(list: CalendarEvent[]): CalendarEvent[] {
    const hideDeclined = !settings.showDeclined
    return list
      .filter(
        (e) =>
          e.id !== pendingDelete?.event.id &&
          !(pendingDelete?.scope === 'series' && sameSeries(e, pendingDelete.event)) &&
          !deleting.includes(e.id) &&
          !(hideDeclined && e.response === 'declined')
      )
      .map(withMove)
  }

  // "28 August 2026 to 26 October 2027". The end is exclusive.
  const syncedText = (dates: { from: Date; to: Date }): string =>
    `${formats.date.format(dates.from)} to ${formats.date.format(addDays(dates.to, -1))}`

  // The placeholder box of a new event: while quick create is open, and while a drag creates one.
  function ghost(input: EventInput): CalendarEvent {
    return {
      ...input,
      id: -1,
      target: { key: '', version: null, time: '', consent: '' },
      title: input.title || '(No title)',
      joinUrl: null,
      showAs: 'busy',
      response: 'organizer',
      isOrganizer: true,
      guestsCanModify: false,
      attendeeCount: 0,
      seriesRemoteId: null,
      cancelled: false,
      reminders: [],
      color: null,
      colorKey: null
    }
  }

  const newEvent = (times: Times): CalendarEvent =>
    ghost({ calendarId: defaultCalendar()?.id ?? -1, title: '', location: '', description: '', ...times })

  async function loadAccounts(): Promise<void> {
    const [owners, list] = await Promise.all([
      window.api.listAccounts(),
      window.api.listCalendars()
    ])
    accounts = owners
    accountsLoaded = true
    calendars = list.map((c) => ({ ...c, name: calendarName(c, owners) }))
  }

  async function loadEvents(start: Date, days: number): Promise<void> {
    const result = await window.api.listEvents({ start: start.getTime(), end: addDays(start, days).getTime() })
    // Ignore answers for a range the user already left.
    if (start.getTime() === range.start.getTime() && days === range.days) {
      events = result
      // The open popover follows sync and edits. If its event is gone, it keeps the last copy.
      const open = selected
      if (open) open.event = result.find((e) => sameEvent(e, open.event)) ?? open.event
    }
  }

  $effect(() => {
    void loadEvents(range.start, range.days)
  })

  $effect(() => {
    void loadAccounts()
    return window.api.onDataChanged((change) => {
      if (change.accounts || change.calendars) void loadAccounts()
      if (change.events) void reload()
      if (change.settings) void loadSettings()
    })
  })

  $effect(() =>
    window.api.onSignIn((state) => {
      signIn.current = state
    })
  )

  // Like Only Whispers: a downloaded update installs on quit anyway, and the card offers a restart now. Asked at the
  // start too: the update may have come before this page.
  $effect(() => {
    void window.api.getUpdate().then((version) => (appUpdate = version))
    return window.api.onUpdateReady((version) => (appUpdate = version))
  })

  // A click on a reminder's text. Not while a dialog or quick create is open, so unsaved work stays: the window only
  // comes up.
  $effect(() => {
    return window.api.onShowEvent((event) => {
      if (!draft && !document.querySelector('dialog[open]')) void showEvent(event)
    })
  })

  $effect(() => {
    // A block body: the context bridge would try to copy a returned $state proxy back, and fail.
    return window.api.onAgentApproval((request) => {
      approval = request
    })
  })

  // Agent commands (main/agent.ts). The app commands fail while a dialog or quick create is open, so unsaved work stays;
  // snapshot, click and fill act on what is on screen, dialogs too. Main checked the access and found the events. While
  // the prompt to allow an agent is open, only snapshot and getState run: that check comes first (main checks too).
  $effect(() => {
    return window.api.onAgentCommand(refuseWhileAsking(() => approval !== null, async (name, args) => {
      if (name === 'snapshot') return snapshot()
      if (name === 'getState') return agentState()
      if (gridPress) throw new Error('Wait for the calendar drag to finish.')
      if (name === 'click') return click(args)
      if (name === 'fill') return fill(args)
      if (draft || document.querySelector('dialog[open]')) {
        throw new Error('A dialog is open in Busy Peasy. Finish it, or press Escape to close it.')
      }
      if (name === 'navigate') {
        const next = VIEWS.find((v) => v.id === args.view)
        if (args.view !== undefined && !next) throw new Error('view must be "day", "week", "month" or "schedule".')
        if (args.date !== undefined && !(typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date))) {
          throw new Error('date must be YYYY-MM-DD.')
        }
        if (args.date) goTo(fromDateKey(args.date as string))
        if (next) setView(next.id)
      } else if (name === 'openEvent') {
        if (!(await showEvent(args.event as CalendarEvent))) throw new Error(WENT_ON)
      } else if (name === 'editEvent') {
        const event = args.event as CalendarEvent
        if (!(await showEvent(event))) throw new Error(WENT_ON)
        await edit(selected?.event ?? event)
        // edit() only shows a note for an event that is not loaded, e.g. in a hidden calendar.
        if (dialog?.ref?.id !== event.id) {
          throw new Error(
            loaded.some((e) => e.id === event.id) ? WENT_ON : 'This event is not shown in the app. Its calendar may be hidden.'
          )
        }
      } else if (name === 'openNewEvent') {
        const input = args.input as EventInput
        const calendar = input.calendarId === undefined ? defaultCalendar() : writable.find((c) => c.id === input.calendarId)
        if (!calendar) throw new Error('No visible calendar you can edit has this id.')
        if (!Number.isSafeInteger(input.start) || !Number.isSafeInteger(input.end) || input.end <= input.start) {
          throw new Error('Give a start and a later end.')
        }
        dialog = { initial: { ...input, calendarId: calendar.id }, ref: null, recurring: false, viewOnly: false, timesLocked: false }
      } else if (name === 'search') {
        if (typeof args.text !== 'string' || !args.text.trim()) throw new Error('Give a text.')
        openSearch()
        search!.text = search!.ran = args.text.trim()
        await runSearch(search!.ran)
      } else if (name === 'openSettings') {
        settingsOpen = true
      } else if (name === 'addAccount') {
        if (args.provider !== 'google' && args.provider !== 'outlook') throw new Error('provider must be "google" or "outlook".')
        await window.api.startSignIn(args.provider, undefined, 'agent')
      } else {
        throw new Error('Unknown command')
      }
      await tick()
      return agentState()
    }))
  })

  // What getState and the app commands tell an agent.
  function agentState(): object {
    return {
      view,
      date: dateKey(anchor),
      title,
      openEvent: selected ? { id: selected.event.id, title: selected.event.title } : null,
      dialog: openDialog(),
      quickCreate: draft !== null,
      search: search ? { text: search.ran, found: found?.length ?? null } : null,
      toast: message?.text ?? null,
      signIn: {
        running: !!signIn.current && !signIn.current.error,
        error: signIn.current?.error ?? null
      },
      approval: approval ? 'Busy Peasy is waiting for the user to answer a question.' : null
    }
  }

  // Some actions wait for main or for the network before they open a window. The user can go on meanwhile. Call this
  // before the wait: later it says if the window may open. It may not after a newer action that waits, with another
  // popover than before, over a form, a question or Settings, or when the user went to the search box meanwhile.
  // The same action again, on a slow network, does not start the wait over: the first answer counts, and only that one.
  let waits: unknown = null
  function waiting(action: unknown = {}): () => boolean {
    const [open, searching] = [selected, document.activeElement === searchBox]
    waits = action
    return () => {
      const still =
        waits === action &&
        selected === open &&
        gridPress !== 'create' &&
        !draft &&
        !document.querySelector('dialog[open]') &&
        (searching || document.activeElement !== searchBox)
      if (still) waits = null
      return still
    }
  }

  // The event's day, with its popover open next to its chip or row. Not drawn (hidden weekend or declined, under
  // "N more"): next to the middle of the view. false: the user went on meanwhile, so it did not open.
  async function showEvent(event: CalendarEvent): Promise<boolean> {
    if (gridPress) return false
    colorMenu = null
    selected = null
    month?.closeMore()
    goTo(event.allDay ? fromDateKey(event.startDate!) : new Date(event.start))
    const stillWaits = waiting()
    await loadEvents(range.start, range.days)
    await tick()
    if (!stillWaits() || gridPress) return false
    const chip = document.querySelector<HTMLElement>(`main [data-id="${event.id}"]:not([aria-hidden])`)
    // In Week and Day the chip can be out of the scrolled grid. Focused, so closing the popover goes back to it.
    chip?.scrollIntoView({ block: 'center' })
    chip?.focus({ preventScroll: true })
    const main = document.querySelector('main')!.getBoundingClientRect()
    selected = {
      event: events.find((e) => sameEvent(e, event)) ?? event,
      anchor: chip?.getBoundingClientRect() ?? new DOMRect(main.left + main.width / 2, main.top, 0, 0)
    }
    return true
  }

  // The view and the search results again: results follow sync and edits too.
  function reload(): Promise<unknown> {
    return Promise.all([loadEvents(range.start, range.days), search?.events && runSearch(search.ran)])
  }

  // Shows the "/" search bar. The view stays until the first Enter, like Google.
  function openSearch(): void {
    search ??= { text: '', ran: '', events: null, more: false }
    void tick().then(() => searchBox?.focus())
  }

  // scroll: after Enter, scroll to the result closest to today. Focus stays in the box, so Ctrl+A selects its text,
  // not the page. Re-runs after a sync keep the scroll where it is.
  async function runSearch(text: string, scroll = false): Promise<void> {
    const result = await window.api.searchEvents(text).catch((e: unknown) => showNote(errorMessage(e)))
    // Ignore an answer for a search the user already left or replaced.
    if (!result || search?.ran !== text) return
    search.events = result.events
    search.more = result.more
    const open = selected
    if (open) open.event = result.events.find((e) => sameEvent(e, open.event)) ?? open.event
    if (scroll) void tick().then(() => results?.scrollToToday())
  }

  // Back to the view as it was, like Google's "Go back".
  function closeSearch(): void {
    if (!search) return
    search = null
    void tick().then(() => magnifier?.focus())
  }

  // The focused cell or event leaves with the old view: focus goes to the new grid's tab stop (Schedule: its list), not
  // the page, like step.
  function setView(next: View): void {
    const inView = document.activeElement?.closest('main')
    closeSearch()
    view = next
    store('view', next)
    if (!inView) return
    void tick().then(() => {
      if (document.activeElement === document.body)
        document
          .querySelector<HTMLElement>('main [role="gridcell"][tabindex="0"], main .schedule')
          ?.focus({ preventScroll: true })
    })
  }

  // Today, a mini-month day, a date in a list, Go to date: leaves search and shows that day.
  function goTo(day: Date): void {
    closeSearch()
    anchor = day
  }

  // Today (button and "t") also scrolls the Week and Day grid to now, like Google. Focus in the grid goes to today's
  // day header (Month: today's cell), like Google, not to the page when the old dates leave.
  function goToday(): void {
    const inGrid = view !== 'schedule' && document.activeElement?.closest('main')
    goTo(new Date())
    void tick().then(() => {
      week?.scrollToNow()
      if (inGrid && document.activeElement === document.body) document.querySelector<HTMLElement>('main [aria-current="date"]')?.focus()
    })
  }

  // A day number in the month or a date in a list: that day in the Day view, like Google.
  function showDay(day: Date): void {
    goTo(day)
    setView('day')
  }

  function step(direction: 1 | -1): void {
    // Search results have no period to move.
    if (search) return
    // The focused cell or event leaves with the old dates: focusNext puts focus back on the grid (no list here), not the page.
    if (view !== 'schedule' && document.activeElement?.closest('main')) focusNext(0)
    if (view === 'day' || view === 'schedule') anchor = addDays(anchor, direction)
    else if (view === 'week') anchor = addDays(anchor, 7 * direction)
    else anchor = addMonths(anchor, direction)
  }

  // The last calendar used, if it still takes new events. Else the first primary one.
  function defaultCalendar(): Calendar | undefined {
    const last = Number(stored('lastCalendar'))
    return writable.find((c) => c.id === last) ?? writable.find((c) => c.isPrimary) ?? writable[0]
  }

  // end: where a drag on the grid stopped. Else the default length, or one day.
  function newInput(start: Date, allDay: boolean, calendar: Calendar, end?: Date): EventInput {
    const common = { calendarId: calendar.id, title: '', location: '', description: '' }
    const endMs = end ? end.getTime() : start.getTime() + settings.eventMinutes * 60_000
    if (!allDay) return { ...common, allDay: false, start: start.getTime(), end: endMs, startDate: null, endDate: null }
    return { ...common, ...allDayTimes(dateKey(start), dateKey(end ?? addDays(start, 1))) }
  }

  function inputOf(event: CalendarEvent): EventInput {
    const { calendarId, title, start, end, allDay, startDate, endDate, location, description, reminders, colorKey } = event
    return { calendarId, title, start, end, allDay, startDate, endDate, location, description, reminders, colorKey }
  }

  // What a new event gets without its own reminders: the calendar's, plus the defaults for events, or for meetings once
  // it has guests or a video call. All-day events get the all-day defaults only: the calendar's are for timed events.
  function defaultReminders(calendarId: number, meeting = false, allDay = false): EventReminder[] {
    if (allDay) return mergeReminders(settings.allDayReminders)
    const provider = calendars.find((c) => c.id === calendarId)?.defaultReminders ?? []
    const own = meeting ? settings.meetingReminders : settings.eventReminders
    return mergeReminders([...provider.map((minutes) => ({ minutes, alarm: false })), ...own])
  }

  function startCreate(start: Date, allDay: boolean, point: { x: number; y: number }, end?: Date): void {
    const calendar = defaultCalendar()
    if (!calendar) return void (toast = { text: 'Add an account with a calendar you can edit first.', undo: null })
    draft = { input: newInput(start, allDay, calendar, end), anchor: new DOMRect(point.x, point.y) }
  }

  // The "c" key: a new event on the date in view at the next half hour, straight in the full dialog, like Google (checked
  // live: on the week of 18 Nov at 18:2x it starts 18 Nov, 18:30).
  function createFromKeyboard(): void {
    const calendar = defaultCalendar()
    if (!calendar) return void (toast = { text: 'Add an account with a calendar you can edit first.', undo: null })
    const now = new Date()
    const start = new Date(
      anchor.getFullYear(),
      anchor.getMonth(),
      anchor.getDate(),
      now.getHours(),
      now.getMinutes() < 30 ? 30 : 60
    )
    dialog = {
      initial: newInput(start, false, calendar),
      ref: null,
      recurring: false,
      viewOnly: false,
      timesLocked: false
    }
  }

  // An open form shows why its save failed. After it was closed, a toast does.
  async function saveFrom(form: NonNullable<typeof draft | typeof dialog>, title: string, save: Promise<void>): Promise<void> {
    const of = 'ref' in form ? form.ref?.id ?? null : null
    try {
      await save
      // The event is saved now, so the error of an older save goes.
      if (of !== null && failed?.of === of) failed = null
    } catch (e) {
      if (form === draft || form === dialog) throw e
      saveFailed(title, e, of)
    }
  }

  function saveFailed(title: string, e: unknown, of: number | null): void {
    const reason = navigator.onLine ? errorMessage(e) : 'You are offline.'
    showError(`Could not save "${title || '(No title)'}". ${reason}`, of)
  }

  function showError(text: string, of: number | 'settings' | null = null): void {
    failed = { text, of, seen: false }
  }

  function seeError(): void {
    if (failed && !draft && !document.querySelector('dialog:modal')) failed.seen = true
  }

  $effect(() => {
    if (toast && untrack(() => failed?.seen)) failed = null
  })

  // A screen reader does not read the page behind a dialog. So an error that came there is set again after it.
  // Not every dialog has a close event: some just leave the page.
  $effect(() => {
    if (!failed || !document.querySelector('dialog:modal')) return
    const timer = setInterval(() => {
      if (failed && !document.querySelector('dialog:modal')) failed = { ...failed }
    }, 500)
    return () => clearInterval(timer)
  })

  async function create(input: EventInput, notify?: boolean): Promise<void> {
    const saved = await window.api.createEvent(input, notify)
    store('lastCalendar', String(input.calendarId))
    noteSaved(input, saved)
  }

  // guests: the dialog's edit of the guest list. scope: which events of the user's own series change.
  async function update(
    ref: EventRef,
    initial: EventInput,
    input: EventInput,
    options: { notify?: boolean; guests?: GuestEdit; scope?: Scope }
  ): Promise<void> {
    const { notify, guests, scope } = options
    const {
      reminders,
      conference,
      guestsCanModify,
      guestsCanInviteOthers,
      guestsCanSeeOtherGuests,
      timeZone,
      endTimeZone,
      repeat,
      colorKey
    } = input
    const patch: EventPatch = {
      reminders,
      guests,
      conference,
      guestsCanModify,
      guestsCanInviteOthers,
      guestsCanSeeOtherGuests,
      timeZone,
      endTimeZone,
      repeat,
      colorKey
    }
    // A sync or a failed move can change the stored event while the form is open.
    for (const key of ['title', 'location', 'description'] as const) {
      if (input[key] !== initial[key]) patch[key] = input[key]
    }
    const times = ['start', 'end', 'allDay', 'startDate', 'endDate'] as const
    if (times.some((key) => input[key] !== initial[key])) Object.assign(patch, timesOf(input))
    const saved = await window.api.updateEvent({ ...ref }, patch, { notify, scope })
    noteSaved(input, saved)
  }

  // "Event saved", like Google, or why the event will not show. Google may make a Meet link a moment later.
  // saved null: a series write gave the event a new id, so there is no copy to check.
  function noteSaved(input: EventInput, saved: CalendarEvent | null): void {
    if (noteOutside(input) || noteHiddenDays(input)) return
    const pending = input.conference && saved !== null && !saved.joinUrl && accountOf(input.calendarId)?.provider === 'google'
    showNote(pending ? 'Event saved. The Google Meet link will show after the next sync.' : 'Event saved')
  }

  // An event saved outside the synced dates of its calendar just vanishes: sync keeps only events that overlap them
  // (providers/google/sync.ts). So say why. first: what was done. true: it said so.
  function noteOutside(event: Times & { calendarId: number }, first = 'Event saved'): boolean {
    const calendar = calendars.find((c) => c.id === event.calendarId)
    // null: not synced yet, or hidden (its events do not show anyway).
    const own = calendar && syncedDates([calendar])
    if (!own || (event.end > calendar.windowStart! && event.start < calendar.windowEnd!)) return false
    showNote(`${first}. Only events from ${syncedText(own)} are synced. It will not show here.`, UNDO_MS)
    return true
  }

  // An event only on hidden weekend days would just vanish from the week and month views, so say why. true: it said so.
  function noteHiddenDays(input: EventInput): boolean {
    if (view === 'day' || view === 'schedule' || showWeekends) return false
    const first = input.allDay ? fromDateKey(input.startDate!) : startOfDay(new Date(input.start))
    // End dates are exclusive, so the last day is the day before.
    const last = input.allDay ? addDays(fromDateKey(input.endDate!), -1) : new Date(input.end - 1)
    for (let day = first; day <= last; day = addDays(day, 1)) if (day.getDay() !== 0 && day.getDay() !== 6) return false
    showNote('Event saved. Weekends are hidden.')
    return true
  }

  // A note never replaces an Undo toast, so the delete can still be undone. But it replaces an error over that toast.
  // ms: longer for long text.
  function showNote(text: string, ms = NOTE_MS): void {
    if (failed?.seen) failed = null
    if (toast?.undo) return
    toast = { text, undo: null }
    // The proxy Svelte stored, so a newer toast is not hidden by this timer.
    const note = toast
    setTimeout(() => toast === note && (toast = null), ms)
  }

  function closeSettings(): void {
    settingsOpen = false
    // After the dialog is gone: while it is open, the page behind it cannot take focus.
    void tick().then(() => gear?.focus())
  }

  async function saveSettings(next: Settings): Promise<void> {
    await window.api.saveSettings(next)
    prefs.settings = next
    if (failed?.of === 'settings') failed = null
  }

  function sameEvent(a: CalendarEvent, b: CalendarEvent): boolean {
    return a.id === b.id && a.target.key === b.target.key
  }

  function openEvent(event: CalendarEvent, element: HTMLElement): void {
    if (event.id < 0) return
    selected = {
      event: loaded.find((e) => sameEvent(e, event)) ?? event,
      anchor: element.getBoundingClientRect()
    }
  }

  // No menu for the new-event placeholder, view-only calendars, signed-out accounts, or an event being saved
  //, and none for an invite outside the main calendar without colors: it would be empty.
  function openColors(event: CalendarEvent, element: HTMLElement, e: MouseEvent): void {
    const calendar = calendars.find((c) => c.id === event.calendarId)
    const saving = moved.some((m) => m.id === event.id) || coloring.includes(event.id)
    if (event.id < 0 || !calendar?.canEdit || accountOf(event.calendarId)?.status === 'needs-sign-in' || saving) return
    if (isInvite(event) && !calendar.isPrimary && (event.cancelled || calendar.colors.length === 0)) return
    selected = null
    // A mouse right-click opens at the pointer, like Google. Shift+F10 and the menu key (button -1, checked live) open
    // next to the event.
    colorMenu = { event, anchor: e.button === 2 ? new DOMRect(e.clientX, e.clientY) : element.getBoundingClientRect() }
  }

  // A pick closes the menu. On the user's own series it asks This event / All events first, like Google.
  function pickColor(event: CalendarEvent, colorKey: string | null): void {
    colorMenu = null
    // The same color sends nothing.
    if (colorKey === event.colorKey || gone(event)) return
    // The same choices as choicesFor with ownOnly, without loading the series.
    if (ownSeries(event)) scoping = { event, times: null, choices: ['event', 'series'], guests: false, color: { key: colorKey } }
    else saveColor(event, colorKey, 'event')
  }

  // The chip changes with the reload after the write (main tells the views).
  function saveColor(event: CalendarEvent, colorKey: string | null, scope: Scope): void {
    coloring = [...coloring, event.id]
    window.api
      .updateEvent(eventRef(event), { colorKey }, { scope })
      .then(
        () => {
          // Cleared first, so a screen reader says it again for a second pick.
          colorSaved = false
          const save = ++colorSaves
          void tick().then(() => {
            colorSaved = true
            setTimeout(() => save === colorSaves && (colorSaved = false), NOTE_MS)
          })
        },
        (e) => saveFailed(event.title, e, event.id)
      )
      .finally(() => (coloring = coloring.filter((id) => id !== event.id)))
  }

  // True if the popover's event is no longer loaded (deleted, or back from sync with a new id). Then it says so in
  // a note, and the popover stays open, like Google Calendar.
  // Not checked: an event that sync only moved out of the shown range also counts as gone (no API reads one event).
  function gone(event: CalendarEvent): boolean {
    if (loaded.some((e) => e.id === event.id)) return false
    showNote('The event has been removed from your calendar.')
    return true
  }

  // In a view-only calendar only the reminders can change. An invitee cannot change the times. The dialog starts from
  // the stored guests and permissions. The popover stays open until the dialog can open.
  async function edit(event: CalendarEvent): Promise<void> {
    if (gone(event)) return
    const stillWaits = waiting('edit')
    const viewOnly = !calendars.find((c) => c.id === event.calendarId)?.canEdit
    const ref = eventRef(event)
    let details: EventDetails | null
    let series: Series | null | undefined
    try {
      details = await window.api.getEventDetails(ref)
      if (details && ownSeries(event)) series = await readRule(event)
    } catch (e) {
      if (stillWaits()) showError(errorMessage(e), event.id)
      return
    }
    if (!details) return showNote('The event has been removed from your calendar.')
    if (!stillWaits()) return
    // The card shows what a sync changed meanwhile, so the dialog starts from that.
    event = withMove(selected?.event ?? event)
    if (event.target.key !== ref.key || event.target.consent !== ref.consent)
      return showError(EVENT_CHANGED, event.id)
    if (series) ref.seriesGuests = series.guestKey
    selected = null
    dialog = {
      initial: inputOf(event),
      ref,
      recurring: event.seriesRemoteId !== null,
      viewOnly,
      timesLocked: !canChangeTime(event),
      details,
      organizer: event.isOrganizer,
      joinUrl: event.joinUrl,
      series
    }
  }

  // The user's own repeating event: a change or delete asks which events, like Google. Invites change this event only.
  function ownSeries(event: CalendarEvent): boolean {
    const calendar = calendars.find((c) => c.id === event.calendarId)
    return isOwnSeries(event) && calendar?.canEdit === true
  }

  // Only the latest drop on each event can write, even if a failed read leaves no question to ask.
  // Retries share the first answer. A fresh drop after that gets its own answer, even at the same time.
  const pending = new SvelteMap<number, { key: string; card: object | null; menuDelete: boolean }>()
  function cancelPending(event: CalendarEvent): void {
    if (pending.get(event.id)?.menuDelete) {
      failed = {
        text: `Delete cancelled for "${event.title || '(No title)'}".`,
        of: 'delete',
        seen: false
      }
    }
    pending.delete(event.id)
  }

  // A failed rule read allows an explicit one-event choice. A changed event does not.
  async function readRule(event: CalendarEvent): Promise<Series | null> {
    try {
      return await window.api.getSeries(eventRef(event))
    } catch (e) {
      if (errorMessage(e) === EVENT_CHANGED) throw e
      return null
    }
  }

  async function askScope(
    event: CalendarEvent,
    times: Times | null,
    chosen?: Scope
  ): Promise<void> {
    const key = JSON.stringify([event.id, event.target.key, times])
    const previous = pending.get(event.id)
    // Delete on a reopened card is a new request. An answer for the old card cannot end it.
    const action =
      previous?.key === key && previous.card === selected
        ? previous
        : { key, card: selected, menuDelete: !times && !selected }
    if (previous && previous.key !== key) cancelPending(event)
    pending.set(event.id, action)
    const stillWaits = waiting(action)
    const needsRule = !chosen && ownSeries(event) && !event.cancelled
    let series: Series | null = null
    let guests: boolean | null
    try {
      if (needsRule) series = await readRule(event)
      // Only a new question may take the new guest list. Keep the original meeting.
      const current = loaded.find((e) => e.id === event.id)
      if (current && current.target.key !== event.target.key) throw new Error(EVENT_CHANGED)
      if (
        current &&
        current.attendeeCount > event.attendeeCount &&
        current.isOrganizer &&
        event.isOrganizer
      ) {
        if (event.target.time !== current.target.time) throw new Error(EVENT_CHANGED)
        const target = { ...current.target, seriesGuests: event.target.seriesGuests }
        event = { ...event, attendeeCount: current.attendeeCount, target }
      }
      guests = !event.cancelled && (await hasGuestsToTell(event))
    } catch (e) {
      if (pending.get(event.id) !== action) return
      if (errorMessage(e) === EVENT_CHANGED) {
        pending.delete(event.id)
        return showError(EVENT_CHANGED, event.id)
      }
      guests = null
    }
    const outlook = !!times && accountOf(event.calendarId)?.provider === 'outlook'
    const choices = chosen ? [chosen] : choicesFor(series, event, times ?? event, { outlook })
    if (series?.guestKey !== undefined)
      event = { ...event, target: { ...event.target, seriesGuests: series.guestKey } }
    if (pending.get(event.id) !== action) return
    const scope = choices[0]
    // A series can load with an unreadable rule. Outlook always limits moves to one event.
    const missingRule = needsRule && (!series || (!series.repeat && !outlook))
    const askWhich = !chosen && (asksScope(choices) || missingRule)
    if (guests !== null && (askWhich || scope !== 'event') && event.target.seriesGuests) guests = true
    // An independent move with no question can still save after the user goes on.
    if ((!times || askWhich || guests !== false) && !stillWaits()) return cancelPending(event)
    pending.delete(event.id)
    if (guests === null) {
      // Retry the same step. A missing guest list never means permission to send mail.
      asking = { event, times, scope, retry: () => void askScope(event, times, chosen) }
    } else if (askWhich) scoping = { event, times, choices, guests }
    else if (guests) asking = { event, times, scope }
    else if (times) send(event, times, undefined, timesOf(event), scope)
    else startDelete(event, undefined, scope)
  }

  // A change to a meeting the user organizes emails the guests, so ask first. Rooms and the user do not count.
  async function hasGuestsToTell(event: CalendarEvent): Promise<boolean | null> {
    if (!event.isOrganizer || event.attendeeCount === 0) return false
    const details = await window.api.getEventDetails(eventRef(event))
    return details && hasGuests(details.guests)
  }

  // Asks which events, then about cancellation emails, like Google.
  async function remove(event: CalendarEvent): Promise<void> {
    if (gone(event)) return
    await askScope(event, null)
  }

  // Hides the event at once and deletes it after UNDO_MS, unless Undo is pressed.
  // Outlook declines an invite; Google only takes it off this calendar, like Google web's "Remove from this calendar".
  // "This and following" has no Undo, like Google: it goes at once.
  function startDelete(event: CalendarEvent, notify?: boolean, scope: Scope = 'event'): void {
    focusNext(event.id)
    selected = null
    commitDelete()
    const google = accountOf(event.calendarId)?.provider === 'google'
    pendingDelete = { event, scope, decline: false, notify, timer: setTimeout(commitDelete, UNDO_MS) }
    const text = event.cancelled || (google && isInvite(event)) ? 'Event removed' : isInvite(event) ? 'Event declined' : 'Event deleted'
    if (scope === 'following') {
      commitDelete()
      return showNote(text)
    }
    toast = { text, undo: undoDelete }
  }

  // Like Google: the popover closes at once and a note says how it went. Outlook takes a declined meeting off the
  // calendar, so there "No" waits UNDO_MS like a delete, as Outlook web's "Reply sent" with Undo.
  function respond(event: CalendarEvent, answer: Answer, scope: Scope): void {
    if (gone(event)) return
    selected = null
    commitDelete()
    if (answer === 'declined' && accountOf(event.calendarId)?.provider === 'outlook') {
      focusNext(event.id)
      pendingDelete = { event, scope, decline: true, timer: setTimeout(commitDelete, UNDO_MS) }
      toast = { text: 'Reply sent', undo: undoDelete }
      return
    }
    // An Outlook sign-in renew can take a minute, so say at once that the answer is on its way.
    toast = { text: 'Sending…', undo: null }
    window.api.respondEvent(eventRef(event), answer, scope).then(
      () => showNote(`Responded '${ANSWER_LABELS[answer]}' to "${event.title || '(No title)'}"`),
      (e) => showError(answerError(event, e))
    )
  }

  // The popover is closed by then, so say which event failed.
  function answerError(event: CalendarEvent, e: unknown): string {
    return `Could not send your answer to "${event.title || '(No title)'}". ${navigator.onLine ? errorMessage(e) : 'You are offline.'}`
  }

  // The list on screen (search results or the Schedule view), where Delete and Undo move focus. Week and month: none.
  const shownList = (): ScheduleList | undefined => (found ? results : view === 'schedule' ? schedule : undefined)

  // The event leaves the screen: focus goes to the next row in a list, or in Week and Month to the event's day (else
  // the grid's tab stop), not the page.
  function focusNext(id: number): void {
    const list = shownList()
    if (list) return list.focusNext(id)
    // Read now, while the event is still on screen.
    const day = document.querySelector(`main [data-id="${id}"]:not([aria-hidden])`)?.closest<HTMLElement>('[role="gridcell"]')
    void tick().then(() => {
      if (document.activeElement === document.body)
        (day?.isConnected ? day : document.querySelector<HTMLElement>('main [role="gridcell"][tabindex="0"]'))?.focus({ preventScroll: true })
    })
  }

  const sameSeries = (a: CalendarEvent, b: CalendarEvent): boolean =>
    a.seriesRemoteId !== null && a.seriesRemoteId === b.seriesRemoteId && a.calendarId === b.calendarId

  function commitDelete(): void {
    if (!pendingDelete) return
    const { event, timer, scope, decline, notify } = pendingDelete
    clearTimeout(timer)
    pendingDelete = null
    toast = null
    // A "No" to all events of an Outlook series removes every one of them, like a delete of all events.
    const ids =
      scope === 'event' ? [event.id] : loaded.filter((e) => sameSeries(e, event) && (scope === 'series' || e.start >= event.start)).map((e) => e.id)
    deleting = [...deleting, ...ids]
    // Only a list loaded after the delete is sure not to have the event; a sync may load one before that.
    // The error toast is only for a failed delete, not for a failed reload.
    ;(decline
      ? window.api.respondEvent(eventRef(event), 'declined', scope)
      : window.api.deleteEvent(eventRef(event), { notify, scope })
    )
      .then(reload, (e) => {
        const reason = navigator.onLine ? errorMessage(e) : 'You are offline.'
        showError(decline ? answerError(event, e) : `Could not delete "${event.title || '(No title)'}". ${reason}`)
      })
      .finally(() => (deleting = deleting.filter((id) => !ids.includes(id))))
  }

  function undoDelete(): void {
    if (!pendingDelete) return
    const list = shownList()
    const { id } = pendingDelete.event
    if (list) list.focusEvent(id)
    // Week and Month: back on the event's chip, found by its id. Not drawn (folded, under "N more", other week): the grid.
    else
      void tick().then(() => {
        const chip = document.querySelector<HTMLElement>(`main [data-id="${id}"]:not([aria-hidden])`)
        if (chip) chip.focus()
        else focusNext(id)
      })
    clearTimeout(pendingDelete.timer)
    pendingDelete = null
    toast = null
  }

  // Who may drag an event: not the new-event placeholder, not in a view-only calendar or a signed-out account, not
  // a canceled meeting or one being saved, and an invite only when Google lets guests change it.
  function canDrag(event: CalendarEvent): boolean {
    const calendar = calendars.find((c) => c.id === event.calendarId)
    const saving = moved.some((m) => m.id === event.id)
    return (
      event.id >= 0 &&
      calendar?.canEdit === true &&
      !event.cancelled &&
      accountOf(event.calendarId)?.status !== 'needs-sign-in' &&
      canChangeTime(event) &&
      !saving
    )
  }

  // A drop from the grid. On the user's own series it asks which events move, like Google.
  async function moveEvent(event: CalendarEvent, times: Times): Promise<void> {
    // A drop at the same place sends nothing, like Google.
    if (times.start === event.start && times.end === event.end) return
    if (gone(event)) return
    commitDelete()
    await askScope(event, times)
  }

  // Shows the new times at once and saves them. before: the times Undo goes back to; null: this is the Undo.
  // Undo sends the same notify choice and does not ask again. Other scopes have no Undo, like Google.
  function send(event: CalendarEvent, times: Times, notify: boolean | undefined, before: Times | null, scope: Scope = 'event'): void {
    if (!before) cancelPending(event)
    // A resize keeps the start; a move changes it. Only the toast words differ.
    const resize = times.start === event.start
    moved = [...moved.filter((m) => m.id !== event.id), { id: event.id, ...timesOf(times) }]
    // An Outlook sign-in renew can take a while. A waiting delete keeps its Undo toast.
    if (!pendingDelete) toast = { text: before ? 'Saving…' : 'Undoing…', undo: null }
    window.api.updateEvent(eventRef(event), timesOf(times), { notify, scope }).then(
      (saved) => {
        if (scope !== 'event' || !saved) {
          // Other events moved too, and Google gave them new ids: show a fresh read, then drop the moved copy.
          void reload().finally(() => (moved = moved.filter((m) => m.id !== event.id)))
          if (!pendingDelete) showNote(resize ? 'Event saved' : rescheduled({ ...event, ...times }))
          return
        }
        // Stored now, so the event does not jump back before the reload.
        events = events.map((e) => (e.id === saved.id ? saved : e))
        if (selected && sameEvent(selected.event, saved)) selected.event = saved
        if (search?.events) search.events = search.events.map((e) => (e.id === saved.id ? saved : e))
        moved = moved.filter((m) => m.id !== event.id)
        if (pendingDelete) return
        if (!before) return showNote('Undone')
        // Sync drops an event moved outside the synced dates, and then Undo would fail. So no Undo, and say why.
        if (noteOutside(saved, rescheduled(saved))) return
        if (saved.target.consent !== event.target.consent)
          return showNote('Event saved. Guests or permissions changed. Check the event before moving it again.')
        // Undo only the move that main saved, even after a reload.
        const undo = (): void => send(saved, before, notify, null)
        toast = { text: resize ? 'Event saved' : rescheduled(saved), undo }
        // The proxy Svelte stored, so a newer toast is not hidden by this timer.
        const shownToast = toast
        setTimeout(() => toast === shownToast && (toast = null), UNDO_MS)
      },
      (e) => {
        moved = moved.filter((m) => m.id !== event.id)
        const reason = navigator.onLine ? errorMessage(e) : 'You are offline.'
        const title = event.title || '(No title)'
        showError(`Could not ${resize ? 'save' : 'move'} "${title}". ${reason}`, event.id)
      }
    )
  }

  // Plain copies of the time fields: IPC cannot send a state proxy.
  const timesOf = ({ start, end, allDay, startDate, endDate }: Times): Times => ({ start, end, allDay, startDate, endDate })

  function rescheduled(e: CalendarEvent): string {
    if (e.allDay) return `Event rescheduled to ${formats.fullDate.format(fromDateKey(e.startDate!))}`
    return `Event rescheduled to ${formats.monthDay.format(e.start)}, ${formats.time.format(e.start)}`
  }

  function onKey(e: KeyboardEvent): void {
    if (e.metaKey || e.altKey || e.defaultPrevented) return
    const target = e.target as HTMLElement
    if (target.closest('input, textarea, [contenteditable]')) return
    // Keys never act behind a modal dialog: all are native <dialog>s that exist only while open. Quick create (a
    // popover) stops the Ctrl keys too.
    if (draft || document.querySelector('dialog[open]')) return
    // Ctrl only for these two, like Google. Other Ctrl keys stay the browser's, and Ctrl+Shift+Z (redo) never undoes.
    // Help does not open over a popover (the event's too).
    if (e.ctrlKey) {
      if (e.key === '/' && !openDialog()) helpOpen = true
      else if (e.key.toLowerCase() === 'z' && !e.shiftKey && toast?.undo) toast.undo()
      else return
      e.preventDefault()
      return
    }
    if (selected) {
      // Same rule as the popover buttons: read-only calendars cannot delete, and "e" there edits only the reminders.
      // Invites can be removed only in the main calendar.
      // A canceled meeting can only be removed.
      const event = selected.event
      const calendar = calendars.find((c) => c.id === event.calendarId)
      const canEdit = calendar?.canEdit
      // Held, it would ask again and again.
      if (e.key === 'e' && !e.repeat && !event.cancelled) void edit(event)
      else if ((e.key === 'Delete' || e.key === 'Backspace') && canEdit && (!isInvite(event) || calendar!.isPrimary)) void remove(event)
      else return
      // Else the edit dialog's title field, focused at once, also gets the key.
      e.preventDefault()
      return
    }
    // Keys pressed while another popover is open (the month "more" list) belong to it, even if focus fell out of it.
    if (openDialog()) return
    const key = e.key.toLowerCase()
    if (key === 'escape' && search) closeSearch()
    else if (key === '/') openSearch()
    else if (key === '?') helpOpen = true
    else if (key === 't') goToday()
    else if (key === 'd' || key === '1') setView('day')
    else if (key === 'w' || key === '2') setView('week')
    else if (key === 'm' || key === '3') setView('month')
    else if (key === 'a' || key === '5') setView('schedule')
    else if (key === 'j' || key === 'n') step(1)
    else if (key === 'k' || key === 'p') step(-1)
    else if (key === 'g') goToOpen = true
    else if (key === 'c') createFromKeyboard()
    else if (key === 'r') void window.api.syncNow()
    else if (key === 's') settingsOpen = true
    // Undo while the toast still offers it, like Google's "if possible".
    else if (key === 'z' && toast?.undo) toast.undo()
    else return
    e.preventDefault()
  }

  const accountOf = (calendarId: number): Account | undefined => {
    const calendar = calendars.find((c) => c.id === calendarId)
    return accounts.find((a) => a.id === calendar?.accountId)
  }
</script>

<!-- A pending delete is sent before the window goes away. -->
<!-- An agent clicks without a pointer, so click too. -->
<svelte:window
  onkeydown={onKey}
  onpagehide={commitDelete}
  onpointerdowncapture={seeError}
  onkeydowncapture={seeError}
  onclickcapture={seeError}
/>

<div class="shell pz-shell">
  <!-- Palazzo frame: an Ionic column beside the sidebar and a moulding under the top bar. Never inside the content. -->
  <div class="pz-column column" aria-hidden="true">
    <div class="pz-ornament pz-column-capital"></div>
    <div class="pz-ornament pz-column-shaft"></div>
    <div class="pz-ornament pz-column-base"></div>
  </div>
  <div class="pz-ornament pz-moulding moulding" aria-hidden="true"></div>
  <header class="top">
    {#if search}
      <button class="icon-btn" aria-label="Go back" {@attach tip('Go back')} onclick={closeSearch}>
        <svg viewBox="0 0 24 24"><path d="M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20z" /></svg>
      </button>
      <h1 class="brand search-title">Search</h1>
      <form
        class="search"
        role="search"
        onsubmit={(e) => {
          e.preventDefault()
          // Only spaces: nothing happens.
          if (!search?.text.trim()) return
          search.ran = search.text.trim()
          void runSearch(search.ran, true)
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M15.5 14h-.8l-.3-.3a6.5 6.5 0 1 0-.7.7l.3.3v.8l5 5 1.5-1.5zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9"
          />
        </svg>
        <!-- Esc here leaves search: the window key handler skips text fields. -->
        <input
          bind:this={searchBox}
          bind:value={search.text}
          aria-label="Search"
          placeholder="Search"
          maxlength="200"
          autocomplete="off"
          onkeydown={(e) => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            closeSearch()
          }}
        />
        {#if search.text}
          <button
            type="button"
            class="icon-btn"
            aria-label="Clear search"
            {@attach tip('Clear search')}
            onclick={() => {
              search!.text = ''
              searchBox?.focus()
            }}
          >
            <svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z" /></svg>
          </button>
        {/if}
      </form>
      <!-- Leaves search, like Go back and Esc. The X in the box only clears the text. -->
      <button class="icon-btn" aria-label="Close search" {@attach tip('Close search', 'Esc')} onclick={closeSearch}>
        <svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z" /></svg>
      </button>
    {:else}
      <div class="brand logo">
        <!-- The calendar mark used in the download site's full logo. -->
        <svg viewBox="86 86 852 852" aria-hidden="true" fill="currentColor">
          <path fill-rule="evenodd" d="M186 176H838A100 100 0 0 1 938 276V838A100 100 0 0 1 838 938H186A100 100 0 0 1 86 838V276A100 100 0 0 1 186 176ZM184 296H840A36 36 0 0 1 876 332V752A36 36 0 0 1 840 788H184A36 36 0 0 1 148 752V332A36 36 0 0 1 184 296Z"/>
          <rect x="282" y="86" width="84" height="180" rx="42" />
          <rect x="658" y="86" width="84" height="180" rx="42" />
          <text x="512" y="661" text-anchor="middle" font-weight="700" font-size="340" letter-spacing="13.6" fill="var(--accent)">XII</text>
          <text x="512" y="892.4" text-anchor="middle" font-weight="700" font-size="84" letter-spacing="10.08" fill="var(--stone-1)">B·P</text>
        </svg>
        Busy Peasy
      </div>
      <button class="pill-btn" {@attach tip('Today', 'T')} onclick={goToday}>Today</button>
      <button class="icon-btn" aria-label="Previous {view === 'schedule' ? 'day' : view}" {@attach tip('Previous', 'K')} onclick={() => step(-1)}>
        <svg viewBox="0 0 24 24"><path d="M15.4 7.4 14 6l-6 6 6 6 1.4-1.4-4.6-4.6z" /></svg>
      </button>
      <button class="icon-btn" aria-label="Next {view === 'schedule' ? 'day' : view}" {@attach tip('Next', 'J')} onclick={() => step(1)}>
        <svg viewBox="0 0 24 24"><path d="M8.6 16.6 10 18l6-6-6-6-1.4 1.4 4.6 4.6z" /></svg>
      </button>
      <!-- Like a carved stone calendar (Fasti): the period between two title rules. -->
      <h1 class="title pz-fasti" aria-live="polite">
        <span class="pz-title-rule"></span><span>{title}</span><span class="pz-title-rule"></span>
      </h1>
      <div class="views" role="group" aria-label="View">
        {#each VIEWS as v (v.id)}
          <button class="view-btn pz-label" aria-pressed={view === v.id} {@attach tip(v.label, v.key)} onclick={() => setView(v.id)}>
            {v.label}
          </button>
        {/each}
      </div>
      <button bind:this={magnifier} class="icon-btn" aria-label="Search" {@attach tip('Search', '/')} onclick={openSearch}>
        <svg viewBox="0 0 24 24">
          <path
            d="M15.5 14h-.8l-.3-.3a6.5 6.5 0 1 0-.7.7l.3.3v.8l5 5 1.5-1.5zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9"
          />
        </svg>
      </button>
    {/if}
  </header>

  <aside class="sidebar">
    <Sidebar
      {accounts}
      {accountsLoaded}
      {calendars}
      {anchor}
      weekStart={weekStartDay}
      onpick={goTo}
      oncreate={createFromKeyboard}
      onsettings={() => (settingsOpen = true)}
      onerror={showError}
      bind:gear
    />
  </aside>

  <main class="card pz-panel">
    <!-- Always here, so a screen reader reads the text when it comes. -->
    <div class="note-bar" role="status">{#if outside && synced}Only events from {syncedText(synced)} are synced. Days outside these dates show no events.{/if}</div>
    <div class="sr-only" role="status">{#if colorSaved}Event saved{/if}</div>
    <!-- The toasts' text, here always: a live region that comes with its text is often not read. Each new toast makes a
         new text node, so the same text is read again. -->
    <div class="sr-only" role="status" aria-atomic="true">{#key message}{message?.text ?? ''}{/key}</div>
    {#if search}
      <h2 class="sr-only" aria-live="polite">
        {#if found}Search results. {found.length ? `${found.length} ${found.length === 1 ? 'event' : 'events'} found.` : 'No events found.'}{/if}
      </h2>
    {/if}
    {#if found}
      <ScheduleList bind:this={results} days={scheduleDays(found, null)} {calendars} years onopen={openEvent} onmenu={openColors} onday={showDay}>
        {#if !found.length}
          <p class="empty">No results found</p>
        {/if}
        {#if search?.more}
          <p class="list-note">Showing the 200 events closest to today.</p>
        {/if}
        {#if synced}
          <p class="list-note">Search finds only events from {syncedText(synced)}. Other dates are not synced.</p>
        {/if}
      </ScheduleList>
    {:else if view === 'schedule'}
      {@const first = startOfDay(anchor)}
      {@const list = scheduleDays(shown, first)}
      <h2 class="sr-only">
        Schedule starting {formats.fullDate.format(first)}, {list.reduce((n, d) => n + d.events.length, 0)} events
      </h2>
      <ScheduleList bind:this={schedule} days={list} {calendars} years={false} onopen={openEvent} onmenu={openColors} onday={showDay}>
        {#snippet top()}
          {#if synced && first < synced.from}
            <p class="list-note">Showing events from {formats.date.format(synced.from)}. Earlier events are not synced.</p>
          {/if}
        {/snippet}
        {#if synced}
          <p class="list-note">Showing events until {formats.date.format(addDays(synced.to, -1))}. Later events are not synced.</p>
        {/if}
      </ScheduleList>
    {:else if view === 'month'}
      <MonthView
        bind:this={month}
        start={range.start}
        month={anchor.getMonth()}
        weekends={showWeekends}
        events={shown}
        {calendars}
        {canDrag}
        {newEvent}
        onopen={openEvent}
        onmenu={openColors}
        oncreate={startCreate}
        onmove={moveEvent}
        onday={showDay}
      />
    {:else}
      <WeekView
        bind:this={week}
        {days}
        events={shown}
        {calendars}
        secondary={settings.secondaryTimeZone ? { zone: settings.secondaryTimeZone, label: settings.secondaryTimeZoneLabel } : null}
        {canDrag}
        {newEvent}
        onopen={openEvent}
        onmenu={openColors}
        oncreate={startCreate}
        onmove={moveEvent}
        onday={showDay}
      />
    {/if}
  </main>
</div>

{#if selected}
  {@const open = selected}
  <EventPopover
    bind:this={popover}
    event={withMove(open.event)}
    calendar={calendars.find((c) => c.id === open.event.calendarId)}
    account={accountOf(open.event.calendarId)}
    anchor={open.anchor}
    onclose={() => (selected = null)}
    onedit={() => edit(open.event)}
    ondelete={() => remove(open.event)}
    oncopy={() =>
      // A toast like Google's "Successfully copied to clipboard". The popover stays open.
      window.api.copyText(open.event.joinUrl!).then(
        () => showNote('Meeting link copied'),
        () => showNote('Could not copy the meeting link')
      )}
    onrespond={respond}
  />
{/if}

{#if colorMenu}
  {@const menu = colorMenu}
  {@const calendar = calendars.find((c) => c.id === menu.event.calendarId)}
  {#if calendar}
    <ColorMenu
      event={menu.event}
      {calendar}
      account={accountOf(calendar.id)}
      anchor={menu.anchor}
      onclose={() => (colorMenu = null)}
      ondelete={() => {
        // Read before clearing: menu and calendar are null after.
        const { event } = menu
        colorMenu = null
        void remove(event)
      }}
      onpick={(key) => pickColor(menu.event, key)}
      onsignin={() => {
        const account = accountOf(calendar.id)!
        colorMenu = null
        void window.api.startSignIn(account.provider, account.id, 'outside')
      }}
    />
  {/if}
{/if}

{#if draft}
  <QuickCreate
    bind:draft={draft.input}
    calendars={writable}
    anchor={draft.anchor}
    onsave={(input) => saveFrom(draft!, input.title, create(input))}
    onmore={() => {
      dialog = {
        initial: draft!.input,
        ref: null,
        recurring: false,
        viewOnly: false,
        timesLocked: false
      }
      draft = null
    }}
    onclose={() => (draft = null)}
  />
{/if}

{#if dialog}
  {@const open = dialog}
  <EventDialog
    initial={open.initial}
    calendars={open.ref ? calendars : writable}
    {accounts}
    editing={open.ref !== null}
    recurring={open.recurring}
    viewOnly={open.viewOnly}
    timesLocked={open.timesLocked}
    details={open.details}
    organizer={open.organizer}
    joinUrl={open.joinUrl}
    {defaultReminders}
    series={open.series}
    onsave={(input, options) =>
      saveFrom(
        open,
        input.title,
        open.ref === null
          ? create(input, options.notify)
          : update(open.ref, open.initial, input, options)
      )}
    onclose={() => (dialog = null)}
  />
{/if}

{#if asking}
  <SendUpdates
    eventTitle={asking.event.title}
    onretry={asking.retry}
    provider={accountOf(asking.event.calendarId)?.provider ?? 'google'}
    kind={asking.times ? 'move' : 'delete'}
    onanswer={(notify) => {
      // Read before clearing: asking is null after.
      const { event, times, scope } = asking!
      asking = null
      if (notify === null) {
        // Cancel on the delete question: back to Delete, like Google.
        if (!times) popover?.focusDelete()
        return
      }
      const current = loaded.find((e) => e.id === event.id)
      if (current && current.target.key !== event.target.key)
        return showError(EVENT_CHANGED, event.id)
      if (times) send(event, times, notify, timesOf(event), scope)
      else startDelete(event, notify, scope)
    }}
  />
{/if}

{#if scoping}
  <ScopeDialog
    kind={scoping.times || scoping.color ? 'edit' : 'delete'}
    eventTitle={scoping.color ? undefined : scoping.event.title}
    choices={scoping.choices}
    guests={scoping.guests}
    onanswer={(scope) => {
      // Read before clearing: scoping is null after.
      const { event, times, color } = scoping!
      scoping = null
      // Cancel: a dragged event stays where it was; a delete goes back to Delete, like Google.
      if (scope === null) return void (!times && !color && popover?.focusDelete())
      if (color) return saveColor(event, color.key, scope)
      void askScope(event, times, scope)
    }}
  />
{/if}

{#if settingsOpen}
  <SettingsDialog initial={settings} readyVersion={appUpdate} onsave={saveSettings} onclose={closeSettings} onlateerror={showError} />
{/if}

{#if helpOpen}
  <ShortcutHelp onclose={() => (helpOpen = false)} />
{/if}

{#if goToOpen}
  <GoToDate
    initial={anchor}
    ongo={(day) => {
      goToOpen = false
      goTo(day)
    }}
    onclose={() => (goToOpen = false)}
  />
{/if}

<!-- A new prompt, also for the next agent: the arm time starts again. -->
{#if approval}
  {#key approval.id}
    {@const request = approval}
    {#if 'kind' in request}
      <ConfirmDialog
        question={request}
        onanswer={(yes) => window.api.answerAgentApproval(request.id, yes)}
      />
    {:else}
      <AgentApproval
        {request}
        onanswer={(answer) => window.api.answerAgentApproval(request.id, answer)}
      />
    {/if}
  {/key}
{/if}

{#if message}
  <!-- Read by the live region above. Every toast has Close, like Google; some have no timer (errors). -->
  <div class="toast pz-panel" popover="manual" {@attach onTop}>
    <span>{message.text}</span>
    {#if toast?.undo}
      <button class="toast-btn pz-label" onclick={toast.undo}>Undo</button>
    {/if}
    <button class="toast-btn close" aria-label="Close" onclick={() => (toast = failed = null)}>
      <svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z" /></svg>
    </button>
  </div>
{/if}

{#if appUpdate}
  <!-- Like Only Whispers: a card at the bottom right with no timer. Above a toast, which can be as wide as the window. -->
  <div class="update-card pz-panel" class:above-toast={message} role="status" popover="manual" {@attach onTop}>
    <p class="update-title">Busy Peasy {appUpdate} is ready</p>
    <p class="update-text">It installs when you quit, or now with a restart.</p>
    <button
      class="update-btn"
      onclick={() => window.api.installUpdate().catch((e) => showError(`Could not restart to update. ${errorMessage(e)}`))}>Restart to update</button
    >
    <button class="update-close" aria-label="Close" onclick={() => (appUpdate = null)}>
      <svg viewBox="0 0 24 24"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4l5.6 5.6L5 17.6 6.4 19l5.6-5.6 5.6 5.6 1.4-1.4-5.6-5.6z" /></svg>
    </button>
  </div>
{/if}

<style>
  /* The middle 2rem track holds the column, so it never covers the sidebar or the card. */
  .shell {
    position: relative;
    display: grid;
    grid-template-columns: 16rem 2rem minmax(0, 1fr);
    grid-template-rows: 4rem minmax(0, 1fr);
    height: 100%;
  }

  /* Absolute in its grid area, beside the card from top to bottom. Not in the top bar: in a narrow window the bar's
     buttons slide over this track. Both lines set: on an absolute item, an auto end line means the grid's far edge. */
  .column {
    grid-column: 2 / 3;
    grid-row: 2 / 3;
    bottom: 1rem;
    inset-inline-end: 2px;
  }

  /* The top bar's bottom edge, as wide as the card below it. The bar's bottom padding keeps its buttons above it. */
  .moulding {
    grid-column: 3;
    grid-row: 1;
    align-self: end;
    margin: 0 1rem 0.375rem 0;
    pointer-events: none;
  }

  /* Rows set by hand: the moulding shares row 1, so auto placement would push the bar down. The bottom padding is the
     moulding's height and margin, so the buttons and their focus rings stay above it. */
  .top {
    grid-row: 1;
    grid-column: 1 / -1;
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0 1rem 1rem;
    /* The window has no title bar (main/index.ts): this bar moves it, and a double click maximizes. Windows draws its own
       minimize, maximize and close buttons over the right end, so the bar stops before them. */
    padding-right: calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 1rem);
    -webkit-app-region: drag;
  }

  /* Else a click on them would move the window. */
  .top :is(button, input) {
    -webkit-app-region: no-drag;
  }

  /* A dialog or a popover's backdrop covers the bar, but the drag area still wins over it: a click there must close
     them, not move the window. */
  :global(body:has(dialog:modal, .np-Backdrop)) .top {
    -webkit-app-region: no-drag;
  }

  /* Wide enough that Today starts above the card. */
  .brand {
    width: 16.75rem;
    line-height: 1.2;
    font-family: var(--font-family-display);
    font-size-adjust: none;
    font-size: 1.125rem;
    font-weight: 600;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--on-surface);
  }

  .top .pill-btn {
    margin-right: 0.5rem;
  }

  .logo {
    display: flex;
    align-items: center;
    gap: 0.625rem;
    min-width: max-content;
    color: light-dark(#7a4f27, var(--ink));
    white-space: nowrap;
  }

  .logo svg {
    width: 2.125rem;
    height: 2.125rem;
  }

  /* After the back button, so the box still starts above the card, like Google. */
  .search-title {
    width: 13.5rem;
    margin: 0;
    font-weight: 400;
  }

  .search {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    max-width: 40rem;
    /* As tall as Today: a taller box runs over the moulding under the bar. */
    height: 2.5rem;
    padding: 0 0.25rem 0 1rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }

  .search > svg {
    flex: none;
    width: 1.5rem;
    height: 1.5rem;
    fill: var(--on-surface-variant);
  }

  .search input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 1rem;
    outline: none;
  }

  /* The box has no outline of its own, so the pill shows focus. */
  .search:focus-within {
    outline: 2px solid var(--accent);
  }

  /* Cuts the title and its rules in a narrow window, so they never run over the view buttons. */
  .title {
    flex: 1;
    margin: 0 0 0 0.75rem;
    /* Room for the first title rule's diamond, which sticks out 3px to the left and would be clipped. */
    padding-left: 3px;
    font-size: 1.25rem;
    line-height: 1.75rem;
    overflow: hidden;
  }

  /* With little room the rules get shorter first (down to their diamonds). The period keeps its width, and is cut
     only when it is wider than the whole title. */
  .title .pz-title-rule {
    flex-shrink: 1;
  }

  .title > span:not(.pz-title-rule) {
    flex-shrink: 0;
    max-width: 100%;
  }

  /* Never squeezed: Cinzel labels are wide, and a cut view button is unusable. */
  .views {
    flex: none;
    display: flex;
    margin-right: 0.5rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    overflow: hidden;
  }

  .view-btn {
    height: 2.375rem;
    padding: 0 0.875rem;
    border: 0;
    background: transparent;
    color: var(--on-surface-variant);
    cursor: pointer;
  }

  .view-btn:hover {
    background: var(--hover);
    color: var(--on-surface);
  }

  /* Active: the accent wash with a full outline, never a bar on one side. */
  .view-btn[aria-pressed='true'] {
    background: var(--accent-wash);
    color: var(--accent-ink);
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--accent) 45%, var(--accent-wash));
  }

  /* Leave room for the full logo and the native window buttons at the minimum width. */
  @media (max-width: 58rem) {
    .logo {
      width: auto;
      gap: 0.375rem;
      font-size: 0.875rem;
    }

    .logo svg {
      width: 1.5rem;
      height: 1.5rem;
    }

    .view-btn {
      padding-inline: 0.5rem;
    }
  }

  @media (max-width: 51rem) {
    .top {
      gap: 0.125rem;
    }

    .top .pill-btn {
      margin-right: 0;
      padding-inline: 0.625rem;
    }

    .views {
      margin-right: 0;
    }

    .view-btn {
      padding-inline: 0.375rem;
    }

    .search-title {
      display: none;
    }
  }

  /* At the smallest Windows size only a piece of the title rule would fit. Keep the live heading for screen readers. */
  @media (max-width: 47rem) {
    .title {
      clip-path: inset(50%);
    }
  }

  .sidebar {
    display: grid;
    grid-template-rows: minmax(0, 1fr) auto;
    min-width: 0;
  }

  .card {
    display: flex;
    flex-direction: column;
    grid-row: 2;
    grid-column: 3;
    margin: 0 1rem 1rem 0;
    min-height: 0;
    overflow: hidden;
  }

  .note-bar {
    padding: 0.75rem 1.5rem;
    background: var(--surface-high);
  }

  .note-bar:empty {
    display: none;
  }

  .empty {
    margin: 4rem 0 1rem;
    font-size: 1.375rem;
    text-align: center;
  }

  .list-note {
    margin: 1rem 1.5rem 0;
    color: var(--on-surface-variant);
  }

  /* Bottom center, like Google. */
  .toast {
    position: fixed;
    inset: auto auto 1.5rem 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 1.5rem;
    min-width: 18rem;
    max-width: min(40rem, calc(100vw - 2rem));
    margin: 0;
    padding: 0.5rem 0.5rem 0.5rem 1rem;
    overflow: visible;
    color: var(--on-surface);
    box-shadow: var(--shadow-float);
  }

  .toast span {
    flex: 1;
  }

  .toast-btn {
    height: 2.25rem;
    padding: 0 0.75rem;
    border: 0;
    border-radius: var(--radius);
    background: transparent;
    color: var(--accent-ink);
    cursor: pointer;
  }

  .toast-btn:hover {
    background: var(--hover);
  }

  .close {
    display: grid;
    place-items: center;
    width: 2.25rem;
    padding: 0;
    margin-left: -1rem;
    color: var(--on-surface-variant);
  }

  .close svg {
    width: 1.25rem;
    height: 1.25rem;
    fill: currentColor;
  }

  /* The sizes and colors of Only Whispers' toast (Toast.tsx), which uses the same Palazzo tokens. Slides in from the
     right like it. */
  .update-card {
    position: fixed;
    inset: auto 1.25rem 1.25rem auto;
    display: block;
    width: 18.75rem;
    margin: 0;
    padding: 0.625rem 0.5rem 0.625rem 0.75rem;
    overflow: visible;
    color: var(--on-surface);
    line-height: 1.375;
    box-shadow: var(--shadow-float);
    animation: update-enter 300ms ease-out;
  }

  .update-card.above-toast {
    bottom: 6rem;
  }

  .update-title {
    margin: 0;
    font-size: 13.5px;
  }

  .update-text {
    margin: 0.125rem 0 0;
    color: var(--on-surface-variant);
    font-size: 12px;
  }

  /* Only Whispers' small toast button, not the app's big pill. */
  .update-btn {
    margin-top: 0.5rem;
    padding: 0.25rem 0.625rem;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--stone-1);
    color: var(--on-surface);
    font-family: var(--font-family-display);
    font-size-adjust: none;
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.12em;
    text-transform: uppercase;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 0.15s;
  }

  .update-btn:hover {
    background: var(--stone-3);
  }

  /* A round X on the top left corner, like Only Whispers. It grows in on hover, and on focus for the keyboard. */
  .update-close {
    position: absolute;
    top: -0.5rem;
    left: -0.5rem;
    display: grid;
    place-items: center;
    width: 1.5rem;
    height: 1.5rem;
    padding: 0;
    border: 1px solid var(--line);
    border-radius: 50%;
    background: var(--stone-2);
    color: var(--on-surface-variant);
    box-shadow: var(--shadow-float);
    cursor: pointer;
    opacity: 0;
    transform: scale(0.75);
    transition:
      opacity 0.15s,
      transform 0.15s,
      background-color 0.15s,
      color 0.15s;
  }

  .update-card:hover .update-close,
  .update-card:focus-within .update-close {
    opacity: 1;
    transform: none;
  }

  .update-close:hover {
    background: var(--stone-3);
    color: var(--on-surface);
  }

  .update-close svg {
    width: 0.75rem;
    height: 0.75rem;
    fill: currentColor;
  }

  @keyframes update-enter {
    from {
      opacity: 0;
      transform: translateX(1rem) scale(0.98);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .update-card {
      animation: none;
    }

    .update-close {
      transform: none;
    }
  }

  @media (forced-colors: active) {
    .views,
    .search,
    .note-bar,
    .toast,
    .update-card,
    .update-btn {
      border: 1px solid CanvasText;
    }

    /* The pressed view is a background, which forced colors remove. */
    .view-btn[aria-pressed='true'] {
      forced-color-adjust: none;
      background: Highlight;
      color: HighlightText;
    }
  }
</style>
