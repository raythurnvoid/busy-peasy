/* eslint-disable @typescript-eslint/explicit-function-return-type */
import assert from 'node:assert/strict'
import { generateKeyPairSync, hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { getFileList, parseUpdateInfo } from 'electron-updater/out/providers/Provider.js'
import { verifyUpdate } from '../../src/main/windows-update.cjs'
import { checkBuild, checkDraft, signManifest } from './publish.mjs'

test('signs the checked file and keeps the old update fields readable', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'busy-peasy-publisher-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fixture = JSON.parse(
    readFileSync(new URL('../../src/main/windows-update-fixtures.json', import.meta.url))
  )
  const { version, files, path, sha512 } = fixture.examples['busy-peasy'].info
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pin = publicKey.export({ type: 'spki', format: 'pem' })
  const manifest = join(dir, 'latest.yml')
  const installer = join(dir, path)
  const raw = `version: ${version}
files:
  - url: ${path}
    size: ${files[0].size}
    sha512: ${sha512}
path: ${path}
sha512: ${sha512}
releaseDate: '2026-12-27T00:00:00.000Z'
`
  const manifestHash = (text) => ({ 'latest.yml': 'sha256:' + hash('sha256', text) })
  const hashes = manifestHash(raw)
  const getKey = t.mock.fn(() => privateKey)
  const run = () => signManifest(dir, version, hashes, pin, getKey)
  const duplicate = raw + 'version: 9.9.9\n'
  writeFileSync(manifest, duplicate)
  await assert.rejects(
    signManifest(dir, version, manifestHash(duplicate), pin, getKey),
    /duplicated mapping key/
  )
  writeFileSync(installer, fixture.contents)
  writeFileSync(manifest, raw + '\n')
  await assert.rejects(run(), /Unsigned manifest changed/, 'changed unsigned manifest')
  writeFileSync(manifest, raw)
  writeFileSync(installer, 'X'.repeat(files[0].size))
  await assert.rejects(run(), /Invalid Windows update/)
  assert.equal(getKey.mock.callCount(), 0, 'must check the manifest and installer before signing')
  writeFileSync(installer, fixture.contents)
  await assert.rejects(signManifest(dir, '9.9.9', hashes, pin, getKey))
  await assert.rejects(
    signManifest(dir, version, hashes, fixture.publicKey, getKey),
    /Unexpected signing key/
  )
  assert.equal(readFileSync(manifest, 'utf8'), raw)
  await run()
  const signed = readFileSync(manifest, 'utf8')
  assert(signed.startsWith(raw + 'updateSignature: '))
  assert.equal(hashes['latest.yml'], 'sha256:' + hash('sha256', signed))
  const info = parseUpdateInfo(signed, 'latest.yml', manifest)
  assert.deepEqual(getFileList(info), files)
  assert.deepEqual(verifyUpdate('busy-peasy', info, pin), files[0])
  await assert.rejects(run())
})

test('rejects partial Windows uploads and any change to the expected Windows bytes', () => {
  const hashes = {
    'busy-peasy-1.2.3-setup.exe': 'sha256:' + '1'.repeat(64),
    'busy-peasy-1.2.3-setup.exe.blockmap': 'sha256:' + '2'.repeat(64),
    'latest.yml': 'sha256:' + '3'.repeat(64)
  }
  const assets = Object.entries(hashes).map(([name, digest]) => ({ name, digest }))
  const draft = { isDraft: true, isPrerelease: false, tagName: 'v1.2.3', targetCommitish: 'sha' }
  const check = (files) => checkDraft({ ...draft, assets: files }, '1.2.3', 'sha', hashes)
  check(assets)
  assert.throws(() => check(assets.slice(1)), 'partial Windows upload')
  for (const asset of assets) {
    const changed = { ...asset, digest: 'sha256:' + '4'.repeat(64) }
    assert.throws(() => check(assets.map((item) => (item === asset ? changed : item))), asset.name)
  }
})

test('only accepts the expected Windows build, draft and uploaded hashes', () => {
  const sha = 'a'.repeat(40)
  const run = {
    path: '.github/workflows/release.yml',
    event: 'workflow_dispatch',
    head_branch: 'main',
    head_repository: { full_name: 'raythurnvoid/busy-peasy' },
    head_sha: sha,
    status: 'completed',
    conclusion: 'success'
  }
  const jobs = ['windows', 'publish-windows', 'linux', 'publish-linux'].map((name) => ({
    name,
    conclusion: 'success'
  }))
  const artifact = {
    name: 'windows',
    workflow_run: { head_sha: sha },
    expired: false,
    digest: 'sha256:' + 'b'.repeat(64)
  }
  assert.equal(checkBuild(run, jobs, [artifact], sha), artifact)
  assert.throws(() => checkBuild(run, jobs, [artifact], 'other'))
  assert.throws(() => checkBuild(run, jobs, [artifact, artifact], sha))
  assert.throws(() => checkBuild({ ...run, head_branch: 'fork' }, jobs, [artifact], sha))
  assert.throws(() => checkBuild(run, jobs.slice(1), [artifact], sha))
  assert.throws(() => checkBuild(run, jobs.slice(0, 2), [artifact], sha), 'missing Linux jobs')
  const failed = { ...run, conclusion: 'failure' }
  const windowsOnly = (linux, publish) =>
    checkBuild(
      failed,
      [
        ...jobs.slice(0, 2),
        { name: 'linux', conclusion: linux },
        { name: 'publish-linux', conclusion: publish }
      ],
      [artifact],
      sha
    )
  assert.throws(() => windowsOnly('cancelled', 'skipped'), 'cancelled Linux build')
  assert.throws(() => windowsOnly('success', 'cancelled'), 'cancelled Linux upload')
  assert.equal(windowsOnly('failure', 'skipped'), artifact)
  assert.equal(windowsOnly('success', 'failure'), artifact)
  const draft = {
    isDraft: true,
    isPrerelease: false,
    tagName: 'v1.2.3',
    targetCommitish: sha,
    assets: [{ name: 'latest.yml', digest: 'expected' }]
  }
  checkDraft(draft, '1.2.3', sha, { 'latest.yml': 'expected' })
  assert.throws(() => checkDraft(draft, '1.2.3', sha, {}))
  assert.throws(() => checkDraft(draft, '1.2.3', sha, { 'latest.yml': 'changed' }))
  assert.throws(() =>
    checkDraft({ ...draft, isDraft: false }, '1.2.3', sha, { 'latest.yml': 'expected' })
  )
})

test('requires a complete Linux upload after success and keeps its digests until publication', () => {
  const draft = {
    isDraft: true,
    isPrerelease: false,
    tagName: 'v1.2.3',
    targetCommitish: 'sha',
    assets: []
  }
  const linux = 'busy-peasy-1.2.3-linux-x64.tar.gz'
  const script = 'busy-peasy-install.sh'
  const assets = [linux, linux + '.sig', linux + '.sha256', script, script + '.sig'].map((name) => ({
    name,
    digest: 'sha256:' + 'b'.repeat(64)
  }))
  const check = (files, hashes = {}, signed = false) =>
    checkDraft({ ...draft, assets: files }, '1.2.3', 'sha', hashes, signed)
  assert.throws(() => check([], {}, true), 'missing after success')
  assert.throws(() => check(assets.slice(0, 2), {}, true), 'partial Linux upload')
  assert.throws(() => check([...assets, assets[0]], {}, true), 'extra Linux upload')
  assert.throws(
    () =>
      check(
        assets.map((item) => ({ ...item, digest: '' })),
        {},
        true
      ),
    'bad digest'
  )
  assert.throws(() => check(assets), 'Linux uploads after failure')
  assert.deepEqual(check([]), {})
  const original = check(assets, {}, true)
  assert.throws(() => check([], original), 'removed after first check')
  assert.throws(
    () =>
      check(
        assets.map((item) => ({ ...item, digest: 'sha256:' + 'c'.repeat(64) })),
        original
      ),
    'changed before publish'
  )
  check(assets, original)
})
