import { app, dialog } from 'electron'
import * as updates from 'electron-updater'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { UpdateCheck } from '../shared/api'
import { append, cause, log } from './log'
import { WindowsUpdater } from './windows-updater'

const autoUpdater = process.platform === 'win32' ? new WindowsUpdater() : updates.autoUpdater

// Updates come from this repo's GitHub releases: the "publish" block in electron-builder.yml, which the build writes
// into app-update.yml. Dev runs have no app-update.yml, so only the installed app checks.
const STARTUP_DELAY = 3000
const CHECK_INTERVAL = 4 * 60 * 60_000

// The version downloaded and waiting to install. The page asks for it when it opens (Api.getUpdate).
let downloaded: string | null = null
let checking: Promise<UpdateCheck> | null = null

// Downloads in the background (autoDownload) and installs on the next quit (autoInstallOnAppQuit), both on by default.
// onDownloaded lets the tray and the page offer a restart now.
export function startUpdates(onDownloaded: (version: string) => void): void {
  if (!app.isPackaged) return
  // What the updater did in this app run, so a check that fails is not silent (updater.log in the userData folder).
  const logFile = join(app.getPath('userData'), 'updater.log')
  const write =
    (level: string) =>
    (message: unknown): void =>
      append(logFile, `${new Date().toISOString()} ${level} ${String(message)}`)
  try {
    writeFileSync(logFile, '')
  } catch {
    // Ignore.
  }
  // No debug: it dumps whole block maps.
  autoUpdater.logger = { info: write('info'), warn: write('warn'), error: write('error') }
  autoUpdater.on('update-downloaded', (info) => {
    downloaded = info.version
    log(`Update ${info.version}: downloaded, waits for the next quit`)
    onDownloaded(info.version)
  })
  // Offline or no release yet: the next check tries again. Without a listener, an 'error' event throws.
  autoUpdater.on('error', () => {})
  setTimeout(checkForUpdates, STARTUP_DELAY)
  setInterval(checkForUpdates, CHECK_INTERVAL)
}

export function downloadedUpdate(): string | null {
  return downloaded
}

export async function checkForUpdates(): Promise<UpdateCheck> {
  const currentVersion = app.getVersion()
  if (!app.isPackaged) return { status: 'dev', currentVersion }
  // A new download may clear the waiting installer. Keep it until restart, even offline.
  if (downloaded) return { status: 'ready', currentVersion, updateVersion: downloaded }
  // Share the download too. Electron's check promise ends when the download starts.
  if (checking) return checking
  checking = autoUpdater
    .checkForUpdates()
    .then(async (result): Promise<UpdateCheck> => {
      if (!result) return { status: 'error', currentVersion }
      if (!result.isUpdateAvailable) {
        log(`Update check: ${currentVersion} is the latest`)
        return { status: 'current', currentVersion }
      }
      log(`Update ${result.updateInfo.version}: found, downloading`)
      await result.downloadPromise
      return downloaded
        ? { status: 'ready', currentVersion, updateVersion: downloaded }
        : { status: 'error', currentVersion }
    })
    .catch((error): UpdateCheck => {
      log(`Update check or download failed: ${cause(error)}. Next try in four hours`)
      return { status: 'error', currentVersion }
    })
    .finally(() => {
      checking = null
    })
  return checking
}

// Call only after the quit flush: the installer kills the app about 3 s after it starts.
// Silent, so no installer wizard shows, then the app starts again.
export function installUpdate(): void {
  // On Windows a refused launch emits an error before quitAndInstall returns.
  const failed = (error: unknown): void => {
    log(`Update ${downloaded}: the installer did not start: ${cause(error)}`)
    dialog.showErrorBox(
      'Busy Peasy',
      'Busy Peasy could not start the update. Open the app again and check for updates.'
    )
  }
  log(`Update ${downloaded}: starting the installer`)
  autoUpdater.once('error', failed)
  try {
    autoUpdater.quitAndInstall(true, true)
  } finally {
    autoUpdater.off('error', failed)
  }
}
