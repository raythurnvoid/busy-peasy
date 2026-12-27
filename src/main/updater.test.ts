import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchLog } from './log-lines'

const { app, updater, dialog } = vi.hoisted(() => ({
  app: { isPackaged: true, getVersion: () => '1.0.0', getPath: () => '.' },
  updater: {
    checkForUpdates: vi.fn(),
    on: vi.fn(),
    once: vi.fn(),
    off: vi.fn(),
    quitAndInstall: vi.fn()
  },
  dialog: { showErrorBox: vi.fn() }
}))
vi.mock('electron', () => ({ app, dialog }))
vi.mock('electron-updater', () => ({ autoUpdater: updater }))
vi.mock('./windows-updater', () => ({
  WindowsUpdater: class {
    constructor() {
      return updater
    }
  }
}))
vi.mock('node:fs', () => ({
  appendFileSync: vi.fn(),
  renameSync: vi.fn(),
  statSync: vi.fn(),
  writeFileSync: vi.fn()
}))

beforeEach(() => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.useFakeTimers()
  app.isPackaged = true
})
afterEach(() => vi.useRealTimers())

it('reports the installed version when current and retries after errors', async () => {
  const lines = watchLog()
  const updateInfo = { version: '1.1.0' }
  const { checkForUpdates } = await import('./updater')
  updater.checkForUpdates.mockRejectedValueOnce(new Error('offline'))
  await expect(checkForUpdates()).resolves.toEqual({ status: 'error', currentVersion: '1.0.0' })
  updater.checkForUpdates.mockResolvedValueOnce({
    isUpdateAvailable: true,
    updateInfo,
    downloadPromise: Promise.reject(new Error('download failed'))
  })
  await expect(checkForUpdates()).resolves.toEqual({ status: 'error', currentVersion: '1.0.0' })
  updater.checkForUpdates.mockResolvedValueOnce({ isUpdateAvailable: false })
  await expect(checkForUpdates()).resolves.toEqual({ status: 'current', currentVersion: '1.0.0' })
  expect(lines()).toEqual([
    'Update check or download failed: offline. Next try in four hours',
    'Update 1.1.0: found, downloading',
    'Update check or download failed: download failed. Next try in four hours',
    'Update check: 1.0.0 is the latest'
  ])
})

it('shares the scheduled download with Settings and keeps the restart action available offline', async () => {
  const lines = watchLog()
  const { startUpdates, checkForUpdates } = await import('./updater')
  const download = Promise.withResolvers<string[]>()
  updater.checkForUpdates.mockResolvedValue({
    isUpdateAvailable: true,
    updateInfo: { version: '1.1.0' },
    downloadPromise: download.promise
  })
  const showUpdate = vi.fn()
  startUpdates(showUpdate)
  await vi.advanceTimersByTimeAsync(3000)
  const fromSettings = checkForUpdates()
  expect(updater.checkForUpdates).toHaveBeenCalledOnce()
  expect(showUpdate).not.toHaveBeenCalled()
  const onDownloaded = updater.on.mock.calls.find(([name]) => name === 'update-downloaded')![1]
  onDownloaded({ version: '1.1.0' })
  download.resolve(['installer.exe'])
  const ready = { status: 'ready', currentVersion: '1.0.0', updateVersion: '1.1.0' }
  await expect(fromSettings).resolves.toEqual(ready)
  expect(showUpdate).toHaveBeenCalledWith('1.1.0')
  expect(lines()).toEqual([
    'Update 1.1.0: found, downloading',
    'Update 1.1.0: downloaded, waits for the next quit'
  ])
  // Starting another download can clear the installer that is waiting for restart.
  await vi.advanceTimersByTimeAsync(4 * 60 * 60_000)
  await expect(checkForUpdates()).resolves.toEqual(ready)
  expect(updater.checkForUpdates).toHaveBeenCalledOnce()
})

it('explains that updates are unavailable in development', async () => {
  const { checkForUpdates } = await import('./updater')
  app.isPackaged = false
  await expect(checkForUpdates()).resolves.toEqual({ status: 'dev', currentVersion: '1.0.0' })
  expect(updater.checkForUpdates).not.toHaveBeenCalled()
})

it('tells the user when Restart cannot start the installer', async () => {
  const lines = watchLog()
  const { installUpdate } = await import('./updater')
  updater.quitAndInstall.mockImplementation(() => {
    updater.once.mock.calls.find(([event]) => event === 'error')?.[1](new Error('WMI 2'))
  })
  installUpdate()
  expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true)
  expect(dialog.showErrorBox).toHaveBeenCalledWith(
    'Busy Peasy',
    expect.stringContaining('could not start')
  )
  expect(updater.off).toHaveBeenCalledWith('error', updater.once.mock.calls[0][1])
  expect(lines()).toEqual([
    'Update null: starting the installer',
    'Update null: the installer did not start: WMI 2'
  ])
})
