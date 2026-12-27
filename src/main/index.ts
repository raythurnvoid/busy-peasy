import { app, BrowserWindow, dialog, Menu, nativeTheme, safeStorage } from 'electron'
import { join } from 'node:path'
// Unpacked: an outside Node runs it, and it cannot read inside app.asar.
import cli from '../../resources/busy-peasy.mjs?asset&asarUnpack'
import icon from '../../resources/icon.png?asset'
import type { Api, CalendarEvent } from '../shared/api'
import type { ApprovalAnswer, ApprovalRequest } from '../shared/approval'
import { readAgentAccess, startAgent } from './agent'
import { createApi } from './api'
import { getAccount, listAccounts, listSessions } from './db/accounts'
import { openDb } from './db/db'
import { getEvent, listProgramEvents } from './db/events'
import { getSettings } from './db/settings'
import { syncGoogle } from './google-session'
import { DesktopLogins } from './desktop-logins'
import {
  askApproval,
  askingUser,
  askPage,
  notifyDataChanged,
  registerApi,
  trackWrite,
  writesDone
} from './ipc'
import {
  removeUnusedPartitions,
  restoreOutlookSessionCookies,
  saveOutlookSessionCookies,
  syncOutlook
} from './outlook-session'
import { startReminders } from './reminders'
import { appUrl, handleAppProtocol, hardenApp, registerAppScheme } from './security'
import { installSkill } from './skill'
import { handleSignInNotices, showSignInNotice } from './sign-in-notice'
import { createSyncScheduler, type SyncScheduler } from './sync/scheduler'
import { cause, log, logTo, trace } from './log'
import { createTray, enableStartAtLoginOnce, HIDDEN_ARG } from './tray'
import { checkForUpdates, downloadedUpdate, installUpdate, startUpdates } from './updater'

const APP_ID = 'bonobo-senate.busypeasy'
const POLL_INTERVAL = 2 * 60_000
// Focusing the window syncs, but not more often than this.
const FOCUS_SYNC_GAP = 30_000
const devUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']

let mainWindow: BrowserWindow | null = null

let scheduler: SyncScheduler
let api: Api
// Starts after the tray, which first reads the saved access itself.
let agent: ReturnType<typeof startAgent> | undefined
let lastFocusSync = 0
let quitting = false
let flushed = false
// Set by the tray's restart item or the page's update card: this quit installs the downloaded update and starts the
// app again.
let restartToUpdate = false

// Same as --stone-1 in renderer/src/styles/palazzo-core.css (the shell), so the window never shows white before the
// page paints.
const background = (): string => (nativeTheme.shouldUseDarkColors ? '#1c150f' : '#f6efe3')
// The Windows buttons over the page's top bar. Clear, so the page shows under them. The symbols use --ink-muted, like
// the bar's own icons. 48 px: the height of the bar's row without its bottom padding (App.svelte .top), so they line up.
const titleBarOverlay = (): Electron.TitleBarOverlayOptions => ({
  color: '#00000000',
  symbolColor: nativeTheme.shouldUseDarkColors ? '#b39e86' : '#76624f',
  height: 48
})

function createMainWindow(show: boolean): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    show: false,
    // No title bar: the page's top bar moves the window (App.svelte), like Only Whispers. Windows still draws its own
    // minimize, maximize and close buttons, so the snap layouts menu on the maximize button still works.
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlay(),
    autoHideMenuBar: true,
    backgroundColor: background(),
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: !app.isPackaged
    }
  })
  if (show) mainWindow.on('ready-to-show', () => mainWindow?.show())
  // Closing hides to the tray: syncing and reminders must keep running.
  mainWindow.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    mainWindow?.hide()
  })
  mainWindow.on('closed', () => (mainWindow = null))
  mainWindow.on('focus', () => {
    if (Date.now() - lastFocusSync < FOCUS_SYNC_GAP) return
    lastFocusSync = Date.now()
    void scheduler.syncNow()
  })
  void mainWindow.loadURL(appUrl(devUrl))
}

async function flush(): Promise<void> {
  const deadline = Date.now() + 10_000
  const window = mainWindow
  if (window) {
    const closed = new Promise<void>((r) => window.once('closed', () => r()))
    window.close()
    await Promise.race([closed, new Promise<void>((r) => setTimeout(r, deadline - Date.now()))])
    if (!window.isDestroyed()) window.destroy()
  }
  await writesDone(Math.max(0, deadline - Date.now()))
}

function showMainWindow(): void {
  // While quitting, a tray Open, a toast click or a second app start makes no new window.
  if (quitting) return
  if (!mainWindow) return createMainWindow(true)
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

// A click on a reminder's text. The page goes to the event's day and opens its popover.
function showEvent(event: CalendarEvent | null): void {
  showMainWindow()
  if (event) mainWindow?.webContents.send('show-event', event)
}

// show: agent.ts asks for it only for an agent with Full access. Not with Read only: a popover in a window that takes
// focus would get the user's next Delete key. The rest works in the hidden window too.
function agentCommand(name: string, args: Record<string, unknown>, show?: boolean): Promise<unknown> {
  if (!mainWindow) return Promise.reject(new Error('Busy Peasy is quitting.'))
  if (show) showMainWindow()
  return askPage(mainWindow.webContents, name, args)
}

// A trusted key press, so native behavior works too: Escape closes a dialog, Enter submits a form.
async function pressKey(key: string): Promise<void> {
  if (!mainWindow) throw new Error('Busy Peasy is quitting.')
  const parts = key.split('+')
  const keyCode = parts.pop()!
  const modifiers = parts.map((m) => m.toLowerCase()) as Electron.KeyboardInputEvent['modifiers']
  const contents = mainWindow.webContents
  contents.sendInputEvent({ type: 'keyDown', keyCode, modifiers })
  // A letter also types into a focused field, but not with Ctrl or Alt: Control+a must select, not type "a".
  if (keyCode.length === 1 && !modifiers?.some((m) => m !== 'shift')) contents.sendInputEvent({ type: 'char', keyCode, modifiers })
  contents.sendInputEvent({ type: 'keyUp', keyCode, modifiers })
}

// stayHidden: also while the window is in the tray. A JPEG at most 1280 px wide: a full-size PNG is over 1 MB, too much
// for an agent.
async function screenshot(): Promise<string> {
  if (!mainWindow) throw new Error('Busy Peasy is quitting.')
  const image = await mainWindow.webContents.capturePage(undefined, { stayHidden: true })
  return image.resize({ width: Math.min(1280, image.getSize().width) }).toJPEG(80).toString('base64')
}

// A new agent asks for access: a prompt in the page (AgentApproval.svelte). Agents cannot answer it: agent.ts refuses
// their page input while it is open, the prompt takes only the user's own input, and ipc.ts checks the answer. The
// window comes up without the focus (a minimized one stays minimized: restore() would take the focus) and flashes, so
// keys the user types elsewhere stay there. Hiding the window leaves the prompt open: the user sees it again with the
// window.
async function askToAllowAgent(request: Omit<ApprovalRequest, 'id'>, signal: AbortSignal): Promise<ApprovalAnswer> {
  const window = mainWindow
  if (!window || quitting) return null
  if (!window.isVisible()) window.showInactive()
  if (!window.isFocused()) {
    window.flashFrame(true)
    window.once('focus', () => window.flashFrame(false))
  }
  return askApproval(window.webContents, request, signal)
}

// Chromium shows the page to Windows UI Automation only for screen readers it knows, so other UIA tools (agents, test
// tools) see an empty window. Never turned off here: a screen reader may need it. It costs some speed, so only with
// agent access.
function exposeToUiAutomation(): void {
  if (agent?.access() !== 'off') app.setAccessibilitySupportEnabled(true)
}

// With these switches any program on this PC could restart the installed app and take it over, Outlook sign-in included.
// Removed here, before Chromium starts its DevTools server. Dev runs keep them for Playwright and Playwriter.
if (app.isPackaged) for (const name of ['remote-debugging-port', 'remote-debugging-pipe']) app.commandLine.removeSwitch(name)
registerAppScheme()
app.enableSandbox()
// Dev runs keep their own data (DB, Outlook cookies) apart from the installed app.
if (!app.isPackaged) app.setPath('userData', app.getPath('userData') + '-dev')
if (app.isPackaged) Menu.setApplicationMenu(null)

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // The agent CLI starts the app with --hidden when it finds no agent API: that must not bring up the window.
  app.on('second-instance', (_, argv) => !argv.includes(HIDDEN_ARG) && showMainWindow())

  // Only watches. Electron still shows its own error dialog.
  process.on('uncaughtExceptionMonitor', (error) => {
    log(`App ${app.getVersion()} error: ${trace(error)}`)
  })
  // With this listener Electron no longer prints the error itself.
  process.on('unhandledRejection', (error) => {
    console.error(error)
    log(`App ${app.getVersion()} error in the background: ${trace(error)}`)
  })

  void app.whenReady().then(async () => {
    logTo(join(app.getPath('userData'), 'busy-peasy.log'))
    log('App started ' + app.getVersion())
    // Dev runs get their own id, so a click on a dev toast never goes to the installed app.
    if (process.platform === 'win32') app.setAppUserModelId(app.isPackaged ? APP_ID : APP_ID + '.dev')
    hardenApp(devUrl)
    handleAppProtocol()
    const db = openDb(join(app.getPath('userData'), 'busy-peasy.db'))
    // Before any window opens, so every window starts in the saved theme.
    nativeTheme.themeSource = getSettings(db).theme
    await removeUnusedPartitions(listSessions(db))
    for (const partition of listSessions(db)) await restoreOutlookSessionCookies(partition)
    app.on('before-quit', () => {
      for (const partition of listSessions(db)) void saveOutlookSessionCookies(partition)
    })
    enableStartAtLoginOnce(listAccounts(db).length === 0)
    const reminders = startReminders(db, devUrl)
    // The tray item and the page's update card.
    const restartAndUpdate = (): void => {
      restartToUpdate = true
      app.quit()
    }
    const signInAgain = (accountId: number): void => {
      if (quitting) return
      showMainWindow()
      const account = getAccount(db, accountId)
      if (account?.status === 'needs-sign-in')
        void api.startSignIn(account.provider, account.id, 'outside')
    }
    const tray = createTray({
      open: showMainWindow,
      signIn: signInAgain,
      syncNow: () => void scheduler.syncNow(),
      update: restartAndUpdate,
      agentAccess: () => agent?.access() ?? readAgentAccess(app.getPath('userData')),
      setAgentAccess: (access) => {
        agent?.setAccess(access)
        exposeToUiAutomation()
      },
      agents: () => agent?.agents() ?? [],
      googleLogin: (id) => void login.showLink(id).catch(() => {
        dialog.showErrorBox('Busy Peasy', 'Could not open the Google sign-in. Check the request and try again.')
      }),
      setAgentLevel: (id, level) => agent?.setAgentLevel(id, level),
      removeAgent: (id) => agent?.removeAgent(id),
      quit: () => app.quit()
    })
    // Also at start and at every poll: a sync run where every account is signed out sends no notify.
    const showSignedOut = (): void => tray.showSignedOut(listAccounts(db).filter((a) => a.status === 'needs-sign-in'))
    showSignedOut()
    startUpdates((version) => {
      tray.showUpdate(version)
      mainWindow?.webContents.send('update-ready', version)
    })
    scheduler = createSyncScheduler({
      db,
      now: Date.now,
      notify: (change) => {
        notifyDataChanged(change)
        // New or moved events can be due now.
        if (change.events) reminders.check()
        if (change.accounts) showSignedOut()
      },
      syncAccount: (account) =>
        account.provider === 'outlook' ? syncOutlook(db, account) : syncGoogle(db, account),
      // Missing a meeting is worse than a popup: the first time, bring the app up and say so. Repeats are only a toast.
      onNeedsSignIn: (account, first) => {
        if (first) showMainWindow()
        showSignInNotice(account)
      }
    })
    const login = new DesktopLogins(db, scheduler)
    api = createApi(
      db,
      scheduler,
      reminders,
      (googleId) => {
        if (googleId !== undefined) login.removed(googleId)
        showSignedOut()
      },
      showEvent,
      {
        version: downloadedUpdate,
        check: checkForUpdates,
        install: restartAndUpdate
      },
      () => mainWindow!
    )
    registerApi(api, devUrl)
    agent = startAgent({
      api,
      login,
      dir: app.getPath('userData'),
      cli,
      version: app.getVersion(),
      getEvent: (eventId) => getEvent(db, eventId),
      programEvents: (range) => listProgramEvents(db, range),
      command: agentCommand,
      press: pressKey,
      screenshot,
      track: trackWrite,
      encrypt: (text) => safeStorage.encryptStringAsync(text),
      decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
      ask: askToAllowAgent,
      askingUser,
      agentsChanged: () => tray.showAgents()
    })
    exposeToUiAutomation()
    app.on('quit', () => {
      login.cancel(undefined, 'the app stopped')
      agent?.stop()
      log('App stopped ' + app.getVersion())
    })
    // Not in dev runs: their CLI is the repo copy, and the installed app owns the skill.
    if (app.isPackaged) {
      try {
        installSkill(app.getPath('home'), cli)
      } catch (error) {
        log('Agent skill not written: ' + cause(error))
      }
    }
    reminders.check()
    createMainWindow(!process.argv.includes(HIDDEN_ARG))
    // Windows can launch the app from a notification. Wait for the main window to load.
    mainWindow?.webContents.once('did-finish-load', () => {
      handleSignInNotices(() => listAccounts(db), signInAgain, showMainWindow)
    })
    lastFocusSync = Date.now()
    void scheduler.syncNow()
    setInterval(() => {
      showSignedOut()
      void scheduler.syncNow()
    }, POLL_INTERVAL)

    app.on('activate', showMainWindow)
    // The main window lives for days in the tray, and Windows can switch light/dark meanwhile.
    nativeTheme.on('updated', () => {
      mainWindow?.setBackgroundColor(background())
      mainWindow?.setTitleBarOverlay(titleBarOverlay())
    })
  })

  // Quit closes the page first, so it sends a delete or "No" still in its Undo time, and waits for it (10 s at most).
  app.on('before-quit', (event) => {
    if (flushed) return
    event.preventDefault()
    if (quitting) return
    quitting = true
    void api?.cancelSignIn()
    // Also on a failed flush: else quitting stays true and every later Quit is ignored.
    const done = (): void => {
      flushed = true
      // After the flush: the installer kills the app soon after it starts. A plain Quit with a downloaded update
      // installs it too, on 'quit', but does not start the app again. If the install fails, this still quits.
      if (restartToUpdate) installUpdate()
      app.quit()
    }
    void flush().then(done, done)
  })

  // The app lives in the tray; it quits only from the tray menu.
  app.on('window-all-closed', () => {})
}
