import { generateKeyPairSync } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi, type Mock } from 'vitest'
import { updatePayload, verifyUpdate } from './windows-update.cjs'
import fixtures from './windows-update-fixtures.json'
import { WindowsUpdater } from './windows-updater'

vi.mock('./windows-update.pem?raw', async () => ({
  default: (await import('./windows-update-fixtures.json')).default.publicKey
}))
const launch = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFileSync: launch
}))

const signed = fixtures.examples['busy-peasy'].info
const file = signed.files[0]
const dirs: string[] = []

afterEach(() => {
  launch.mockReset()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('matches all three public v1 payloads and binds the signature to this app and key', () => {
  for (const [appId, { info, payload }] of Object.entries(fixtures.examples)) {
    expect(updatePayload(appId, info).toString()).toBe(payload)
    expect(verifyUpdate(appId, info, fixtures.publicKey)).toEqual(info.files[0])
  }
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const wrongKey = publicKey.export({ type: 'spki', format: 'pem' }).toString()
  expect(() => verifyUpdate('busy-peasy', signed, wrongKey)).toThrow()
  expect(() => verifyUpdate('creeper', signed, fixtures.publicKey)).toThrow()
})

it('rejects missing signatures, changed fields, extra files and alternate packages', () => {
  for (const change of [
    { updateSignature: undefined },
    { updateSignature: signed.updateSignature.replace(/==$/, '= ') },
    { updateSignature: file.sha512 },
    { version: '1.2.4' },
    { path: 'other.exe' },
    { sha512: signed.updateSignature },
    { files: [{ ...file, size: 0 }] },
    { files: [{ ...file, size: file.size + 1 }] },
    { files: [{ ...file, size: String(file.size) }] },
    { files: [{ ...file, sha512: 'X'.repeat(88) }] },
    { files: [{ ...file, url: '../other.exe' }] },
    { files: [file, file] },
    { files: [{ ...file, packageInfo: {} }] },
    { packages: {} },
    { packageInfo: {} },
    { sha2: file.sha512 }
  ]) {
    expect(() => verifyUpdate('busy-peasy', { ...signed, ...change }, fixtures.publicKey)).toThrow()
  }
})

// Use the real GitHub provider, cache and NSIS updater. Replace the network and process launch.
function setup(): {
  check: () => Promise<string[] | null | undefined>
  updater: WindowsUpdater
  feed: { info: Record<string, unknown>; tag: string; bytes: string }
  available: Mock
  ready: Mock
  download: Mock<(url: URL, name: string) => Promise<void>>
  path: string
  pending: string
  quit: () => void
} {
  const dir = mkdtempSync(join(tmpdir(), 'busy-peasy-update-'))
  dirs.push(dir)
  const config = join(dir, 'app-update.yml')
  writeFileSync(
    config,
    'provider: github\nowner: raythurnvoid\nrepo: busy-peasy\nupdaterCacheDirName: test\n'
  )
  const pending = join(dir, 'test', 'pending')
  const path = join(pending, file.url)
  const feed = {
    info: { ...signed } as Record<string, unknown>,
    tag: 'v1.2.3',
    bytes: fixtures.contents
  }
  const download = vi.fn(async (_url: URL, name: string) => writeFileSync(name, feed.bytes))
  const available = vi.fn()
  const ready = vi.fn()
  let quit: (code: number) => void = () => {}
  const updater = new WindowsUpdater(null, {
    name: 'test',
    version: '1.0.0',
    isPackaged: true,
    appUpdateConfigPath: config,
    userDataPath: dir,
    baseCachePath: dir,
    whenReady: async () => {},
    relaunch: vi.fn(),
    quit: vi.fn(),
    onQuit: (handler) => {
      quit = handler
    }
  })
  updater.logger = null
  updater.disableDifferentialDownload = true
  Object.assign(updater, {
    httpExecutor: {
      request: async ({ path }: { path: string }) => {
        if (path.endsWith('.atom'))
          return '<feed><entry><title>Test</title><link href="/tag/v1.2.3"/></entry></feed>'
        if (path.endsWith('/latest')) return JSON.stringify({ tag_name: feed.tag })
        return JSON.stringify(feed.info)
      },
      download
    }
  })
  updater.on('update-available', available)
  updater.on('update-downloaded', ready)
  async function check(): Promise<string[] | null | undefined> {
    const result = await updater.checkForUpdates()
    return result?.downloadPromise
  }
  return { check, updater, feed, available, ready, download, path, pending, quit: () => quit(0) }
}

it('rejects before update-available and manual download, then accepts a valid release', async () => {
  const { check, updater, feed, available, ready, download, path } = setup()
  delete feed.info.updateSignature
  await expect(check()).rejects.toThrow('Invalid Windows update')
  await expect(updater.downloadUpdate()).rejects.toThrow('Invalid Windows update')
  feed.info = signed
  feed.tag = 'v9.0.0'
  await expect(check()).rejects.toThrow('Unexpected Busy Peasy release')
  expect(available).not.toHaveBeenCalled()
  expect(download).not.toHaveBeenCalled()
  feed.tag = 'v1.2.3'
  await expect(check()).resolves.toEqual([path])
  expect(ready).toHaveBeenCalledOnce()
})

it('rejects partial bytes and a changed in-process cache, then downloads again', async () => {
  const { check, feed, ready, download, path, quit } = setup()
  feed.bytes = fixtures.contents.slice(1)
  await expect(check()).rejects.toThrow('Invalid Windows update')
  expect(ready).not.toHaveBeenCalled()
  feed.bytes = fixtures.contents
  await check()
  await check()
  expect(download).toHaveBeenCalledTimes(2)
  writeFileSync(path, 'X'.repeat(file.size))
  await expect(check()).rejects.toThrow('Invalid Windows update')
  quit()
  expect(launch).not.toHaveBeenCalled()
  await expect(check()).resolves.toEqual([path])
  expect(download).toHaveBeenCalledTimes(3)
})

it('rejects a manifest that hides a different GitHub release tag', async () => {
  const { check, feed, available, download, path } = setup()
  feed.tag = 'v9.0.0'
  feed.info.tag = 'v1.2.3'
  await expect(check()).rejects.toThrow('Unexpected Busy Peasy release')
  expect(available).not.toHaveBeenCalled()
  expect(download).not.toHaveBeenCalled()
  feed.tag = 'v1.2.3'
  delete feed.info.tag
  await expect(check()).resolves.toEqual([path])
})

it('does not announce or install when the final block map copy fails', async () => {
  const { check, download, ready, pending, quit, updater } = setup()
  download.mockImplementationOnce(async (_url, name) => {
    writeFileSync(name, fixtures.contents)
    mkdirSync(join(pending, 'current.blockmap'))
  })
  await expect(check()).rejects.toThrow()
  expect(ready).not.toHaveBeenCalled()
  updater.quitAndInstall(true, true)
  quit()
  expect(launch).not.toHaveBeenCalled()
  await check()
  expect(ready).toHaveBeenCalledOnce()
  quit()
  expect(launch).toHaveBeenCalledOnce()
})

it.each(['EACCES', 'ENOENT'])(
  'stops after %s even if the cached file changes before quit',
  async (code) => {
    const { check, download, path, quit, updater } = setup()
    const fallback = vi.fn()
    Object.assign(updater, { spawnLog: fallback })
    await check()
    await check()
    expect(download).toHaveBeenCalledOnce()
    launch.mockImplementationOnce(() => {
      writeFileSync(path, 'X'.repeat(file.size))
      throw Object.assign(new Error('Cannot start'), { code })
    })
    updater.quitAndInstall(true, true)
    quit()
    expect(launch).toHaveBeenCalledOnce()
    expect(fallback).not.toHaveBeenCalled()
  }
)

it.each(['restart', 'quit'])('rechecks the installer immediately before %s', async (route) => {
  const { check, updater, path, quit } = setup()
  await check()
  writeFileSync(path, 'X'.repeat(file.size))
  // Only a successful restart should queue Electron's before-quit callback.
  vi.useFakeTimers({ toFake: ['setImmediate'] })
  try {
    if (route === 'restart') updater.quitAndInstall(true, true)
    else quit()
    expect(launch.mock.calls.length).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

it.each(['restart', 'quit'])(
  'installs silently on %s and only reopens on restart',
  async (route) => {
    const { check, updater, path, quit } = setup()
    await check()
    vi.useFakeTimers({ toFake: ['setImmediate'] })
    try {
      if (route === 'restart') updater.quitAndInstall(true, true)
      else quit()
      expect(vi.getTimerCount()).toBe(route === 'restart' ? 1 : 0)
    } finally {
      vi.useRealTimers()
    }
    expect(launch).toHaveBeenCalledOnce()
    expect(launch.mock.calls[0][2].env).toMatchObject({
      BP_INSTALLER: path,
      BP_SHA512: file.sha512,
      BP_ARGS: route === 'restart' ? '--updated /S --force-run' : '--updated /S'
    })
  }
)

it.runIf(process.platform === 'win32').each(['restart', 'quit'])(
  'holds the lock through WMI and reports a refused start on %s',
  async (route) => {
    const { check, updater, quit } = setup()
    await check()
    const failed = vi.fn()
    updater.on('error', failed)
    const { execFileSync } =
      await vi.importActual<typeof import('node:child_process')>('node:child_process')
    // The downloaded fixture is text. Run the real PowerShell with only the WMI call replaced.
    const blocked = `
function Invoke-CimMethod($ClassName, $MethodName, $Arguments) {
  if ($ClassName -ne 'Win32_Process' -or $MethodName -ne 'Create') { throw 'Wrong method' }
  if ($Arguments.CommandLine -cne ('"{0}" {1}' -f $env:BP_INSTALLER, $env:BP_ARGS)) { throw 'Wrong command' }
  try {
    [IO.File]::OpenWrite($env:BP_INSTALLER).Dispose()
    throw 'Missing lock'
  } catch [IO.IOException] {}
  return @{ ReturnValue = 2 }
}
`
    launch.mockImplementationOnce((file, args, options) =>
      execFileSync(file, [...args.slice(0, -1), blocked + args.at(-1)], options)
    )
    if (route === 'restart') updater.quitAndInstall(true, true)
    quit()
    expect(launch).toHaveBeenCalledOnce()
    expect(failed).toHaveBeenCalledOnce()
    expect(failed.mock.calls[0][0].message).toContain('WMI 2')
  }
)
