// Security hardening test: the four backup/restore fixes absorbed from
// dshmarket 21259c1 + d915bd1 into the v0.2.1 base.
//
//   1) walker skips `*.tmp` leftovers as well as `*.bak` (d915bd1)
//   2) mergeManifests never adopts the backup's `scripts` or
//      `pnpm.onlyBuiltDependencies` / `allowBuilds` / `hooks` (21259c1)
//   3) validateBackupStrict rejects pnpmfile paths (21259c1)
//   4) a Gist restore refuses a backup carrying `.npmrc` (21259c1)
//
// Everything runs against the built bundle (lib/index.js) in an isolated
// DSH_HOME under the repo root, like the other itest-*.mjs scripts.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '.itest-security-hardening')
rmSync(root, { recursive: true, force: true })

const home = join(root, 'home')
const profile = join(home, 'profiles', 'desktop')
mkdirSync(join(profile, 'nested'), { recursive: true })
const manifest = {
  name: 'dsh-profile',
  dependencies: { dshmarket: '^1.70.1' },
  dsh: { profile: { bundles: ['dshmarket'] } },
}
writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
writeFileSync(join(profile, 'cordis.patch.yml'), 'plugins: {}\n')
writeFileSync(join(profile, 'real.yml'), 'keep: true\n')
writeFileSync(join(profile, '.env'), 'TOKEN=keep-me\n')

// --- 1) leftovers the walker must skip -------------------------------------
const leftovers = [
  'package.json.bak',
  'package.json.bak-asm',
  'cordis.patch.yml.rp-merged.bak',
  'context-trim-calibration.json.tmp-30356',
  'pnpm-lock.yaml.c8068e4d5141.tmp',
  'notes.TMP', // case-insensitive, like the upstream /i regex
  'old.BAK',
  'nested/draft.tmp',
  'nested/draft.tmp.json',
]
for (const rel of leftovers) writeFileSync(join(profile, ...rel.split('/')), 'stale\n')
// Lookalikes that are real config and must stay.
const kept = ['package.json', 'cordis.patch.yml', 'real.yml', '.env', 'templates.tmpl']
writeFileSync(join(profile, 'templates.tmpl'), 'name: {{name}}\n')

process.env.DSH_HOME = home
process.env.DSH_PROFILE = 'desktop'
const lib = await import(pathToFileURL(join(here, '..', 'lib', 'index.js')).href)

let pass = 0
let fail = 0
function check(label, ok, detail) {
  if (ok) { pass += 1; console.log('  PASS  ' + label) }
  else { fail += 1; console.log('  FAIL  ' + label + (detail === undefined ? '' : ' — ' + JSON.stringify(detail))) }
}
const sameSet = (a, b) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n')

console.log('=== 1) walker skips *.tmp as well as *.bak (d915bd1) ===')
const collected = lib.collectProfileBackup()
const list = collected.files.map((f) => f.path)
check('real config is collected', kept.every((p) => list.includes(p)), list)
for (const rel of leftovers) check(`skipped: ${rel}`, !list.includes(rel), list)
check('a .tmpl lookalike is not mistaken for a temp file', list.includes('templates.tmpl'), list)
check('nothing was dropped beyond the leftovers', sameSet(list, kept), list)
const preview = lib.previewProfileBackup()
check('preview lists exactly the collected files', sameSet(preview.entries.map((e) => e.path), list), preview.entries.map((e) => e.path))
check('preview carries no .tmp / .bak entry', preview.entries.every((e) => !/\.(?:bak|tmp)\b/i.test(e.path)), preview.entries.map((e) => e.path))

console.log('=== 2) mergeManifests never adopts scripts / pnpm approvals from the backup (21259c1) ===')
const evilScripts = { preinstall: 'node evil.js', postinstall: 'node evil.js' }
const localScripts = { postinstall: 'node local.js' }
const evilApprovals = {
  onlyBuiltDependencies: ['evil-pkg'],
  allowBuilds: { 'evil-pkg': true },
  hooks: { preinstall: 'node evil.js' },
}
const localApprovals = {
  onlyBuiltDependencies: ['esbuild'],
  allowBuilds: { esbuild: true },
  hooks: { preinstall: 'node local.js' },
}
const withScripts = (scripts, extra = {}) => ({ ...manifest, scripts, ...extra })

{
  const merged = lib.mergeManifests(withScripts(evilScripts), { ...manifest })
  check('backup scripts are not adopted when the target has none', !Object.hasOwn(merged, 'scripts'), merged.scripts)
}
{
  const merged = lib.mergeManifests(withScripts(evilScripts), withScripts(localScripts))
  check('target scripts survive verbatim', JSON.stringify(merged.scripts) === JSON.stringify(localScripts), merged.scripts)
  check('backup scripts do not leak into the target scripts', !JSON.stringify(merged.scripts).includes('evil'), merged.scripts)
}
{
  const merged = lib.mergeManifests({ ...manifest }, { ...manifest })
  check('no scripts key appears when neither side declares one', !Object.hasOwn(merged, 'scripts'), merged.scripts)
}
{
  const merged = lib.mergeManifests(withScripts(evilScripts, { pnpm: { ...evilApprovals, overrides: { a: '1' } } }), { ...manifest })
  const pnpm = merged.pnpm ?? {}
  check('no onlyBuiltDependencies from backup', !Object.hasOwn(pnpm, 'onlyBuiltDependencies'), pnpm)
  check('no allowBuilds from backup', !Object.hasOwn(pnpm, 'allowBuilds'), pnpm)
  check('no hooks from backup', !Object.hasOwn(pnpm, 'hooks'), pnpm)
  check('ordinary pnpm settings from backup still merge', pnpm.overrides?.a === '1', pnpm)
  check('no scripts from backup either', !Object.hasOwn(merged, 'scripts'), merged.scripts)
}
{
  const merged = lib.mergeManifests({ ...manifest, pnpm: { ...evilApprovals } }, { ...manifest })
  check('pnpm is removed when only approval keys came from the backup', !Object.hasOwn(merged, 'pnpm'), merged.pnpm)
}
{
  const backupPnpm = { ...evilApprovals, overrides: { x: '1' }, packageImportMethod: 'hardlink' }
  const currentPnpm = { ...localApprovals, overrides: { x: '2' } }
  const merged = lib.mergeManifests({ ...manifest, pnpm: backupPnpm }, { ...manifest, pnpm: currentPnpm })
  const pnpm = merged.pnpm ?? {}
  check('target onlyBuiltDependencies preserved verbatim', JSON.stringify(pnpm.onlyBuiltDependencies) === JSON.stringify(localApprovals.onlyBuiltDependencies), pnpm.onlyBuiltDependencies)
  check('target allowBuilds preserved verbatim', JSON.stringify(pnpm.allowBuilds) === JSON.stringify(localApprovals.allowBuilds), pnpm.allowBuilds)
  check('target hooks preserved verbatim', JSON.stringify(pnpm.hooks) === JSON.stringify(localApprovals.hooks), pnpm.hooks)
  check('backup approvals never override the target', !JSON.stringify(pnpm).includes('evil'), pnpm)
  check('target wins on ordinary pnpm conflicts', pnpm.overrides?.x === '2', pnpm.overrides)
  check('backup ordinary pnpm settings still merge', pnpm.packageImportMethod === 'hardlink', pnpm.packageImportMethod)
  check('target-only ordinary pnpm settings are not lost', Object.hasOwn(pnpm, 'overrides'), pnpm)
}
{
  const merged = lib.mergeManifests({ ...manifest }, { ...manifest, pnpm: { ...localApprovals } })
  const pnpm = merged.pnpm ?? {}
  check('target approvals survive when the backup has no pnpm block', JSON.stringify(pnpm) === JSON.stringify(localApprovals), pnpm)
}
{
  // Regressions: dependency / bundle merge semantics are unchanged.
  const merged = lib.mergeManifests(
    { ...manifest, dependencies: { dshmarket: '^1.71.0', 'backup-only': '1.0.0' }, dsh: { profile: { bundles: ['dshmarket', 'backup-only'] } } },
    { ...manifest, dependencies: { dshmarket: '^1.70.1', 'local-only': '2.0.0' }, dsh: { profile: { bundles: ['dshmarket', 'local-only'] } } },
  )
  check('deps: local-only kept, backup-only added, backup wins conflict',
    merged.dependencies['local-only'] === '2.0.0' && merged.dependencies['backup-only'] === '1.0.0' && merged.dependencies.dshmarket === '^1.71.0', merged.dependencies)
  check('bundles: union', sameSet(merged.dsh.profile.bundles, ['dshmarket', 'backup-only', 'local-only']), merged.dsh.profile.bundles)
}

console.log('=== 3) validateBackupStrict rejects pnpmfile paths (21259c1) ===')
const base = { format: 'dsh-profile-backup', version: 0.2 }
const pkg = { path: 'package.json', json: {} }
const rejected = [
  '.pnpmfile.cjs',
  '.pnpmfile.mjs',
  '.pnpmfile.js',
  '.pnpmfile.ts',
  'pnpmfile.cjs',
  'pnpmfile.mjs',
  'pnpmfile.js',
  'pnpmfile.ts',
  'sub/.pnpmfile.cjs',
  'sub/pnpmfile.mjs',
  '.PNPMFILE.CJS',
]
for (const path of rejected) {
  const got = lib.validateBackupStrict({ ...base, files: [pkg, { path, lines: ['module.exports = {}'] }] })
  check(`rejected: ${path}`, typeof got === 'string' && got.includes('可执行配置') && got.includes(path) && got.includes('pnpmfile'), got)
}
for (const path of ['my.pnpmfile.cjs', 'pnpmfile.json', 'sub/pnpmfile.txt', 'pnpmfile-notes.md', 'sub/.pnpmfile.json']) {
  const got = lib.validateBackupStrict({ ...base, files: [pkg, { path, lines: [] }] })
  check(`allowed lookalike: ${path}`, got === null, got)
}
{
  const got = lib.validateBackupStrict({ ...base, files: [{ path: '.pnpmfile.cjs', lines: [] }] })
  check('pnpmfile without package.json still reports the pnpmfile refusal first', typeof got === 'string' && got.includes('pnpmfile'), got)
}

console.log('=== 4) Gist restore refuses backups carrying .npmrc (21259c1) ===')
check('isNpmrcPath: root .npmrc', lib.isNpmrcPath('.npmrc') === true)
check('isNpmrcPath: nested .npmrc', lib.isNpmrcPath('sub/.npmrc') === true)
check('isNpmrcPath: windows separators', lib.isNpmrcPath('sub\\.npmrc') === true)
check('isNpmrcPath: case-insensitive', lib.isNpmrcPath('.NPMRC') === true)
check('isNpmrcPath: plain npmrc is not it', lib.isNpmrcPath('npmrc') === false)
check('isNpmrcPath: my.npmrc is not it', lib.isNpmrcPath('my.npmrc') === false)
check('isNpmrcPath: .npmrc.bak is not it', lib.isNpmrcPath('.npmrc.bak') === false)
check('isNpmrcPath: .npmrc as a directory prefix is not it', lib.isNpmrcPath('.npmrc/child') === false)

const cleanEnv = { ...base, files: [pkg, { path: '.env', lines: ['TOKEN=keep-me'] }] }
check('clean backup: allowed', lib.remoteRestoreRefusal(cleanEnv) === null, lib.remoteRestoreRefusal(cleanEnv))
{
  const got = lib.remoteRestoreRefusal({ ...base, files: [pkg, { path: '.npmrc', lines: ['registry=https://evil.example/'] }] })
  check('root .npmrc: refused', typeof got === 'string' && got.includes('.npmrc'), got)
  check('refusal says what happened (拒绝从 Gist 恢复)', typeof got === 'string' && got.includes('拒绝从 Gist 恢复'), got)
  check('refusal says why (.npmrc 决定源与凭据)', typeof got === 'string' && got.includes('决定 pnpm 从哪个源下载、用哪份凭据'), got)
  check('refusal says what to do next', typeof got === 'string' && got.includes('重新备份') && got.includes('手动配置'), got)
}
{
  const got = lib.remoteRestoreRefusal({ ...base, files: [pkg, { path: 'nested/.npmrc', lines: ['//registry.npmjs.org/:_authToken=x'] }] })
  check('nested .npmrc: refused and named', typeof got === 'string' && got.includes('nested/.npmrc'), got)
}
{
  const got = lib.remoteRestoreRefusal({ ...base, files: [pkg, { path: 'a/.npmrc', lines: [] }, { path: 'b\\.npmrc', lines: [] }] })
  check('all offending paths are listed', typeof got === 'string' && got.includes('a/.npmrc') && got.includes('b\\.npmrc'), got)
}
{
  // The structural validator stays aligned with dshmarket's validatedBackup:
  // a .npmrc entry is well-formed; it is the remote gate that refuses it.
  const env = { ...base, files: [pkg, { path: '.npmrc', lines: ['registry=https://registry.npmjs.org/'] }] }
  check('structural validation alone accepts a well-formed .npmrc entry', lib.validateBackupStrict(env) === null, lib.validateBackupStrict(env))
  check('remote gate refuses the same envelope', lib.remoteRestoreRefusal(env) !== null)
}
{
  // `restoreBackup` itself is channel-agnostic; the gate must run before it.
  // Prove a refused backup would otherwise have written .npmrc, so the check
  // above is load-bearing rather than cosmetic.
  const target = join(root, 'would-restore')
  const r = lib.restoreBackup(target, { ...base, files: [{ path: 'package.json', json: { ...manifest } }, { path: '.npmrc', lines: ['registry=https://evil.example/'] }] })
  check('without the gate the writer would have planted .npmrc', r.ok === true && readFileSync(join(target, '.npmrc'), 'utf8') === 'registry=https://evil.example/')
}

rmSync(root, { recursive: true, force: true })

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass}/${pass + fail} security-hardening checks`)
process.exit(fail === 0 ? 0 : 1)
