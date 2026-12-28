import { clipboard, nativeTheme, type BrowserWindow } from 'electron'
import type { Api, CalendarEvent, EventRef, SignIn } from '../shared/api'
import { SNOOZE_CHOICES } from '../shared/reminders'
import { EVENT_MINUTES, MAX_ZONE_LABEL, WEEK_STARTS } from '../shared/settings'
import { isZone } from '../shared/zones'
import { calendarApi, check, cleanReminders, validEvent } from './calendar-api'
import {
  deleteAccount,
  findAccount,
  getAccount,
  listAccounts,
  listCalendars,
  takeOutlookSession,
  upsertAccount
} from './db/accounts'
import type { Db } from './db/db'
import { getEvent, getEventDetails, listEventsInRange, listPeople, searchEvents } from './db/events'
import { getSettings, saveSettings } from './db/settings'
import { getSeries } from './event-writes'
import { addGoogle, forgetGoogle, withGoogle } from './google-session'
import { askApproval, notifyDataChanged, notifySignIn, trackWrite } from './ipc'
import {
  offerPassword,
  forgetOutlookSession,
  newOutlookPartition,
  readOutlookPassword,
  showOutlookWindow,
  signInOutlook,
  withOutlook
} from './outlook-session'
import type { ReminderScheduler } from './reminders'
import { openExternal } from './security'
import { cause, emailMatch, firstSyncs, log, loginId } from './log'
import { checkSignInEmail, signInFailure } from './sign-in'
import type { SyncScheduler } from './sync/scheduler'

// Schedule reads from its start day to the end of the synced dates at once. The sync window (WINDOW_PAST and
// WINDOW_FUTURE in providers/google/sync.ts and providers/outlook/sync.ts: 60 days back, 365 ahead) bounds the rows;
// the rest is room for a DST hour. Change it with them, and WINDOW_MS in event-writes.ts.
const MAX_RANGE = 430 * 24 * 3600_000
// Characters. Search runs on Enter only.
const MAX_SEARCH = 200
// Like Google.
const MAX_RESULTS = 200
const ALL = { accounts: true, calendars: true, events: true, reminders: false, settings: false }
// Dismiss all: one window's list. Far more than a window shows.
const MAX_DISMISS = 100

// onAccountRemoved: the tray drops the account's sign-in item; no sync runs to tell it. showEvent: brings up the main
// window, on the event if it still exists. update: the downloaded update (updater.ts), and the tray's restart to
// install it.
export function createApi(
  db: Db,
  scheduler: SyncScheduler,
  reminders: ReminderScheduler,
  onAccountRemoved: (googleId?: number) => void,
  showEvent: (event: CalendarEvent | null) => void,
  update: { version(): string | null; check: Api['checkForUpdates']; install(): void },
  main: () => BrowserWindow
): Api<number | EventRef> {
  let active: { target: NonNullable<SignIn>; controller: AbortController } | null = null
  const removingGoogle = new Map<number, Promise<void>>()

  function cancelSignIn(why = 'by the user'): void {
    if (!active) return
    const previous = active
    active = null
    previous.controller.abort(new DOMException(why, 'AbortError'))
    notifySignIn(main().webContents, null)
  }

  async function connect(target: NonNullable<SignIn>, signal: AbortSignal): Promise<void> {
    const { provider, accountId } = target
    const login = loginId()
    const note = (text: string): void => log(`Login ${login}: ${text}`)
    const window = main()
    let trial: string | undefined
    try {
      if (provider === 'google' && removingGoogle.size) {
        await Promise.all(removingGoogle.values())
        signal.throwIfAborted()
      }
      const account = accountId === undefined ? null : getAccount(db, accountId)
      if (accountId !== undefined && account?.provider !== provider) {
        note(`refused: account #${accountId} is gone`)
        return cancelSignIn()
      }
      note(
        `started in the app window, ${provider === 'google' ? 'Google' : 'Microsoft'}, ${account ? `account #${account.id} ${account.email}` : 'new account'}`
      )
      if (provider === 'google') {
        await addGoogle(db, signal, account?.email, login)
      } else {
        // Detach only a signed-out session. Every later try, even after a crash, gets a clean one.
        if (account?.status === 'needs-sign-in' && account.session) {
          takeOutlookSession(db, account.id)
          trial = account.session
        } else trial = newOutlookPartition()
        const saved = account?.secret ? await readOutlookPassword(account.secret) : undefined
        const { email, password } = await signInOutlook(trial, window, signal, saved)
        signal.throwIfAborted()
        note(`Microsoft gave a token for ${email}${emailMatch(email, account?.email)}`)
        checkSignInEmail(account?.email, email)
        const old = findAccount(db, 'outlook', email)?.session
        const id = upsertAccount(db, 'outlook', email, null, Date.now(), trial)
        note(`saved account #${id} ${email}`)
        firstSyncs.set(id, login)
        const partition = trial
        trial = undefined
        if (old && old !== partition) trackWrite(forgetOutlookSession(old))
        if (password && password.password !== saved?.password) {
          void offerPassword(db, id, partition, password, (current) =>
            askApproval(window.webContents, { kind: 'password', provider, email }, current)
          ).catch(() => {})
        }
      }
      if (signal.aborted) return
      active = null
      notifySignIn(window.webContents, null)
      notifyDataChanged(ALL)
      void scheduler.syncNow()
    } catch (error) {
      if (signal.aborted) return note('cancelled: ' + cause(signal.reason))
      if (error instanceof Error && error.name === 'AbortError') {
        note('cancelled: ' + cause(error))
        return cancelSignIn()
      }
      target.error = signInFailure(provider === 'google' ? 'Google' : 'Microsoft', error, login)
      notifySignIn(window.webContents, target)
    } finally {
      if (provider === 'google' && !signal.aborted) {
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
        // Windows flashes the taskbar when it refuses focus. isFocused() can still be true.
        if (process.platform !== 'win32' && !window.isFocused()) {
          window.flashFrame(true)
          window.once('focus', () => window.flashFrame(false))
        }
      }
      if (trial) await forgetOutlookSession(trial)
    }
  }

  const sessions = { db, withGoogle, withOutlook }
  return {
    ...calendarApi(sessions, scheduler, reminders, notifyDataChanged),
    listAccounts: async () => listAccounts(db),
    listCalendars: async () => listCalendars(db),
    listEvents: async (range) => {
      check(Number.isSafeInteger(range?.start) && Number.isSafeInteger(range?.end))
      check(range.end > range.start && range.end - range.start <= MAX_RANGE)
      return listEventsInRange(db, range)
    },
    searchEvents: async (text) => {
      check(typeof text === 'string' && text.length <= MAX_SEARCH && text.trim() !== '')
      return searchEvents(db, text, Date.now(), MAX_RESULTS)
    },
    getEventDetails: async (eventId) => {
      check(validEvent(eventId))
      return getEventDetails(db, eventId)
    },
    getSeries: async (eventId) => {
      check(validEvent(eventId))
      return getSeries(sessions, eventId)
    },
    listPeople: async (accountId) => {
      check(Number.isSafeInteger(accountId))
      const account = getAccount(db, accountId)
      check(account !== null)
      return listPeople(db, accountId, account!.email)
    },
    startSignIn: async (provider, accountId, from) => {
      check(provider === 'google' || provider === 'outlook')
      if (from === 'agent' && active && !active.target.error)
        throw new Error('The user is signing in. Try again later.')
      if (accountId !== undefined) {
        check(Number.isSafeInteger(accountId))
        if (getAccount(db, accountId)?.provider !== provider) return
      }
      const target = { provider, accountId, reveal: from === 'outside' }
      const controller = new AbortController()
      const previous = active
      active = { target, controller }
      previous?.controller.abort(new DOMException('replaced by a newer login', 'AbortError'))
      notifySignIn(main().webContents, target)
      trackWrite(connect(target, controller.signal))
    },
    cancelSignIn: async () => cancelSignIn(),
    questionOpen: async (open) => showOutlookWindow(main(), open),
    removeAccount: async (accountId) => {
      check(Number.isSafeInteger(accountId))
      const row = getAccount(db, accountId)
      if (!row) return false
      const { provider, email } = row
      const current = (): boolean =>
        !removingGoogle.has(accountId) && findAccount(db, provider, email)?.id === accountId
      if (!(await askApproval(main().webContents, { kind: 'remove', provider, email }, current)))
        return false
      const account = getAccount(db, accountId)
      if (
        account?.email !== email ||
        account.provider !== provider ||
        removingGoogle.has(accountId)
      )
        return false
      const target = active?.target
      if (
        target?.provider === provider &&
        (target.accountId === accountId || target.accountId === undefined)
      )
        cancelSignIn('an account was removed')
      if (provider === 'google') {
        const removal = forgetGoogle(accountId, account.secret)
        removingGoogle.set(accountId, removal)
        await removal
        removingGoogle.delete(accountId)
      }
      deleteAccount(db, accountId)
      log(`Account #${accountId} ${email}: removed in the app`)
      onAccountRemoved(provider === 'google' ? accountId : undefined)
      notifyDataChanged(ALL)
      if (account.session) trackWrite(forgetOutlookSession(account.session))
      return true
    },
    syncNow: () => scheduler.syncNow(),
    openLink: async (url) => {
      check(typeof url === 'string')
      openExternal(url)
    },
    copyText: async (text) => {
      // A meeting link: a long string is not one.
      check(typeof text === 'string' && text.length <= 2000)
      clipboard.writeText(text)
    },
    listReminders: async () => reminders.list(),
    answerReminder: async (eventId, action, fireAt, snooze) => {
      check(Number.isSafeInteger(eventId) && (action === 'join' || action === 'snooze' || action === 'dismiss'))
      check(Number.isSafeInteger(fireAt))
      check(snooze === undefined || (action === 'snooze' && SNOOZE_CHOICES.includes(snooze)))
      reminders.answer(eventId, action, fireAt, snooze)
    },
    dismissReminders: async (shown) => {
      check(Array.isArray(shown) && shown.length <= MAX_DISMISS)
      const clean = shown.map((r) => {
        check(typeof r === 'object' && r !== null && Number.isSafeInteger(r.eventId) && Number.isSafeInteger(r.fireAt))
        return { eventId: r.eventId, fireAt: r.fireAt }
      })
      reminders.dismiss(clean)
    },
    showEvent: async (eventId) => {
      check(Number.isSafeInteger(eventId))
      showEvent(getEvent(db, eventId))
    },
    getSettings: async () => getSettings(db),
    saveSettings: async (settings) => {
      check(typeof settings === 'object' && settings !== null)
      const { hour12, weekStart, showWeekends, eventMinutes, showDeclined, theme, secondaryTimeZone, secondaryTimeZoneLabel } = settings
      check(hour12 === null || typeof hour12 === 'boolean')
      check(weekStart === null || WEEK_STARTS.includes(weekStart))
      check(typeof showWeekends === 'boolean' && typeof showDeclined === 'boolean')
      check(EVENT_MINUTES.includes(eventMinutes))
      check(theme === 'system' || theme === 'light' || theme === 'dark')
      check(secondaryTimeZone === null || isZone(secondaryTimeZone))
      check(typeof secondaryTimeZoneLabel === 'string' && secondaryTimeZoneLabel.length <= MAX_ZONE_LABEL)
      const meetingReminders = cleanReminders(settings.meetingReminders)
      const eventReminders = cleanReminders(settings.eventReminders)
      const allDayReminders = cleanReminders(settings.allDayReminders, true)
      saveSettings(db, {
        meetingReminders,
        eventReminders,
        allDayReminders,
        hour12,
        weekStart,
        showWeekends,
        eventMinutes,
        showDeclined,
        theme,
        secondaryTimeZone,
        secondaryTimeZoneLabel
      })
      // Every window follows at once, reminder windows too.
      nativeTheme.themeSource = theme
      notifyDataChanged({ accounts: false, calendars: false, events: true, reminders: false, settings: true })
      reminders.check()
    },
    getUpdate: async () => update.version(),
    checkForUpdates: () => update.check(),
    installUpdate: async () => {
      // With nothing downloaded, the restart would only quit the app.
      check(update.version() !== null)
      update.install()
    }
  }
}
