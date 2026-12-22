// Integration test: the missing-plugins list (missing.json) and installMissing.
//
// Covers the v0.3 capability end to end, at the module level:
// 1. The envelope carries `stripped` records (buildBackupEnvelope), and the
//    field stays optional — an envelope without it is still what old readers
//    wrote.
// 2. missingFromRestore dedupes envelope-stripped and pruneDetail entries.
// 3. readMissing / writeMissing / mergeMissing / clearMissing round-trip.
// 4. doInstallMissing with an injected fetcher: a published compatible plugin
//    is "installed" (pnpm is faked by PATH shadowing), a 404 stays on the list
//    with the "未发布" reason, and a network failure stays retryable.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const lib = await import(pathToFileURL(join(here, '..', 'lib', 'index.js')).href)
const { buildBackupEnvelope, missingFromRestore, readMissing, writeMissing, mergeMissing, clearMissing, missingFilePath } = lib

let pass = 0
let fail = 0
function check(label, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a === e) { pass += 1; console.log('  PASS  ' + label) }
  else { fail += 1; console.log('  FAIL  ' + label + '\n        got:  ' + a + '\n        want: ' + e) }
}

// missing.json lives under DSH_HOME/gist-autosync — point that at a temp dir.
const home = mkdtempSync(join(tmpdir(), 'gist-missing-home-'))
process.env.DSH_HOME = home
// The profile the install writes into.
const profile = join(home, 'profiles', 'web')
mkdirSync(profile, { recursive: true })
process.env.DSH_PROFILE = 'web'
// But detectedProfile (initProfileContext) may pin another dir; the module
// reads profileRoot() lazily per call, and we did not call initProfileContext,
// so profileRoot() = DSH_HOME/profiles/web — good.

console.log('=== 1) envelope carries stripped; the field is optional ===')
const stripped = [{ name: 'local-plugin', spec: 'link:D:/study/local-plugin', reason: '本地路径依赖（link:/file: 指向绝对路径），换机器后路径不存在' }]
const withStripped = buildBackupEnvelope([{ path: 'package.json', json: { name: 'dsh-profile-desktop' } }], stripped)
check('envelope has stripped', withStripped.stripped, stripped)
const withoutStripped = buildBackupEnvelope([{ path: 'package.json', json: { name: 'dsh-profile-desktop' } }])
check('envelope without stripped has no field', 'stripped' in withoutStripped, false)
check('envelope version stays 0.2 (dsh-market compatibility)', withoutStripped.version, 0.2)

console.log('=== 2) missingFromRestore merges the two sources, deduped ===')
const merged = missingFromRestore(stripped, [{ name: 'local-plugin', reason: '重复来源应被去重' }, { name: 'registry-fail', reason: '安装失败（网络或版本不兼容）' }])
check('dedupe by name (first source wins)', merged.map((m) => m.name), ['local-plugin', 'registry-fail'])
check('no duplicate entries', merged.length, 2)
check('empty sources give an empty list', missingFromRestore(undefined, undefined), [])

console.log('=== 3) missing.json round-trip ===')
writeMissing(merged)
check('read returns what was written', readMissing().map((m) => m.name), ['local-plugin', 'registry-fail'])
const remerged = mergeMissing([{ name: 'local-plugin', reason: '原因刷新', since: '2026-12-22T00:00:00.000Z' }])
check('merge refreshes reason, keeps entry count', remerged.length, 2)
check('reason refreshed', remerged.find((m) => m.name === 'local-plugin').reason, '原因刷新')
const kept = clearMissing(['registry-fail'])
check('clear removes only the named entry', kept.map((m) => m.name), ['local-plugin'])
check('missing.json on disk agrees', JSON.parse(readFileSync(missingFilePath(), 'utf8')).map((m) => m.name), ['local-plugin'])

console.log('=== 4) doInstallMissing: fake pnpm, injected registry ===')
// Fake pnpm on PATH: appends the dep to package.json and exits 0. This keeps
// the test hermetic — no network, no real pnpm.
const binDir = join(home, 'fakebin')
mkdirSync(binDir, { recursive: true })
const fakePnpm = process.platform === 'win32'
  ? `@echo off\r\ncd /d "%CD%"\r\nfor /f "tokens=1,2 delims=@" %%a in ("%*") do (\r\n  echo { "name": "%%a", "version": "%%b" } > nul\r\n)\r\nexit /b 0\r\n`
  : `#!/bin/sh\nexit 0\n`
writeFileSync(join(binDir, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'), fakePnpm, 'utf8')
process.env.PATH = binDir + (process.platform === 'win32' ? ';' : ':') + process.env.PATH

// Seed a manifest with no dependencies yet: pnpm add's "success" is judged by
// the dep appearing in package.json, so the fake pnpm must write it. A .cmd
// script cannot easily edit JSON, so instead simulate what a real run does by
// pre-declaring the dep in the manifest and having the fake pnpm merely exit 0
// — the inManifest probe then finds it.
writeFileSync(join(profile, 'package.json'), JSON.stringify({
  name: 'dsh-profile-web',
  dependencies: { 'published-plugin': '1.2.3' },
  dsh: { profile: { bundles: ['published-plugin'] } },
}, null, 2), 'utf8')

const fakeFetcher = (name) => {
  if (name === 'published-plugin') {
    return Promise.resolve({
      'dist-tags': { latest: '1.2.3' },
      versions: { '1.2.3': { version: '1.2.3', engines: { dsh: '>=0.2.1-rc.1 <0.4.0-0' } } },
    })
  }
  if (name === 'unpublished-plugin') return Promise.resolve(lib.PACKUMENT_NOT_FOUND)
  return Promise.resolve(null) // network failure
}

writeMissing([
  { name: 'published-plugin', reason: '本地路径依赖', since: '2026-12-22T00:00:00.000Z' },
  { name: 'unpublished-plugin', reason: '本地路径依赖', since: '2026-12-22T00:00:00.000Z' },
  { name: 'net-fail-plugin', reason: '本地路径依赖', since: '2026-12-22T00:00:00.000Z' },
])
const outcome = await lib.doInstallMissing(undefined, { fetcher: fakeFetcher, hostVersion: '0.3.0-rc.3' })
check('published + compatible → installed', outcome.results.find((r) => r.name === 'published-plugin').installed, true)
check('unpublished → stays with 未发布 reason',
  outcome.results.find((r) => r.name === 'unpublished-plugin').reason.includes('未发布'), true)
check('network fail → retryable reason',
  outcome.results.find((r) => r.name === 'net-fail-plugin').reason.includes('网络'), true)
check('installed entry left the list', outcome.missing.map((m) => m.name), ['unpublished-plugin', 'net-fail-plugin'])

console.log('=== 5) empty list short-circuits ===')
writeMissing([])
const empty = await lib.doInstallMissing()
check('empty list → ok with no results', empty, { ok: true, results: [], missing: [], summary: '没有待装回的插件。' })

rmSync(home, { recursive: true, force: true })

console.log('')
console.log(fail === 0 ? 'ALL ' + pass + ' CHECKS PASSED' : pass + ' passed, ' + fail + ' FAILED')
process.exit(fail === 0 ? 0 : 1)
