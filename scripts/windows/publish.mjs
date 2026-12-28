/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createPrivateKey, createPublicKey, hash, sign } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { parseUpdateInfo } from 'electron-updater/out/providers/Provider.js'
import { updatePayload, verifyInstaller, verifyUpdate } from '../../src/main/windows-update.cjs'

const repo = 'raythurnvoid/busy-peasy'
const app = 'busy-peasy'
const flags = ['-NoProfile', '-NonInteractive', '-Command']

// Trust only the Store package name from this shell. Never search PATH for the signer.
function publisherShell() {
  const store = process.env.PSModulePath?.split(';')
    .map((path) => basename(dirname(path)))
    .find((name) => /^Microsoft\.PowerShell_7\.\d+\.\d+\.\d+_x64__8wekyb3d8bbwe$/i.test(name))
  return store
    ? join(process.env.ProgramFiles, 'WindowsApps', store, 'pwsh.exe')
    : join(process.env.ProgramFiles, 'PowerShell/7/pwsh.exe')
}

// Only the publisher can open the key. Pass the DER bytes through a private pipe.
function signingKey() {
  const result = spawnSync(
    publisherShell(),
    [
      ...flags,
      `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.Security
    $root = [Environment]::GetFolderPath('LocalApplicationData')
    $path = Join-Path $root 'ElectronUpdateSigning/busy-peasy/windows-v1.dpapi'
    $data = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path), $null, 'CurrentUser')
    try { [Console]::OpenStandardOutput().Write($data, 0, $data.Length) }
    finally { [Array]::Clear($data, 0, $data.Length) }
  `
    ],
    { windowsHide: true }
  )
  try {
    if (result.status !== 0) throw new Error('Cannot open this publisher’s Windows update key')
    return createPrivateKey({ key: result.stdout, format: 'der', type: 'pkcs8' })
  } finally {
    result.stdout?.fill(0)
  }
}

export async function signManifest(dir, version, hashes, publicKey, getKey) {
  const path = join(dir, 'latest.yml')
  const bytes = readFileSync(path)
  assert.equal('sha256:' + hash('sha256', bytes), hashes['latest.yml'], 'Unsigned manifest changed')
  const raw = bytes.toString('utf8')
  const parse = (text) => parseUpdateInfo(text, 'latest.yml', path)
  const info = parse(raw)
  assert.deepEqual(Object.keys(info).sort(), ['files', 'path', 'releaseDate', 'sha512', 'version'])
  assert.equal(info.version, version)
  assert.equal(info.path, `busy-peasy-${version}-setup.exe`)
  const payload = updatePayload(app, info)
  const installer = join(dir, info.path)
  await verifyInstaller(installer, info.files[0])

  const key = getKey()
  assert(createPublicKey(key).equals(createPublicKey(publicKey)), 'Unexpected signing key')
  const signature = sign('sha256', payload, { key, dsaEncoding: 'ieee-p1363' }).toString('base64')
  const signed = raw.trimEnd() + '\nupdateSignature: ' + signature + '\n'
  verifyUpdate(app, parse(signed), publicKey)
  hashes['latest.yml'] = 'sha256:' + hash('sha256', signed)
  writeFileSync(path, signed)
  const file = verifyUpdate(app, parse(readFileSync(path, 'utf8')), publicKey)
  await verifyInstaller(installer, file)
}

function gh(...args) {
  return execFileSync('gh', args, { encoding: 'utf8' }).trim()
}

function api(path) {
  return JSON.parse(gh('api', `repos/${repo}/${path}`))
}

export function checkBuild(run, jobs, artifacts, sha) {
  assert.equal(run.path, '.github/workflows/release.yml')
  assert.equal(run.event, 'workflow_dispatch')
  assert.equal(run.head_repository.full_name, repo)
  assert.equal(run.head_branch, 'main')
  assert.equal(run.head_sha, sha)
  assert.equal(run.status, 'completed')
  const result = (name) => jobs.find((job) => job.name === name)?.conclusion
  assert.equal(result('windows'), 'success')
  assert.equal(result('publish-windows'), 'success')
  const linux = result('linux')
  const upload = result('publish-linux')
  if (run.conclusion === 'success') {
    assert.equal(linux, 'success')
    assert.equal(upload, 'success')
  } else {
    // Only a confirmed Linux failure can leave the draft empty.
    assert.equal(run.conclusion, 'failure')
    assert(
      (linux === 'failure' && upload === 'skipped') || (linux === 'success' && upload === 'failure')
    )
  }
  const windows = artifacts.filter((item) => item.name === 'windows')
  assert.equal(windows.length, 1)
  const [artifact] = windows
  assert.equal(artifact.workflow_run.head_sha, sha)
  assert.equal(artifact.expired, false)
  assert.match(artifact.digest, /^sha256:[a-f0-9]{64}$/)
  return artifact
}

export function unpack(archive, expectedDigest, dir, names) {
  // Keep the archive locked from the digest check through the last extraction.
  const hashes = execFileSync(
    publisherShell(),
    [
      ...flags,
      `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    function Get-Digest($stream) {
      'sha256:' + [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)).ToLowerInvariant()
    }
    $file = [IO.File]::Open($env:BP_ARCHIVE, 'Open', 'Read', 'Read')
    try {
      if ((Get-Digest $file) -cne $env:BP_DIGEST) { throw 'Windows artifact digest mismatch' }
      $file.Position = 0
      $zip = [IO.Compression.ZipArchive]::new($file, 'Read')
      $names = $env:BP_NAMES.Split('|')
      if ($zip.Entries.Count -ne $names.Length) { throw 'Unexpected Windows files' }
      $hashes = @{}
      foreach ($entry in $zip.Entries) {
        $name = $entry.FullName
        if ($name -cnotin $names) { throw 'Unexpected Windows file' }
        $stream = $entry.Open()
        try { $hashes.Add($name, (Get-Digest $stream)) } finally { $stream.Dispose() }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $env:BP_DIR $name))
      }
      ConvertTo-Json -Compress $hashes
    } finally {
      if ($zip) { $zip.Dispose() }
      $file.Dispose()
    }
  `
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        BP_ARCHIVE: archive,
        BP_DIGEST: expectedDigest,
        BP_DIR: dir,
        BP_NAMES: names.join('|')
      }
    }
  )
  return JSON.parse(hashes)
}

export function checkDraft(draft, version, sha, hashes, signedLinux = false) {
  assert.equal(draft.isDraft, true)
  assert.equal(draft.isPrerelease, false)
  assert.equal(draft.tagName, 'v' + version)
  assert.equal(draft.targetCommitish, sha)
  const linux = `busy-peasy-${version}-linux-x64.tar.gz`
  const files = draft.assets.map((asset) => asset.name)
  const expected = Object.keys(hashes)
  const script = 'busy-peasy-install.sh'
  if (signedLinux) expected.push(linux, linux + '.sha256', linux + '.sig', script, script + '.sig')
  assert.deepEqual(files.sort(), expected.sort())
  const actual = Object.fromEntries(draft.assets.map(({ name, digest }) => [name, digest]))
  if (signedLinux)
    for (const hash of Object.values(actual)) assert.match(hash, /^sha256:[a-f0-9]{64}$/)
  for (const [name, hash] of Object.entries(hashes)) assert.equal(actual[name], hash)
  return actual
}

if (import.meta.main) {
  const [runId, sha, dir] = process.argv.slice(2)
  assert.equal(process.platform, 'win32')
  assert.match(runId, /^\d+$/)
  assert.match(sha, /^[a-f0-9]{40}$/)
  assert(isAbsolute(dir), 'Provide a new absolute output folder outside the repo')
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
  assert.equal(resolve(import.meta.dirname, '../..'), resolve(git('rev-parse', '--show-toplevel')))
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(git('rev-parse', 'HEAD'), sha)
  assert.equal(api('commits/main').sha, sha)
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url)))
  assert.match(version, /^\d+\.\d+\.\d+$/)
  const tag = 'v' + version
  const checkTag = () =>
    assert.equal(
      git('ls-remote', '--tags', `https://github.com/${repo}.git`, 'refs/tags/' + tag),
      ''
    )
  const draft = () =>
    JSON.parse(
      gh(
        'release',
        'view',
        tag,
        '-R',
        repo,
        '--json',
        'databaseId,tagName,isDraft,isPrerelease,targetCommitish,assets'
      )
    )
  const run = 'actions/runs/' + runId
  const build = api(run)
  const jobs = api(run + '/jobs').jobs
  const artifact = checkBuild(build, jobs, api(run + '/artifacts').artifacts, sha)
  const before = draft()
  const hashes = checkDraft(before, version, sha, {}, build.conclusion === 'success')
  checkTag()
  mkdirSync(dir)
  const archive = join(dir, 'windows.zip')
  const fd = openSync(archive, 'wx')
  try {
    execFileSync('gh', ['api', `repos/${repo}/actions/artifacts/${artifact.id}/zip`], {
      stdio: ['ignore', fd, 'inherit']
    })
  } finally {
    closeSync(fd)
  }
  const installer = `busy-peasy-${version}-setup.exe`
  const names = [installer, installer + '.blockmap', 'latest.yml']
  Object.assign(hashes, unpack(archive, artifact.digest, dir, names))
  const publicKey = readFileSync(
    new URL('../../src/main/windows-update.pem', import.meta.url),
    'utf8'
  )
  await signManifest(dir, version, hashes, publicKey, signingKey)
  gh('release', 'upload', tag, '-R', repo, ...names.map((name) => join(dir, name)))
  const after = draft()
  assert.equal(after.databaseId, before.databaseId)
  checkDraft(after, version, sha, hashes)
  assert.equal(api('commits/main').sha, sha)
  checkTag()
  gh(
    'api',
    '--method',
    'PATCH',
    `repos/${repo}/releases/${before.databaseId}`,
    '-F',
    'draft=false',
    '-f',
    'make_latest=true'
  )
}
