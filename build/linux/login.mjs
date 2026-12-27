#!/opt/busy-peasy/bin/node
/* eslint-disable @typescript-eslint/explicit-function-return-type */
import { once } from 'node:events'
import { lchownSync, linkSync, lstatSync, unlinkSync } from 'node:fs'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

const [action, ...args] = process.argv.slice(2)
const value = action === 'reconnect' ? args.shift() : ''
const port = args.shift()
const attempt = args.shift()
if (args.length || (port !== undefined && (!/^\d{5}$/.test(port) || +port < 49152 || +port > 65535 ||
      !/^[0-9a-f]{32}$/.test(attempt))) ||
    !(['add', 'request'].includes(action) || (action === 'status' && !port) ||
      (action === 'reconnect' && /^[1-9]\d*$/.test(value)))) {
  console.error('Use status, add, reconnect ID or request. For a browser on another computer, use the SSH command from\n' +
    'https://github.com/raythurnvoid/busy-peasy/blob/main/docs/google-login.md')
  process.exit(1)
}

process.exitCode = 1
const socket = createConnection('/run/busy-peasy/login.sock')
socket.on('connect', () => socket.write([action, value, port || 0].join(' ') + '\n'))
socket.on('error', () => console.error('Cannot reach Busy Peasy. Use sudo and check that busy-peasy.service is running.'))

// Without a terminal, a lost SSH connection sends no signal. Only a failed write shows it.
process.stdout.on('error', () => process.exit(1))
if (!process.stdout.isTTY) setInterval(() => console.log('Still waiting.'), 10_000).unref()

// Only root can create entries in /run. Expose one browser socket to the invoking
// SSH user. The private control socket and service directory stay inaccessible.
const path = '/run/busy-peasy-google-' + attempt + '.sock'
let linked
function cleanup() {
  if (!linked) return
  const current = lstatSync(path, { throwIfNoEntry: false })
  if (current?.isSocket() && current.dev === linked.dev && current.ino === linked.ino) unlinkSync(path)
  linked = undefined
}
for (const signal of ['SIGHUP', 'SIGTERM', 'SIGINT'])
  process.once(signal, () => process.exit(1))
process.once('exit', cleanup)
try {
  for await (const line of createInterface({ input: socket })) {
    if (line.startsWith('Forward ')) {
      const name = line.slice(8)
      if (!attempt || linked || !/^google-[0-9a-f]{24}\.sock$/.test(name)) throw new Error()
      // Link creation is exclusive. Never remove an existing destination.
      const source = '/run/busy-peasy/' + name
      const stat = lstatSync(source)
      if (!stat.isSocket() || (stat.mode & 0o777) !== 0o600 || stat.nlink !== 1) throw new Error()
      linkSync(source, path)
      linked = stat
      const exposed = lstatSync(path)
      if (exposed.dev !== stat.dev || exposed.ino !== stat.ino) throw new Error()
      const uid = process.getuid() || Number(process.env.SUDO_UID || 0)
      if (!Number.isSafeInteger(uid) || uid < 0 || uid >= 0xffffffff) throw new Error()
      lchownSync(path, uid, -1)
      socket.write('ready\n')
      continue
    }
    if (line.startsWith('Saved account ')) cleanup()
    console.log(line)
    if (line === 'Request ID:') {
      const input = createInterface({ input: process.stdin })
      socket.once('close', () => input.close())
      const [id = ''] = await Promise.race([once(input, 'line'), once(input, 'close')])
      input.close()
      socket.write(id + '\n')
    }
    if (line === 'Sync complete.' || line === 'End of accounts.') process.exitCode = 0
  }
} catch {
  if (!socket.errored) console.error('Cannot prepare the link. Start again with a new port and attempt ID.')
  socket.destroy()
}
