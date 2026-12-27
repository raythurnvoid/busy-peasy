import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// A small program in place of the app. It writes its process id and arguments, then ends by itself.
const standIn = `
class App {
  static void Main(string[] args) {
    string dir = System.AppDomain.CurrentDomain.BaseDirectory;
    int pid = System.Diagnostics.Process.GetCurrentProcess().Id;
    System.IO.File.WriteAllText(dir + "new.txt", pid + " " + string.Join(" ", args));
    System.IO.File.Move(dir + "new.txt", dir + "started.txt");
    System.Threading.Thread.Sleep(40000);
  }
}`

describe.runIf(process.platform === 'win32')('the CLI starts the closed app', () => {
  const system = join(process.env.SystemRoot!, 'System32')
  let build: string
  let home: string
  let folder: string
  let agent: ChildProcess
  let stdout: string
  let stderr: string
  let app: number | undefined

  beforeAll(() => {
    build = mkdtempSync(join(tmpdir(), 'busy-peasy-start-'))
    writeFileSync(join(build, 'app.cs'), standIn)
    const compiler = join(
      process.env.SystemRoot!,
      'Microsoft.NET',
      'Framework64',
      'v4.0.30319',
      'csc.exe'
    )
    // winexe: it opens no window.
    execFileSync(
      compiler,
      ['/nologo', '/target:winexe', '/out:' + join(build, 'app.exe'), join(build, 'app.cs')],
      { windowsHide: true }
    )
  }, 30_000)
  afterAll(() => rmSync(build, { recursive: true, force: true }))

  beforeEach(() => {
    // An own install and data folder: the test must never reach the real app or its data.
    home = mkdtempSync(join(build, 'home-'))
    folder = join(home, 'local', 'Programs', 'busy-peasy')
    mkdirSync(folder, { recursive: true })
    copyFileSync(join(build, 'app.exe'), join(folder, 'busy-peasy.exe'))
    app = undefined
    stdout = stderr = ''
  })
  afterEach(async () => {
    agent.kill()
    if (app && runs(app)) process.kill(app)
    // Windows frees the file a moment after the program ends.
    await vi.waitFor(() => rmSync(home, { recursive: true, force: true }), 5000)
  })

  // An MCP client asks for the calendar while the app is closed.
  async function start(nodeArgs: string[] = []): Promise<void> {
    const own = {
      LOCALAPPDATA: join(home, 'local'),
      APPDATA: join(home, 'roaming'),
      BUSY_PEASY_DEV: ''
    }
    // Windows ignores the case of these names, so a second spelling could win.
    const rest = Object.entries(process.env).filter(([name]) => !(name.toUpperCase() in own))
    agent = spawn(
      process.execPath,
      [...nodeArgs, join(process.cwd(), 'resources/busy-peasy.mjs'), 'mcp'],
      {
        env: { ...Object.fromEntries(rest), ...own },
        windowsHide: true
      }
    )
    agent.stdout!.on('data', (data) => (stdout += data))
    agent.stderr!.on('data', (data) => (stderr += data))
    agent.stdin!.write(
      '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"listAccounts","arguments":{}}}\n'
    )
    const started = join(folder, 'started.txt')
    await vi.waitFor(() => expect(existsSync(started), 'the app starts').toBe(true), 20_000)
    const [pid, ...args] = readFileSync(started, 'utf8').split(' ')
    app = Number(pid)
    expect(args).toEqual(['--hidden'])
  }
  const runs = (pid: number): boolean => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }

  it('the app stays open when the agent ends with its whole process tree', async () => {
    await start()
    const ended = new Promise((resolve) => agent.once('exit', resolve))
    execFileSync(join(system, 'taskkill.exe'), ['/T', '/F', '/PID', String(agent.pid)], {
      windowsHide: true
    })
    await ended
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(runs(app!), 'the app survives the end of the agent').toBe(true)
    expect(stderr).toBe('')
  }, 40_000)

  it('starts the app directly when WMI cannot, and warns on stderr', async () => {
    const blocked = `import childProcess from 'node:child_process'
      import { syncBuiltinESMExports } from 'node:module'
      childProcess.execFile = (file, args, options, done) => done(new Error('blocked'), '')
      syncBuiltinESMExports()`
    await start(['--import', 'data:text/javascript,' + encodeURIComponent(blocked)])
    expect(runs(app!)).toBe(true)
    await vi.waitFor(() =>
      expect(stderr).toBe(
        'Busy Peasy started as a child of this agent: ending the agent can end Busy Peasy.\n'
      )
    )
    expect(stdout, 'stdout is only for MCP messages').toBe('')
  }, 40_000)
})
