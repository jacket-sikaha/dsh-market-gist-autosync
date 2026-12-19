// Integration test: the version advisor shared by backup and restore.
// Pure functions against lib/index.js — no network, fake registry fetchers.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const libUrl = pathToFileURL(join(here, '..', 'lib', 'index.js')).href
const {
  manifestFacts,
  hostCompatibility,
  publishedVersions,
  resolveSpec,
  newestCompatible,
  planBackup,
  planRestore,
  applyBackupAdvice,
  applyRestoreAdvice,
  PACKUMENT_NOT_FOUND,
} = await import(libUrl)

let passed = 0
function ok(cond, label) {
  assert.ok(cond, label)
  passed += 1
}
function eq(actual, expected, label) {
  assert.deepEqual(actual, expected, label)
  passed += 1
}

const HOST = '0.3.0'
const fits = { engines: { dsh: '^0.3.0' } }
const tooNew = { engines: { dsh: '^0.4.0' } }
function packument(versions, latest) {
  const names = Object.keys(versions)
  return { name: 'x', 'dist-tags': { latest: latest ?? names[names.length - 1] }, versions }
}
function manifest(name, version, extra) {
  return { name, version, ...(extra || {}) }
}

// --- 1) manifest facts -------------------------------------------------------
{
  const f = manifestFacts({
    version: '1.0.0',
    engines: { dsh: '^0.3.0' },
    dsh: { engines: { dsh: '^9.0.0' } },
    peerDependencies: { '@deepseek-ai/dsh': '^0.3.0', lodash: '^4.0.0' },
    dependencies: { '@deepseek-ai/dsh-api': '^0.3.0', semver: '^7.0.0' },
  })
  eq(f.enginesDsh, '^0.3.0', 'top-level engines.dsh wins')
  eq(Object.keys(f.peerDependencies), ['@deepseek-ai/dsh'], 'only @deepseek-ai peers kept')
  eq(Object.keys(f.dependencies), ['@deepseek-ai/dsh-api'], 'only @deepseek-ai deps kept')
  const nested = manifestFacts({ dsh: { engines: { dsh: '>=0.2.0' } } })
  eq(nested.enginesDsh, '>=0.2.0', 'dsh.engines.dsh is read when top-level is absent')
}

// --- 2) host compatibility ---------------------------------------------------
{
  eq(hostCompatibility({ engines: { dsh: '^0.3.0' } }, HOST).status, 'compatible', 'engines fits')
  eq(hostCompatibility({ engines: { dsh: '^0.4.0' } }, HOST).status, 'incompatible', 'engines does not fit')
  eq(hostCompatibility({}, HOST).status, 'unknown', 'no declaration is unknown')
  eq(hostCompatibility({}, HOST).undeclared, true, 'no declaration flagged undeclared')
  eq(hostCompatibility(fits, null).status, 'unknown', 'no host version is unknown')
  eq(hostCompatibility({ peerDependencies: { '@deepseek-ai/dsh': '^0.3.0' } }, HOST).status, 'compatible', 'peer fits')
  eq(hostCompatibility({ peerDependencies: { '@deepseek-ai/dsh': '^0.4.0', '@deepseek-ai/dsh-api': '^0.3.0' } }, HOST).status, 'incompatible', 'peers are conjunctive')
  eq(hostCompatibility({ dependencies: { '@deepseek-ai/dsh-api': '^0.4.0' } }, HOST).status, 'incompatible', 'host-scoped dep counts too')
  eq(hostCompatibility({ engines: { dsh: '>=0.3.0' }, peerDependencies: { '@deepseek-ai/dsh': '^0.4.0' } }, HOST).status, 'compatible', 'engines supersedes peers')
  eq(hostCompatibility({ engines: { dsh: 'nonsense-range' } }, HOST).status, 'unknown', 'unparsable range is unknown')
  eq(hostCompatibility({ engines: { dsh: '^0.3.0-rc.1' } }, '0.3.0-rc.3').status, 'compatible', 'prerelease host is judged')
}

// --- 3) registry helpers -----------------------------------------------------
{
  const doc = packument({ '1.0.0': fits, '1.2.0': fits, '2.0.0': tooNew, '1.3.0-beta.1': fits }, '1.2.0')
  eq(publishedVersions(doc).map((v) => v.version), ['2.0.0', '1.3.0-beta.1', '1.2.0', '1.0.0'], 'published versions sorted newest first')
  eq(resolveSpec(doc, '^1.0.0'), '1.2.0', 'caret range resolves to newest stable match (prerelease not auto-picked)')
  eq(resolveSpec(doc, '1.0.0'), '1.0.0', 'exact version resolves')
  eq(resolveSpec(doc, 'latest'), '1.2.0', 'dist-tag resolves')
  eq(resolveSpec(doc, '^9.0.0'), null, 'unmatched range is null')
  eq(resolveSpec(doc, 'workspace:*'), null, 'workspace protocol is not a registry spec')
  eq(resolveSpec(doc, 'file:../x'), null, 'file protocol is not a registry spec')
  eq(newestCompatible(doc, HOST), '1.3.0-beta.1', 'newest explicitly compatible published version')
  eq(newestCompatible(packument({ '2.0.0': tooNew, '1.9.0': tooNew }), HOST), null, 'none compatible is null')
  eq(newestCompatible(packument({ '3.0.0': {} }), HOST), null, 'undeclared is never offered as a substitute')
}

// --- 4) backup advice --------------------------------------------------------
const profileDir = mkdtempSync(join(tmpdir(), 'dsh-advisor-'))
function install(name, json) {
  const dir = join(profileDir, 'node_modules', ...name.split('/'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify(json))
}
install('@scope/good', manifest('@scope/good', '1.2.0', fits))
install('@scope/unknown', manifest('@scope/unknown', '1.0.0'))
install('@scope/oldbad', manifest('@scope/oldbad', '2.0.0', tooNew))
install('@scope/nobest', manifest('@scope/nobest', '3.0.0', tooNew))
install('@scope/offline', manifest('@scope/offline', '4.0.0', tooNew))
install('@scope/missing-dep', manifest('@scope/missing-dep', '1.0.0', fits))

const registry = {
  '@scope/oldbad': packument({
    '2.0.0': manifest('@scope/oldbad', '2.0.0', tooNew),
    '1.6.0': manifest('@scope/oldbad', '1.6.0', tooNew),
    '1.5.0': manifest('@scope/oldbad', '1.5.0', fits),
    '1.4.0': manifest('@scope/oldbad', '1.4.0', fits),
  }),
  '@scope/nobest': packument({
    '3.0.0': manifest('@scope/nobest', '3.0.0', tooNew),
    '2.0.0': manifest('@scope/nobest', '2.0.0', tooNew),
  }),
}
const fetcher = async (name) => registry[name] ?? null
const backupPlugins = [
  { name: 'host-tool', version: '' },
  { name: '@scope/good', version: '^1.0.0' },
  { name: '@scope/unknown', version: '^1.0.0' },
  { name: '@scope/oldbad', version: '^2.0.0' },
  { name: '@scope/nobest', version: '^3.0.0' },
  { name: '@scope/offline', version: '^4.0.0' },
  { name: '@scope/not-installed', version: '^1.0.0' },
]
const backupAdvice = await planBackup([], backupPlugins, { hostVersion: HOST, profileDir, fetcher })
const bItem = (name) => backupAdvice.items.find((i) => i.name === name)
{
  eq(backupAdvice.mode, 'backup', 'backup advice mode')
  eq(backupAdvice.status, 'offline', 'a failed lookup marks the advice partially offline')
  eq(backupAdvice.counts, { keep: 2, switch: 1, skip: 1, note: 3 }, 'backup counts')
  eq(bItem('host-tool').action, 'keep', 'host-provided kept')
  eq(bItem('host-tool').host, true, 'host-provided is marked as following DSH, not a recorded version')
  eq(bItem('host-tool').to, undefined, 'host-provided has no version to pin')
  eq([bItem('@scope/good').action, bItem('@scope/good').from, bItem('@scope/good').to], ['keep', '1.2.0', '1.2.0'], 'compatible installed pinned')
  eq([bItem('@scope/unknown').action, bItem('@scope/unknown').to], ['note', undefined], 'undeclared installed left alone')
  eq([bItem('@scope/oldbad').action, bItem('@scope/oldbad').from, bItem('@scope/oldbad').to], ['switch', '2.0.0', '1.5.0'], 'incompatible installed recorded at newest compatible published')
  eq([bItem('@scope/nobest').action, bItem('@scope/nobest').to], ['skip', undefined], 'no compatible published version means skip')
  eq([bItem('@scope/offline').action, bItem('@scope/offline').title], ['note', '没核对上'], 'offline lookup keeps original spec')
  eq([bItem('@scope/not-installed').action, bItem('@scope/not-installed').title], ['note', '没核对上'], 'missing installed manifest keeps original spec')
  ok(backupAdvice.headline.includes('有 1 个插件没能核对'), 'offline backup headline names the failed count')

  const hostOnlyBackup = await planBackup([], [{ name: 'host-tool', version: '' }], { hostVersion: HOST, profileDir, fetcher })
  eq(hostOnlyBackup.counts, { keep: 1, switch: 0, skip: 0, note: 0 }, 'host-only backup counts no versions to record')
  ok(hostOnlyBackup.headline.includes('都随 DSH 提供') && !hostOnlyBackup.headline.includes('记下'), 'host-only backup never claims to record a version')
  const hostOnlyFiles = [{ path: 'package.json', json: { dependencies: {}, dsh: { profile: { bundles: ['host-tool'] } } } }]
  eq(JSON.stringify(applyBackupAdvice(hostOnlyFiles, hostOnlyBackup)), JSON.stringify(hostOnlyFiles), 'host-only backup leaves manifest untouched')
}

const backupFiles = [{
  path: 'package.json',
  json: {
    name: 'profile',
    dependencies: {
      '@scope/good': '^1.0.0',
      '@scope/unknown': '^1.0.0',
      '@scope/oldbad': '^2.0.0',
      '@scope/nobest': '^3.0.0',
      '@scope/offline': '^4.0.0',
      '@scope/not-installed': '^1.0.0',
    },
    dsh: { profile: { bundles: ['host-tool', '@scope/good', '@scope/unknown', '@scope/oldbad', '@scope/nobest', '@scope/offline', '@scope/not-installed'] } },
  },
}, { path: 'settings.json', json: { a: 1 } }]
{
  const before = JSON.stringify(backupFiles)
  const out = applyBackupAdvice(backupFiles, backupAdvice)
  const deps = out[0].json.dependencies
  eq(deps['@scope/good'], '1.2.0', 'backup copy pins compatible installed version')
  eq(deps['@scope/unknown'], '^1.0.0', 'undeclared spec unchanged in backup')
  eq(deps['@scope/oldbad'], '1.5.0', 'backup copy records compatible published version')
  eq(Object.hasOwn(deps, '@scope/nobest'), false, 'skipped plugin dropped from backup deps')
  eq(deps['@scope/offline'], '^4.0.0', 'offline plugin keeps original spec')
  eq(deps['@scope/not-installed'], '^1.0.0', 'missing plugin keeps original spec')
  eq(out[0].json.dsh.profile.bundles, ['host-tool', '@scope/good', '@scope/unknown', '@scope/oldbad', '@scope/offline', '@scope/not-installed'], 'skipped bundle dropped, others kept in order')
  eq(out[1], backupFiles[1], 'non-manifest file passes through')
  eq(JSON.stringify(backupFiles), before, 'applyBackupAdvice does not mutate its input')
}

// --- 5) restore advice -------------------------------------------------------
const restoreRegistry = {
  '@s/ok': packument({
    '1.0.0': manifest('@s/ok', '1.0.0', fits),
    '1.2.0': manifest('@s/ok', '1.2.0', fits),
    '2.0.0': manifest('@s/ok', '2.0.0', tooNew),
  }),
  '@s/old': packument({
    '2.0.0': manifest('@s/old', '2.0.0', tooNew),
    '2.1.0': manifest('@s/old', '2.1.0', tooNew),
    '1.9.0': manifest('@s/old', '1.9.0', fits),
  }),
  '@s/none': packument({
    '3.0.0': manifest('@s/none', '3.0.0', tooNew),
    '3.1.0': manifest('@s/none', '3.1.0', tooNew),
  }),
  '@s/unknown': packument({ '4.0.0': manifest('@s/unknown', '4.0.0') }),
  '@s/gone': packument({ '1.0.0': manifest('@s/gone', '1.0.0', fits) }),
  '@s/local': packument({ '1.0.0': manifest('@s/local', '1.0.0', fits) }),
}
const rFetcher = async (name) => restoreRegistry[name] ?? null
const restorePlugins = [
  { name: 'host-tool', version: '' },
  { name: '@s/ok', version: '^1.0.0' },
  { name: '@s/old', version: '^2.0.0' },
  { name: '@s/none', version: '^3.0.0' },
  { name: '@s/unknown', version: '^4.0.0' },
  { name: '@s/gone', version: '^9.0.0' },
  { name: '@s/local', version: 'workspace:*' },
]
const restoreAdvice = await planRestore({}, restorePlugins, { hostVersion: HOST, fetcher: rFetcher })
const rItem = (name) => restoreAdvice.items.find((i) => i.name === name)
{
  eq(restoreAdvice.mode, 'restore', 'restore advice mode')
  eq(restoreAdvice.status, 'ok', 'restore advice status')
  eq(restoreAdvice.counts, { keep: 2, switch: 1, skip: 1, note: 3 }, 'restore counts')
  eq([rItem('host-tool').action, rItem('host-tool').host, rItem('host-tool').to], ['keep', true, undefined], 'host-provided restore row follows DSH and is not installed')
  eq([rItem('@s/ok').action, rItem('@s/ok').from, rItem('@s/ok').to], ['keep', '1.2.0', undefined], 'original range resolving to compatible version kept as-is')
  eq([rItem('@s/old').action, rItem('@s/old').from, rItem('@s/old').to], ['switch', '2.1.0', '1.9.0'], 'incompatible original switched to newest compatible published')
  eq([rItem('@s/none').action, rItem('@s/none').from, rItem('@s/none').to], ['skip', '3.1.0', undefined], 'no compatible version means skip')
  eq([rItem('@s/unknown').action, rItem('@s/unknown').title], ['note', '没说明适配范围'], 'undeclared original passes with a note')
  eq([rItem('@s/gone').action, rItem('@s/gone').title], ['note', '找不到这个版本'], 'unresolvable range is noted, not dropped')
  eq([rItem('@s/local').action, rItem('@s/local').title], ['note', '不是仓库版本号'], 'non-registry spec is noted')
  ok(restoreAdvice.headline.includes('2 个插件能恢复') && restoreAdvice.headline.includes('1 个会换成适配这台 DSH 的旧版本') && restoreAdvice.headline.includes('1 个先跳过'), 'restore headline summarises versioned keep/switch/skip and excludes host-provided bundles')

  const hostOnlyRestore = await planRestore({}, [{ name: 'host-tool', version: '' }], { hostVersion: HOST, fetcher: rFetcher })
  eq(hostOnlyRestore.status, 'ok', 'host-only restore is a normal answer')
  ok(hostOnlyRestore.headline.includes('都随 DSH 提供') && hostOnlyRestore.sub.includes('只恢复配置文件'), 'host-only restore says config only, not plugins')
  const restoreHostOnlyFiles = [{ path: 'package.json', json: { dependencies: {}, dsh: { profile: { bundles: ['host-tool'] } } } }]
  eq(JSON.stringify(applyRestoreAdvice(restoreHostOnlyFiles, hostOnlyRestore)), JSON.stringify(restoreHostOnlyFiles), 'host-only restore leaves manifest untouched')
}

const restoreFiles = [{
  path: 'package.json',
  json: {
    name: 'profile',
    dependencies: {
      '@s/ok': '^1.0.0',
      '@s/old': '^2.0.0',
      '@s/none': '^3.0.0',
      '@s/unknown': '^4.0.0',
      '@s/gone': '^9.0.0',
      '@s/local': 'workspace:*',
    },
    dsh: { profile: { bundles: ['host-tool', '@s/ok', '@s/old', '@s/none', '@s/unknown', '@s/gone', '@s/local'] } },
  },
}]
{
  const before = JSON.stringify(restoreFiles)
  const out = applyRestoreAdvice(restoreFiles, restoreAdvice)
  const deps = out[0].json.dependencies
  eq(deps['@s/ok'], '^1.0.0', 'kept plugin spec untouched')
  eq(deps['@s/old'], '1.9.0', 'switched plugin pinned to compatible exact version')
  eq(Object.hasOwn(deps, '@s/none'), false, 'skipped plugin removed from deps')
  eq(deps['@s/unknown'], '^4.0.0', 'undeclared plugin untouched')
  eq(deps['@s/gone'], '^9.0.0', 'unresolvable plugin untouched')
  eq(deps['@s/local'], 'workspace:*', 'non-registry plugin untouched')
  eq(out[0].json.dsh.profile.bundles, ['host-tool', '@s/ok', '@s/old', '@s/unknown', '@s/gone', '@s/local'], 'skipped bundle removed from restore copy')
  eq(JSON.stringify(restoreFiles), before, 'applyRestoreAdvice does not mutate its input')
}

// --- 6) honest edge states ---------------------------------------------------
{
  const offlineAdvice = await planRestore({}, [{ name: '@s/ok', version: '^1.0.0' }, { name: '@s/old', version: '^2.0.0' }], {
    hostVersion: HOST,
    fetcher: async (name) => (name === '@s/ok' ? restoreRegistry['@s/ok'] : null),
  })
  eq(offlineAdvice.status, 'offline', 'any failed lookup marks restore advice offline')
  eq(offlineAdvice.items.find((i) => i.name === '@s/old').title, '未核对', 'failed lookup is shown as unverified')
  eq(offlineAdvice.items.find((i) => i.name === '@s/old').action, 'note', 'offline advice never keeps a switch suggestion')
  eq(offlineAdvice.counts, { keep: 1, switch: 0, skip: 0, note: 1 }, 'offline advice counts only what was verified')
  ok(offlineAdvice.headline.includes('连不上插件仓库'), 'offline headline is honest')
  ok(offlineAdvice.items.find((i) => i.name === '@s/ok').action === 'keep', 'answered lookups still carry their result')
  eq(JSON.stringify(applyRestoreAdvice(restoreFiles, offlineAdvice)), JSON.stringify(restoreFiles), 'offline advice changes nothing in the restore copy')

  const noHost = await planRestore({}, [{ name: '@s/old', version: '^2.0.0' }], { hostVersion: null, fetcher: rFetcher })
  eq(noHost.status, 'no_host', 'unknown host is no_host')
  eq(noHost.items[0].action, 'note', 'unknown host never suggests a change')
  const noHostMixed = await planBackup([], [{ name: 'host-tool', version: '' }, { name: '@s/old', version: '^2.0.0' }], { hostVersion: null, profileDir, fetcher })
  eq(noHostMixed.items.map((i) => [i.action, i.host === true]), [['keep', true], ['note', false]], 'unknown host still does not pin host-provided bundles')

  const none = await planRestore({}, [], { hostVersion: HOST, fetcher: rFetcher })
  eq(none.status, 'no_plugins', 'no plugins in backup')
  const noneBackup = await planBackup([], [], { hostVersion: HOST, profileDir, fetcher })
  eq(noneBackup.status, 'no_plugins', 'no plugins to back up')

  const allBad = await planRestore({}, [{ name: '@s/none', version: '^3.0.0' }], { hostVersion: HOST, fetcher: rFetcher })
  eq(allBad.counts.skip, 1, 'all-incompatible restore advice skips everything')
  ok(allBad.headline.includes('都还不支持这台 DSH'), 'all-incompatible headline says so')

  const mixedRestore = await planRestore({}, [{ name: '@s/none', version: '^3.0.0' }, { name: '@s/unknown', version: '^4.0.0' }], { hostVersion: HOST, fetcher: rFetcher })
  eq(mixedRestore.status, 'ok', 'skip plus unknown is still a normal answer')
  ok(mixedRestore.headline.includes('1 个先跳过') && mixedRestore.headline.includes('1 个没法核对、照原样尝试'), 'mixed restore headline names both skip and unverified')
  ok(!mixedRestore.headline.includes('都还不支持'), 'mixed restore never claims every plugin is unsupported')

  const onlyUnknown = await planRestore({}, [{ name: '@s/unknown', version: '^4.0.0' }], { hostVersion: HOST, fetcher: rFetcher })
  eq(onlyUnknown.status, 'ok', 'only-unknown restore is a normal answer')
  ok(onlyUnknown.headline.includes('没法核对') && onlyUnknown.sub.includes('要等启动后才知道'), 'only-unknown restore copy does not promise compatibility')

  const unknownBackup = await planBackup([], [{ name: '@scope/unknown', version: '^1.0.0' }], { hostVersion: HOST, profileDir, fetcher })
  eq(unknownBackup.status, 'ok', 'undeclared installed plugin is a normal backup answer')
  ok(unknownBackup.headline.includes('都没法替你核对'), 'backup with only unverified plugins never says they all fit')
  ok(!unknownBackup.headline.includes('都适配'), 'backup headline does not claim unknown plugins are compatible')

  const mixedBackup = await planBackup([], [{ name: '@scope/good', version: '^1.0.0' }, { name: '@scope/unknown', version: '^1.0.0' }], { hostVersion: HOST, profileDir, fetcher })
  eq(mixedBackup.counts, { keep: 1, switch: 0, skip: 0, note: 1 }, 'mixed backup counts confirmed and unverified separately')
  ok(mixedBackup.headline.includes('1 个插件确认适配') && mixedBackup.headline.includes('另外 1 个没法核对'), 'mixed backup headline separates confirmed from unverified')

  const allSkipBackup = await planBackup([], [{ name: '@scope/nobest', version: '^3.0.0' }], { hostVersion: HOST, profileDir, fetcher })
  eq(allSkipBackup.counts.skip, 1, 'backup with no compatible published version skips')
  ok(allSkipBackup.headline.includes('这份备份都先不带'), 'all-skipped backup headline says nothing is carried')

  // A compatible installed plugin whose spec does not name a registry range
  // (alias, GitHub shorthand, git URL) must never be rewritten to a bare version:
  // that would change where the package comes from on restore.
  install('@scope/aliased', manifest('@scope/real', '1.2.3', fits))
  install('gh-only', manifest('gh-only', '1.2.3', fits))
  install('@scope/gitdep', manifest('@scope/gitdep', '1.2.3', fits))
  const nonRegistryFiles = [{
    path: 'package.json',
    json: {
      dependencies: {
        '@scope/aliased': 'npm:@scope/real@^1.2.0',
        'gh-only': 'github:user/repo#v1.2.3',
        '@scope/gitdep': 'git+https://example.invalid/x.git',
      },
      dsh: { profile: { bundles: ['@scope/aliased', 'gh-only', '@scope/gitdep'] } },
    },
  }]
  const nonRegistryBackup = await planBackup([], [
    { name: '@scope/aliased', version: 'npm:@scope/real@^1.2.0' },
    { name: 'gh-only', version: 'github:user/repo#v1.2.3' },
    { name: '@scope/gitdep', version: 'git+https://example.invalid/x.git' },
  ], { hostVersion: HOST, profileDir, fetcher })
  eq(nonRegistryBackup.counts, { keep: 0, switch: 0, skip: 0, note: 3 }, 'compatible plugins with non-registry specs are noted, not pinned')
  ok(nonRegistryBackup.items.every((i) => i.action === 'note' && i.title === '不是仓库版本号' && i.to === undefined), 'non-registry specs carry no pin target')
  eq(JSON.stringify(applyBackupAdvice(nonRegistryFiles, nonRegistryBackup)), JSON.stringify(nonRegistryFiles), 'non-registry specs survive backup advice verbatim')

  const empty = applyRestoreAdvice(restoreFiles, { ...restoreAdvice, items: [] })
  eq(JSON.stringify(empty), JSON.stringify(restoreFiles), 'empty advice changes nothing')
}

// --- 7) a 404 is an answer, not an outage ------------------------------------
{
  install('@scope/private-old', manifest('@scope/private-old', '2.0.0', tooNew))
  const onlyNotFound = async () => PACKUMENT_NOT_FOUND
  const b404 = await planBackup([], [{ name: '@scope/private-old', version: '^2.0.0' }], { hostVersion: HOST, profileDir, fetcher: onlyNotFound })
  eq(b404.status, 'ok', 'backup: a 404 package does not mark advice offline')
  eq([b404.items[0].action, b404.items[0].title], ['skip', '仓库里找不到'], 'backup: unpublished/private incompatible plugin is skipped with a clear title')
  ok(!b404.headline.includes('连不上') && !b404.headline.includes('没能核对'), 'backup: 404 headline does not claim a connection failure')
  const bFiles = [{ path: 'package.json', json: { dependencies: { '@scope/private-old': '^2.0.0' }, dsh: { profile: { bundles: ['@scope/private-old', 'keep-me'] } } } }]
  const bOut = applyBackupAdvice(bFiles, b404)
  eq(Object.hasOwn(bOut[0].json.dependencies, '@scope/private-old'), false, 'backup: 404 plugin removed from backup copy deps')
  eq(bOut[0].json.dsh.profile.bundles, ['keep-me'], 'backup: 404 plugin removed from backup copy bundles')
  eq(bFiles[0].json.dependencies['@scope/private-old'], '^2.0.0', 'backup: 404 advice never mutates local manifest')

  const r404 = await planRestore({}, [{ name: '@scope/private-old', version: '^2.0.0' }], { hostVersion: HOST, fetcher: onlyNotFound })
  eq(r404.status, 'ok', 'restore: a 404 package does not mark advice offline')
  eq([r404.items[0].action, r404.items[0].title, r404.items[0].to], ['note', '仓库里找不到', undefined], 'restore: 404 plugin is noted and left alone')
  ok(r404.headline.includes('没法核对'), 'restore: 404 headline says unverified, not disconnected')
  eq(JSON.stringify(applyRestoreAdvice(restoreFiles, r404)), JSON.stringify(restoreFiles), 'restore: 404 advice changes nothing')

  const mixed404 = await planRestore({}, [{ name: '@scope/private-old', version: '^2.0.0' }, { name: '@scope/offline', version: '^4.0.0' }], {
    hostVersion: HOST,
    fetcher: async (name) => (name === '@scope/private-old' ? PACKUMENT_NOT_FOUND : null),
  })
  eq(mixed404.status, 'offline', 'mixed 404 + network failure is still offline')
  eq(mixed404.items.map((i) => i.title), ['仓库里找不到', '未核对'], 'mixed advice keeps the definitive 404 answer and marks only the failed lookup unverified')
  eq(mixed404.counts, { keep: 0, switch: 0, skip: 0, note: 2 }, 'mixed advice counts both notes, no changes')
}

rmSync(profileDir, { recursive: true, force: true })
console.log(`itest-advisor: ${passed} assertions passed`)
