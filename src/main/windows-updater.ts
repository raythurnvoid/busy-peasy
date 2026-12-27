import { NsisUpdater, type UpdateInfo } from 'electron-updater'
import type {
  DownloadExecutorResult,
  DownloadUpdateOptions,
  UpdateInfoAndProvider
} from 'electron-updater/out/AppUpdater'
import type { InstallOptions } from 'electron-updater/out/BaseUpdater'
import type { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { verifyInstaller, verifyInstallerSync, verifyUpdate } from './windows-update.cjs'
import publicKey from './windows-update.pem?raw'

function checkRelease(info: UpdateInfo): ReturnType<typeof verifyUpdate> {
  const file = verifyUpdate('busy-peasy', info, publicKey)
  if (
    file.url !== `busy-peasy-${info.version}-setup.exe` ||
    !('tag' in info) ||
    info.tag !== `v${info.version}`
  ) {
    throw new Error('Unexpected Busy Peasy release')
  }
  return file
}

export class WindowsUpdater extends NsisUpdater {
  override disableWebInstaller = true
  private ready: { path: string; file: ReturnType<typeof checkRelease> } | null = null
  declare protected readonly httpExecutor: ElectronHttpExecutor

  // GitHubProvider 6.8.11 merges YAML over the tag it got from GitHub. Keep the original
  // tag for this check, without a second request or a different provider.
  protected override async getUpdateInfoAndProvider(): Promise<UpdateInfoAndProvider> {
    const executor = this.httpExecutor
    const request = executor.request
    let tag: string | undefined
    executor.request = async (options, ...args) => {
      const latest = options.path === '/raythurnvoid/busy-peasy/releases/latest'
      const body = await request.call(executor, options, ...args)
      if (latest && body) tag = JSON.parse(body).tag_name
      return body
    }
    try {
      const result = await super.getUpdateInfoAndProvider()
      if (!tag || !('tag' in result.info) || result.info.tag !== tag) {
        throw new Error('Unexpected Busy Peasy release')
      }
      return result
    } finally {
      executor.request = request
    }
  }

  protected override onUpdateAvailable(info: UpdateInfo): void {
    this.ready = null
    checkRelease(info)
    super.onUpdateAvailable(info)
  }

  protected override dispatchUpdateDownloaded(): void {
    // Wait until NSIS finishes the last block map operation, even on a cache hit.
  }

  protected override async doDownloadUpdate(
    options: DownloadUpdateOptions
  ): Promise<DownloadExecutorResult> {
    this.ready = null
    const { info, provider } = options.updateInfoAndProvider
    const file = checkRelease(info)
    const [target] = provider.resolveFiles(info)
    const base = 'https://github.com/raythurnvoid/busy-peasy/releases/download'
    if (target.url.href !== `${base}/v${info.version}/${file.url}` || target.packageInfo) {
      throw new Error('Unexpected Windows download')
    }
    try {
      const result = await super.doDownloadUpdate(options)
      const path = result.updateFile
      if (result.packageFile || path !== this.installerPath) throw new Error('Unexpected installer')
      await verifyInstaller(path, file)
      this.ready = { path, file }
      super.dispatchUpdateDownloaded({ ...info, downloadedFile: path })
      return result
    } catch (error) {
      this.ready = null
      await this.downloadedUpdateHelper?.clear()
      throw error
    }
  }

  // Both quitAndInstall and a normal quit come through here, after the app flushes edits.
  protected override doInstall(options: InstallOptions): boolean {
    const ready = this.ready
    this.ready = null
    if (!ready || this.installerPath !== ready.path || this.downloadedUpdateHelper?.packageFile) {
      return false
    }
    verifyInstallerSync(ready.path, ready.file)
    const args = ['--updated']
    if (options.isSilent) args.push('/S')
    if (options.isForceRunAfter) args.push('--force-run')
    // Keep a Windows read lock from the final hash through process creation. Never retry
    // an unlocked path via the shell. Busy Peasy uses one per-user installer.
    const powershell = join(
      process.env.SystemRoot!,
      'System32/WindowsPowerShell/v1.0/powershell.exe'
    )
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', launch], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: {
        ...process.env,
        BP_INSTALLER: ready.path,
        BP_SHA512: ready.file.sha512,
        BP_ARGS: args.join(' ')
      }
    })
    return true
  }
}

const launch = `
$ErrorActionPreference = 'Stop'
$file = [IO.File]::Open($env:BP_INSTALLER, 'Open', 'Read', 'Read')
try {
  $path = $env:BP_INSTALLER
  while ($path) {
    if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link' }
    $path = [IO.Path]::GetDirectoryName($path)
  }
  $hash = [Security.Cryptography.SHA512]::Create().ComputeHash($file)
  if ([Convert]::ToBase64String($hash) -cne $env:BP_SHA512) { throw 'Installer changed' }
  # A detached child still belongs to the agent's Windows job. It can die mid-update
  # when the agent ends. Ask local WMI to start the installer outside that job.
  $result = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -OperationTimeoutSec 15 -Arguments @{
    CommandLine = ('"{0}" {1}' -f $env:BP_INSTALLER, $env:BP_ARGS)
    CurrentDirectory = [Environment]::CurrentDirectory
  }
  if ($result.ReturnValue -ne 0 -or !$result.ProcessId) {
    throw "Windows could not start the Busy Peasy installer (WMI $($result.ReturnValue))"
  }
} finally { $file.Dispose() }
`
