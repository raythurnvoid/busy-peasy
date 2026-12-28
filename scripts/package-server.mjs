/* eslint-disable @typescript-eslint/explicit-function-return-type */
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

if (process.platform !== 'linux' || process.arch !== 'x64' || !process.version.startsWith('v24.'))
  throw new Error('Use Linux amd64 with Node 24')
const source = resolve(process.argv[2] || 'dist/server')
const version = readFileSync(join(source, 'version'), 'utf8').trim()
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid version')
const assets = fileURLToPath(new URL('../build/linux/', import.meta.url))
const output = resolve(process.argv[3] || 'dist')
mkdirSync(output, { recursive: true })
process.umask(0o022)
const stage = mkdtempSync(join(output, 'package-'))
chmodSync(stage, 0o755)
try {
  function put(path, content, mode = 0o644) {
    const file = join(stage, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
    chmodSync(file, mode)
  }
  put(
    'DEBIAN/control',
    [
      'Package: busy-peasy-server',
      'Version: ' + version,
      'Architecture: amd64',
      'Maintainer: Ray Thurn Void <noreply@github.com>',
      'Homepage: https://github.com/raythurnvoid/busy-peasy',
      'Depends: systemd (>= 250), adduser, libc6 (>= 2.28), libstdc++6, libgcc-s1',
      'Description: Busy Peasy read-only calendar service',
      ''
    ].join('\n')
  )
  for (const script of ['postinst', 'prerm', 'postrm'])
    put(
      'DEBIAN/' + script,
      readFileSync(join(assets, script), 'utf8').replaceAll('\r\n', '\n'),
      0o755
    )
  put('usr/lib/systemd/system/busy-peasy.service', readFileSync(join(assets, 'busy-peasy.service')))
  put('usr/lib/systemd/system/busy-peasy.socket', readFileSync(join(assets, 'busy-peasy.socket')))
  put(
    'usr/bin/busy-peasy',
    readFileSync(join(assets, 'busy-peasy'), 'utf8').replaceAll('\r\n', '\n'),
    0o755
  )
  const root = 'opt/busy-peasy/'
  put(root + 'login.mjs', readFileSync(join(assets, 'login.mjs'), 'utf8').replaceAll('\r\n', '\n'), 0o755)
  // The install for one user, without administrator rights, takes its program from this package.
  const own = (name) => readFileSync(join(assets, 'own', name), 'utf8').replaceAll('\r\n', '\n')
  const install = own('install.sh').replace('@VERSION@', version)
  put(root + 'own/busy-peasy', own('busy-peasy'), 0o755)
  put(root + 'own/busy-peasy.service', own('busy-peasy.service'))
  put(root + 'own/install.sh', install)
  writeFileSync(join(output, 'busy-peasy-install.sh'), install)
  put(root + 'browser.apparmor', readFileSync(join(assets, 'browser.apparmor'), 'utf8').replaceAll('\r\n', '\n'))
  put(root + 'native.conf', readFileSync(join(assets, 'native.conf')))
  put(root + 'private.conf', readFileSync(join(assets, 'private.conf')))
  for (const file of [
    'server.mjs',
    'version',
    'jose-LICENSE.md',
    'busy-peasy.mjs',
    'dashboard/index.html',
    'dashboard/page.js',
    'dashboard/page.css'
  ])
    put(root + file, readFileSync(join(source, file)))
  put(root + 'node-LICENSE', readFileSync(join(dirname(process.execPath), '../LICENSE')))
  const bin = join(stage, root, 'bin')
  mkdirSync(bin)
  copyFileSync(process.execPath, join(bin, 'node'))
  chmodSync(join(bin, 'node'), 0o755)
  execFileSync(
    'dpkg-deb',
    [
      '--root-owner-group',
      '-Zgzip',
      '-z3',
      '--build',
      stage,
      join(output, 'busy-peasy-server_' + version + '_amd64.deb')
    ],
    { stdio: 'inherit' }
  )
} finally {
  rmSync(stage, { recursive: true, force: true })
}
