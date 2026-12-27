/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Only on a fresh GitHub Windows runner. The released apps disable remote debugging.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const repo = 'raythurnvoid/busy-peasy'
const old = {
  version: '0.5.17',
  commit: 'b1e6cae1d19013982914306bb10d836b1ef13bfa',
  setup: 'aa74f352ea10a8a915eed56526af720c9c60c49081705256ef678ecee457843e'
}
const target = {
  version: '0.5.19',
  commit: '423b62e8dbd6606a7fddf8147688a54f7cf9f385',
  setup: '2ec14eb0aae5616ac158fc3f063a1d0d7212f7bfe9e7cb19834394f1dd167d06',
  asar: '73e669cf3668ea2c80be658c30181d596b5438b2be4aec82794490d98d23c7e2',
  pin: 'edf898e3ddabe0830c49d7c28d749b673342f17c86dd83d8a73140dc7722382b'
}
const fixtureVersion = '0.5.18'
const [test, step] = process.argv.slice(2)
const {
  GITHUB_ACTIONS,
  RUNNER_ENVIRONMENT,
  GITHUB_REPOSITORY,
  LOCALAPPDATA,
  APPDATA,
  RUNNER_TEMP
} = process.env
assert(
  process.platform === 'win32' &&
    GITHUB_ACTIONS === 'true' &&
    RUNNER_ENVIRONMENT === 'github-hosted' &&
    GITHUB_REPOSITORY === repo,
  'Only run on a disposable GitHub-hosted Windows runner for ' + repo
)
assert.match(test, /^([ABC][1-5]|D[12]|Control)$/)
const fixture = /^[AB]/.test(test)
const source = fixture ? target : old
const from = fixture ? fixtureVersion : old.version
const setupName = (version) => 'busy-peasy-' + version + '-setup.exe'
const releases = 'https://github.com/' + repo + '/releases'
const latest = await fetch(releases + '/latest', { method: 'HEAD', redirect: 'manual' })
const location = latest.headers.get('location')
assert.equal(
  location,
  releases + '/tag/v' + target.version,
  'Expected Latest v' + target.version + ', got ' + location
)
if (step === 'prepare') {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    ['ref=' + source.commit, 'fixture=' + fixture, 'version=' + from, ''].join('\n')
  )
  process.exit(0)
}

const dir = join(LOCALAPPDATA, 'Programs/busy-peasy')
const exe = join(dir, 'busy-peasy.exe')
const asar = join(dir, 'resources/app.asar')
const data = join(APPDATA, 'busy-peasy')
const database = join(data, 'busy-peasy.db')
const pending = join(LOCALAPPDATA, 'busy-peasy-updater/pending', setupName(target.version))
const sha = (file) => hash('sha256', readFileSync(file))
const settings = {
  theme: 'dark',
  weekStart: 4,
  secondaryTimeZone: 'Europe/Lisbon',
  secondaryTimeZoneLabel: test
}
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(ci$|node_|npm_|pnpm|github_|actions_|runner_|electron)/i.test(key)
  )
)

function checkPackage(version) {
  const bytes = readFileSync(asar)
  const { files } = JSON.parse(bytes.toString('utf8', 16, 16 + bytes.readUInt32LE(12)))
  function read(entry) {
    const start = 8 + bytes.readUInt32LE(4) + Number(entry.offset)
    return bytes.toString('utf8', start, start + entry.size)
  }
  const pkg = JSON.parse(read(files['package.json']))
  assert.equal(pkg.version, version)
  const program = readFileSync(exe)
  const at = program.indexOf('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX')
  assert(at >= 0)
  const wire = program.toString('ascii', at + 34, at + 34 + program[at + 33])
  assert.equal(wire, '010011001', 'Unexpected Electron fuses')
  console.log('Installed', version, 'fuses', wire, 'app.asar', bytes.length, sha(asar))
  if (fixture && version === from) {
    const key = readFileSync('source/src/main/windows-update.pem', 'utf8')
      .replaceAll('\r', '')
      .trim()
    assert.equal(hash('sha256', key), target.pin)
    const main = read(files.out.files.main.files['index.js'])
    for (const text of [
      ...key.split('\n'),
      'Invalid Windows update',
      'BP_INSTALLER',
      'BP_SHA512'
    ]) {
      assert(main.includes(text), 'Missing signed updater or public key in the installed app')
    }
    assert.equal(sha(asar), sha('source/dist/win-unpacked/resources/app.asar'))
    console.log('Verified the packaged updater and original public key', target.pin)
  }
}

function checkUpdate() {
  assert.equal(sha(asar), target.asar, 'Missing the public update')
}

async function install() {
  const git = (...args) =>
    execFileSync('git', ['-C', 'source', ...args], { encoding: 'utf8' }).trim()
  assert.equal(git('rev-parse', 'HEAD'), source.commit)
  assert.equal(git('diff', 'HEAD', '--name-only'), '')
  assert.equal(JSON.parse(readFileSync('source/package.json')).version, source.version)
  console.log(test, 'source', source.commit, 'from', from, 'to', target.version)
  assert(
    !existsSync(exe) && !existsSync(database) && !existsSync(pending),
    'Expected a clean runner'
  )
  let installer = resolve('source/dist', setupName(from))
  if (!fixture) {
    installer = join(RUNNER_TEMP, 'first.exe')
    execFileSync('curl.exe', [
      '-fsSL',
      '--retry',
      '2',
      '-o',
      installer,
      releases + '/download/v' + from + '/' + setupName(from)
    ])
    assert.equal(sha(installer), old.setup)
  }
  console.log('Starting installer SHA-256', sha(installer))
  execFileSync(installer, ['/S'], { env, stdio: 'inherit' })
  checkPackage(from)
  // Run the same assertion on the real starting installation and again after the update.
  assert.throws(checkUpdate, { code: 'ERR_ASSERTION', message: /Missing the public update/ })
  console.log('Before the update the public app.asar check failed as expected')

  // Load the starting release's migrations. Node needs the .ts suffix on the one local import.
  const hook = registerHooks({
    resolve(name, context, next) {
      return next(name === '../../shared/events' ? name + '.ts' : name, context)
    }
  })
  const { openDb } = await import('../../source/src/main/db/db.ts')
  hook.deregister()
  mkdirSync(data, { recursive: true })
  const db = openDb(database)
  const insert = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
  for (const [key, value] of Object.entries(settings)) insert.run(key, JSON.stringify(value))
  db.close()
}

function checkData() {
  const db = new DatabaseSync(database, { readOnly: true })
  const rows = db.prepare('SELECT key, value FROM settings').all()
  const saved = Object.fromEntries(rows.map(({ key, value }) => [key, JSON.parse(value)]))
  console.log('Settings', saved)
  assert.deepEqual(saved, settings)
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  assert.equal(db.prepare('SELECT count(*) AS n FROM accounts').get().n, 0)
  db.close()
}

const drive = String.raw`
using namespace System.Windows.Automation
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
$test = $env:BP_TEST
$exe = $env:BP_EXE
$pending = $env:BP_PENDING
$log = Join-Path $env:APPDATA 'busy-peasy\updater.log'
$quit = $test.StartsWith('B')
$stop = $test.StartsWith('D')
$control = $test -eq 'Control'

function Wait-Until($what, [scriptblock]$check, $seconds = 120) {
  $end = [DateTime]::UtcNow.AddSeconds($seconds)
  do {
    $result = & $check
    if ($result) { return $result }
    Start-Sleep -Milliseconds 100
  } while ([DateTime]::UtcNow -lt $end)
  throw "Timed out waiting for $what"
}

function Show-Install {
  $installed = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' |
    Where-Object DisplayName -eq 'busy-peasy'
  $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).FileVersion
  Write-Host "EXE $version, registry $($installed.DisplayVersion) $($installed.DisplayIcon)"
  if ($installed.DisplayIcon -ne "$exe,0" -or $installed.DisplayVersion -ne $version) {
    throw 'Installed apps and executable disagree'
  }
  $version
}

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Windows {
  [DllImport("user32.dll")] public static extern IntPtr FindWindow(string name, string title);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, int message, int w, int l);
  [DllImport("kernel32.dll")] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job, int type, byte[] info, int size);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);

  public static IntPtr Group(IntPtr launcher) {
    var job = CreateJobObject(IntPtr.Zero, null);
    var info = new byte[144]; // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    BitConverter.GetBytes(0x2000).CopyTo(info, 16); // KILL_ON_JOB_CLOSE
    if (!SetInformationJobObject(job, 9, info, info.Length) || !AssignProcessToJobObject(job, launcher))
      throw new Exception("Cannot create the kill-on-close group");
    return job;
  }

  public static bool Member(IntPtr job, IntPtr process) {
    bool member;
    if (!IsProcessInJob(process, job, out member)) throw new Exception("Cannot check group membership");
    return member;
  }
}
'@

if ((Show-Install) -ne $env:BP_FROM) { throw 'Wrong starting version' }
if (Get-Process busy-peasy -ErrorAction SilentlyContinue) { throw 'App already running' }
if ($stop -or $control) {
  # Start the launcher only after it joins the group. Keep it alive to prove the group closed.
  $info = [Diagnostics.ProcessStartInfo]::new('pwsh')
  $info.RedirectStandardInput = $true
  $info.RedirectStandardOutput = $true
  $info.UseShellExecute = $false
  $info.ArgumentList.Add('-NoProfile')
  $info.ArgumentList.Add('-Command')
  $info.ArgumentList.Add(@'
    $null = [Console]::ReadLine()
    if ($env:BP_TEST -eq 'Control') {
      $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '"' + $env:BP_EXE + '"' }
      if ($r.ReturnValue) { throw "WMI failed $($r.ReturnValue)" }
      $r.ProcessId
    } else {
      (Start-Process -FilePath $env:BP_EXE -PassThru).Id
    }
    $null = [Console]::ReadLine()
'@)
  $launcher = [Diagnostics.Process]::Start($info)
  $job = [Windows]::Group($launcher.Handle)
  $launcher.StandardInput.WriteLine('start')
  $app = Get-Process -Id ([int]$launcher.StandardOutput.ReadLine())
  $inside = [Windows]::Member($job, $app.Handle)
  Write-Host "Launcher $($launcher.Id), app $($app.Id) in group=$inside, WMI=$control"
  if ($inside -eq $control) { throw 'Wrong app group' }
} else {
  $app = Start-Process -FilePath $exe -PassThru
}
$null = $app.Handle
Wait-Until 'the real download' {
  if ($app.HasExited) { throw "App exited early $($app.ExitCode)" }
  (Test-Path $pending) -and (Select-String -Quiet -SimpleMatch "has been downloaded to $pending" $log)
} 240
if ((Get-FileHash $pending).Hash -ne $env:BP_SHA) { throw 'Wrong update installer' }
Write-Host "App $($app.Id) downloaded $pending SHA-256 $env:BP_SHA"
$map = Select-String -SimpleMatch "/download/v$env:BP_FROM/busy-peasy-$env:BP_FROM-setup.exe.blockmap" $log
if (!$map) { throw 'Wrong version used by the running updater' }
Write-Host $map.Line
$existing = @(Get-ChildItem "$env:TEMP\ns*.tmp" -Directory | Select-Object -ExpandProperty FullName)

# Electron 45 notify_icon_host.cc and .h: WM_APP+1, first icon 2+1, WM_RBUTTONDOWN.
# The download log precedes the final hash. Wait for the real tray to offer Restart.
$tray = [Windows]::FindWindow('Electron_NotifyIconHostWindow', $null)
$owner = 0
[void][Windows]::GetWindowThreadProcessId($tray, [ref]$owner)
if ($owner -ne $app.Id) { throw 'No tray' }
$own = [PropertyCondition]::new([AutomationElement]::ProcessIdProperty, $app.Id)
$restart = "Restart to update to $env:BP_TO"
$name = if ($quit) { 'Quit' } else { $restart }
$item = Wait-Until $restart {
  if (![Windows]::PostMessage($tray, 0x8001, 3, 0x204)) { throw 'Cannot open the tray' }
  Start-Sleep -Milliseconds 700
  foreach ($window in [AutomationElement]::RootElement.FindAll([TreeScope]::Children, $own)) {
    $ready = $window.FindFirst([TreeScope]::Descendants, [PropertyCondition]::new([AutomationElement]::NameProperty, $restart))
    if ($ready) {
      return $window.FindFirst([TreeScope]::Descendants, [PropertyCondition]::new([AutomationElement]::NameProperty, $name))
    }
  }
} 30
Write-Host "Tray ready. Selecting $($item.Current.Name)"
$item.GetCurrentPattern([InvokePattern]::Pattern).Invoke()

$setup = Wait-Until 'installer launch' {
  Get-Process -Name ([IO.Path]::GetFileNameWithoutExtension($pending)) -ErrorAction SilentlyContinue |
    Where-Object Path -eq $pending | Select-Object -First 1
} 40
$null = $setup.Handle
$started = $setup.StartTime.ToUniversalTime()
Write-Host "Installer $($setup.Id) $($setup.Path) started $($started.ToString('o'))"
if ($stop -or $control) {
  $member = [Windows]::Member($job, $setup.Handle)
  Write-Host "Installer in group=$member"
  if ($member -eq $control) { throw 'Wrong installer group' }
  if ($test -eq 'D1') {
    Start-Sleep -Milliseconds ([Math]::Max(0, 1000 - [int]([DateTime]::UtcNow - $started).TotalMilliseconds))
  } else {
    $unpacking = Wait-Until 'old exe gone and new files unpacking' {
      if ($setup.HasExited) { throw 'Missed unpacking' }
      if (!(Test-Path $exe)) {
        Get-Item "$env:TEMP\ns*.tmp\7z-out\busy-peasy.exe" -ErrorAction SilentlyContinue |
          Where-Object { $_.Length -gt 0 -and $_.Directory.CreationTimeUtc -ge $started -and
            $_.Directory.Parent.FullName -notin $existing } | Select-Object -First 1
      }
    }
    Write-Host "Old exe gone, unpacking $($unpacking.FullName) $($unpacking.Length) bytes"
  }
  $ms = [int]([DateTime]::UtcNow - $started).TotalMilliseconds
  if ($setup.HasExited -or $launcher.HasExited -or ![Windows]::CloseHandle($job)) { throw 'Group did not close on live processes' }
  if (!$launcher.WaitForExit(5000)) { throw 'Launcher survived' }
  if ($stop -and !$setup.WaitForExit(5000)) { throw 'Installer survived' }
  Write-Host "Closed group at +$ms ms, launcher exited=$($launcher.HasExited), installer exited=$($setup.HasExited)"
  if ($test -eq 'D1' -and ($ms -lt 900 -or $ms -gt 1500)) { throw 'Missed the early stop' }
  if ($control -and $setup.HasExited) { throw 'WMI installer exited too soon' }
}
if (!$app.WaitForExit(30000) -or !$setup.WaitForExit(180000)) { throw 'App or setup still running' }
Write-Host "App exit $($app.ExitCode), setup exit $($setup.ExitCode) at $($setup.ExitTime.ToUniversalTime().ToString('o'))"
if (!$stop -and ($app.ExitCode -ne 0 -or $setup.ExitCode -ne 0)) { throw 'Update failed' }
Start-Sleep -Seconds 12

# Match the exact process IDs. Never print unrelated command lines from the runner.
$events = Get-WinEvent -FilterHashtable @{ LogName='Security'; Id=4688; StartTime=$started.AddSeconds(-30).ToLocalTime() } |
  ForEach-Object {
    $d = @{}
    ([xml]$_.ToXml()).Event.EventData.Data | ForEach-Object { $d[$_.Name] = $_.'#text' }
    if ($d.NewProcessName -in $exe, $pending -or $d.ParentProcessName -eq $exe) {
      [pscustomobject]@{ id=[int]$d.NewProcessId; parent=[int]$d.ProcessId; path=$d.NewProcessName; line=$d.CommandLine }
    }
  }
$event = $events | Where-Object { $_.path -eq $pending -and $_.id -eq $setup.Id }
if (!$event -or $event.line -notmatch '--updated' -or $event.line -notmatch '/S' -or
    ($event.line -match '--force-run') -eq $quit) { throw "Wrong installer command $($event.line)" }
Write-Host "Process $($event.parent) -> $($event.id) $($event.line)"
if ($test -match '^[AB]') {
  $ps = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
  $shell = $events | Where-Object { $_.id -eq $event.parent -and $_.parent -eq $app.Id -and $_.path -eq $ps }
  if (!$shell -or $shell.line -notmatch 'BP_SHA512') { throw 'No signed installer launch' }
  $version = & $ps -NoProfile -Command '$PSVersionTable.PSVersion.ToString()'
  if ($version -notlike '5.1.*') { throw "Unexpected PowerShell $version" }
  Write-Host "Signed path $exe $($app.Id) -> PowerShell $version $($shell.id) with BP_SHA512 -> $($setup.Id)"
} elseif ($event.parent -ne $app.Id) { throw 'Old app did not launch setup directly' }

$running = Get-Process busy-peasy -ErrorAction SilentlyContinue
if ($stop) {
  $registry = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' |
    Where-Object DisplayName -eq 'busy-peasy'
  Write-Host "Registry after interruption: $($registry.DisplayVersion), running: $($running.Id)"
  if ($unpacking) {
    Get-ChildItem $unpacking.Directory.Parent.FullName -File -Recurse |
      Select-Object FullName, Length | Format-Table -AutoSize | Out-String -Width 300 | Write-Host
  }
  if ($running -or $registry.DisplayVersion -eq $env:BP_TO) { throw 'Unexpected installation after stop' }
  return
}

if ((Show-Install) -ne $env:BP_TO) { throw 'Wrong installed version' }
$starts = $events | Where-Object { $_.path -eq $exe -and $_.id -ne $app.Id -and $_.line -notmatch '--type=' }
if ($quit) {
  if ($starts -or $running) { throw 'App restarted on Quit' }
  if (!(Select-String -SimpleMatch 'Auto install update on quit' -Quiet $log)) { throw 'No normal quit' }
  Write-Host 'No restart after Quit. Opening manually for the next check.'
  $again = Start-Process -FilePath $exe -PassThru
} else {
  $again = $running | Where-Object { $_.Id -in $starts.id -and $_.Path -eq $exe -and $_.MainWindowHandle }
  if (!$again) { throw 'No automatic restart with a window' }
  Write-Host "Automatic restart PID $($again.Id)"
}
# startUpdates truncates the log on every start. Only a new check can report this version.
$current = "Update for version $env:BP_TO is not available (latest version: $env:BP_TO,"
Wait-Until 'a fresh current result' {
  if ($again.HasExited) { throw 'New app exited' }
  $text = Get-Content -Raw $log
  $text -and $text.Contains('Checking for update') -and $text.Contains($current)
}
Get-Content $log
Write-Host 'Next update check: current'
`

await install()
checkData()
const original = sha(asar)
try {
  execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', drive], {
    stdio: 'inherit',
    env: {
      ...env,
      BP_EXE: exe,
      BP_PENDING: pending,
      BP_TEST: test,
      BP_FROM: from,
      BP_TO: target.version,
      BP_SHA: target.setup
    }
  })
} catch (error) {
  const log = join(data, 'updater.log')
  if (existsSync(log)) console.error(readFileSync(log, 'utf8'))
  console.error('Windows update test failed, exit', error.status, error.code)
  process.exit(1)
}
checkData()
if (test.startsWith('D')) {
  const installed = existsSync(asar) ? sha(asar) : null
  console.log(
    'Remaining install files',
    existsSync(dir) ? readdirSync(dir) : [],
    'app.asar',
    installed
  )
  console.log(
    'Remaining profile files',
    readdirSync(data),
    'pending installer',
    existsSync(pending)
  )
  assert.notEqual(installed, target.asar)
  if (test === 'D2') assert(!existsSync(exe), 'Expected to interrupt after removal')
  console.log(
    existsSync(exe) && installed === original ? 'Old app files remain' : 'Incomplete installation'
  )
} else {
  checkUpdate()
  checkPackage(target.version)
}
console.log(test, 'PASS')
