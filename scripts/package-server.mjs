/* eslint-disable @typescript-eslint/explicit-function-return-type */
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'linux' || process.arch !== 'x64' || !process.version.startsWith('v24.'))
  throw new Error('Use Linux x64 with Node 24')
const source = resolve(process.argv[2] || 'dist/server')
const version = readFileSync(join(source, 'version'), 'utf8').trim()
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid version')
const assets = fileURLToPath(new URL('../build/linux/', import.meta.url))
const output = resolve(process.argv[3] || 'dist')
mkdirSync(output, { recursive: true })
process.umask(0o022)
const stage = mkdtempSync(join(output, 'package-'))
try {
  function put(path, content, mode = 0o644) {
    const file = join(stage, path)
    writeFileSync(file, content)
    chmodSync(file, mode)
  }
  const asset = (name) => readFileSync(join(assets, name), 'utf8').replaceAll('\r\n', '\n')
  const install = asset('install.sh').replace('@VERSION@', version)
  writeFileSync(join(output, 'busy-peasy-install.sh'), install)
  put('install.sh', install)
  put('busy-peasy.service', asset('busy-peasy.service'))
  for (const file of ['server.mjs', 'version', 'jose-LICENSE.md', 'busy-peasy.mjs'])
    put(file, readFileSync(join(source, file)))
  put('node-LICENSE', readFileSync(join(dirname(process.execPath), '../LICENSE')))
  mkdirSync(join(stage, 'bin'))
  put('bin/busy-peasy', asset('busy-peasy'), 0o755)
  copyFileSync(process.execPath, join(stage, 'bin/node'))
  chmodSync(join(stage, 'bin/node'), 0o755)
  const file = join(output, `busy-peasy-${version}-linux-x64.tar.gz`)
  execFileSync(
    'tar',
    ['--owner=0', '--group=0', '-czf', file, '-C', stage, ...readdirSync(stage)],
    { stdio: 'inherit' }
  )
} finally {
  rmSync(stage, { recursive: true, force: true })
}
