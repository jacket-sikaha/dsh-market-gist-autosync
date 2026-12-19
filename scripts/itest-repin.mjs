// Version advisor follow-through: a `switch` pins a dependency to another exact
// version in package.json. installRestoredDeps must then reconcile a copy that
// is already sitting in node_modules (otherwise the incompatible version stays
// on disk and the pin is only a claim). Everything else keeps the old rule:
// a present copy is left alone.
//
// pnpm itself is replaced by a tiny fake shim placed first in PATH, so the real
// pnpm is never invoked and nothing touches the network.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const lib = await import(pathToFileURL(join(here, '..', 'lib', 'index.js')).href)

let passed = 0
let failed = 0
function check(label, cond, detail) {
  if (cond) {
    passed += 1
  } else {
    failed += 1
    console.log(`FAIL: ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`)
  }
}

const sandbox = mkdtempSync(join(tmpdir(), 'gist-repin-'))
const fakeDir = join(sandbox, 'fake-bin')
mkdirSync(fakeDir, { recursive: true })
const logFile = join(sandbox, 'pnpm-calls.log')

const fakeScript = join(fakeDir, 'fake-pnpm.mjs')
writeFileSync(fakeScript, [
  "import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'",
  "import { join } from 'node:path'",
  "const log = process.env.GMP_FAKE_LOG",
  "const args = process.argv.slice(2)",
  "if (log) appendFileSync(log, JSON.stringify({ cwd: process.cwd(), args }) + '\\n')",
  "const cwd = process.cwd()",
  "const manifestPath = join(cwd, 'package.json')",
  "const raw = existsSync(manifestPath) ? readFileSync(manifestPath, 'utf8') : '{}'",
  "const manifest = JSON.parse(raw)",
  "const deps = manifest.dependencies ?? {}",
  "const exact = /^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$/",
  "const writeInstalled = (name, version) => {",
  "  const dir = join(cwd, 'node_modules', ...name.split('/'))",
  "  mkdirSync(dir, { recursive: true })",
  "  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }, null, 2) + '\\n')",
  "}",
  "const command = args[0]",
  "if (command === 'install') {",
  "  if (process.env.GMP_FAKE_FAIL_INSTALL === '1') { process.stderr.write('ERR_PNPM_FAKE install refused\\n'); process.exit(1) }",
  "  // Like real pnpm: reconcile node_modules to whatever exact versions the manifest names.",
  "  for (const [name, spec] of Object.entries(deps)) if (typeof spec === 'string' && exact.test(spec)) writeInstalled(name, spec)",
  "  process.stdout.write('Progress: resolved 1, reused 0, downloaded 1, added 1, done\\n')",
  "  process.exit(0)",
  "}",
  "if (command === 'add') {",
  "  const target = args[1] ?? ''",
  "  const at = target.lastIndexOf('@')",
  "  if (at <= 0) process.exit(1)",
  "  const name = target.slice(0, at)",
  "  const version = target.slice(at + 1)",
  "  writeInstalled(name, version)",
  "  // Like real pnpm: rewrite the manifest with the save prefix (caret by default, exact with --save-exact).",
  "  if (manifest.dependencies && exact.test(version)) {",
  "    manifest.dependencies[name] = args.includes('--save-exact') ? version : '^' + version",
  "    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\\n')",
  "  }",
  "  process.exit(0)",
  "}",
  "process.exit(0)",
].join('\n'), 'utf8')
writeFileSync(join(fakeDir, 'pnpm.cmd'), '@echo off\r\nnode "%~dp0fake-pnpm.mjs" %*\r\nexit /b %ERRORLEVEL%\r\n', 'utf8')
writeFileSync(join(fakeDir, 'pnpm'), '#!/bin/sh\nexec node "$(dirname "$0")/fake-pnpm.mjs" "$@"\n', 'utf8')
try { chmodSync(join(fakeDir, 'pnpm'), 0o755) } catch { /* Windows: the .cmd shim is used */ }
process.env.PATH = `${fakeDir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH ?? ''}`
process.env.GMP_FAKE_LOG = logFile

function makeRoot(label, dependencies, installed) {
  const root = join(sandbox, label)
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, 'package.json'), JSON.stringify({
    name: 'dsh-profile-desktop',
    dependencies,
    dsh: { profile: { bundles: Object.keys(dependencies) } },
  }, null, 2) + '\n', 'utf8')
  for (const [name, version] of Object.entries(installed)) {
    const dir = join(root, 'node_modules', ...name.split('/'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version }, null, 2) + '\n', 'utf8')
  }
  return root
}
const installedVersion = (root, name) => JSON.parse(readFileSync(join(root, 'node_modules', ...name.split('/'), 'package.json'), 'utf8')).version
const manifestDeps = (root) => JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).dependencies
const clearLog = () => writeFileSync(logFile, '', 'utf8')
const readLog = () => existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []

// 1. switch: already-installed incompatible copy is replaced by the pinned version
{
  const root = makeRoot('a', { '@iris/old': '1.9.0' }, { '@iris/old': '2.1.0' })
  clearLog()
  const outcome = await lib.installRestoredDeps(root, undefined, ['@iris/old'])
  const calls = readLog()
  check('A: install reported success', outcome.installed === true, outcome.summary)
  check('A: the pinned plugin is reported as (re)installed', JSON.stringify(outcome.installedNames) === JSON.stringify(['@iris/old']), outcome.installedNames)
  check('A: node_modules now holds the pinned version', installedVersion(root, '@iris/old') === '1.9.0', installedVersion(root, '@iris/old'))
  check('A: manifest still names the exact pin', manifestDeps(root)['@iris/old'] === '1.9.0', manifestDeps(root))
  check('A: exactly one pnpm install ran', calls.length === 1 && calls[0].args[0] === 'install', calls)
}

// 2. no switch advice: a present copy is left alone (old rule unchanged)
{
  const root = makeRoot('b', { '@iris/old': '1.9.0' }, { '@iris/old': '2.1.0' })
  clearLog()
  const outcome = await lib.installRestoredDeps(root)
  check('B: reports already installed', outcome.summary.includes('依赖均已安装'), outcome.summary)
  check('B: nothing reported as installed', outcome.installedNames.length === 0, outcome.installedNames)
  check('B: present copy untouched', installedVersion(root, '@iris/old') === '2.1.0', installedVersion(root, '@iris/old'))
  check('B: no pnpm process spawned', readLog().length === 0, readLog())
}

// 3. switch whose pin already matches what is installed: nothing to do
{
  const root = makeRoot('c', { '@iris/old': '1.9.0' }, { '@iris/old': '1.9.0' })
  clearLog()
  const outcome = await lib.installRestoredDeps(root, undefined, ['@iris/old'])
  check('C: reports already installed', outcome.summary.includes('依赖均已安装'), outcome.summary)
  check('C: no pnpm process spawned', readLog().length === 0, readLog())
  check('C: version stays at the pin', installedVersion(root, '@iris/old') === '1.9.0')
}

// 4. only the switched name is repinned; other present copies stay as they are
{
  const root = makeRoot('d', { '@iris/old': '1.9.0', '@iris/other': '^3.0.0' }, { '@iris/old': '2.1.0', '@iris/other': '3.5.0' })
  clearLog()
  const outcome = await lib.installRestoredDeps(root, undefined, ['@iris/old'])
  check('D: only the switched plugin is touched', JSON.stringify(outcome.installedNames) === JSON.stringify(['@iris/old']), outcome.installedNames)
  check('D: switched plugin moved to the pin', installedVersion(root, '@iris/old') === '1.9.0')
  check('D: unrelated present plugin kept', installedVersion(root, '@iris/other') === '3.5.0', installedVersion(root, '@iris/other'))
}

// 5. slow path (one-shot install fails): pnpm add keeps the pin exact
{
  const root = makeRoot('e', { '@iris/old': '1.9.0' }, { '@iris/old': '2.1.0' })
  clearLog()
  process.env.GMP_FAKE_FAIL_INSTALL = '1'
  let outcome
  try {
    outcome = await lib.installRestoredDeps(root, undefined, ['@iris/old'])
  } finally {
    delete process.env.GMP_FAKE_FAIL_INSTALL
  }
  const calls = readLog()
  const addCall = calls.find((c) => c.args[0] === 'add')
  check('E: slow path ran pnpm add', Boolean(addCall), calls)
  check('E: add targets name@pin', Boolean(addCall) && addCall.args[1] === '@iris/old@1.9.0', addCall)
  check('E: add asks pnpm to save exact', Boolean(addCall) && addCall.args.includes('--save-exact'), addCall)
  check('E: install succeeded through the slow path', outcome.installed === true && JSON.stringify(outcome.installedNames) === JSON.stringify(['@iris/old']), outcome)
  check('E: node_modules holds the pin', installedVersion(root, '@iris/old') === '1.9.0')
  check('E: manifest still exact (not caret-widened)', manifestDeps(root)['@iris/old'] === '1.9.0', manifestDeps(root))
}

console.log(`itest-repin: ${passed} assertions passed${failed > 0 ? `, ${failed} failed` : ''}`)
process.exit(failed > 0 ? 1 : 0)
