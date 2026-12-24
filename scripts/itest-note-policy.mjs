// itest-note-policy: three-way note policy — fingerprint, manifest transform,
// and the install-but-disable switch-row writer (real yaml module from DSH host).
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const libUrl = pathToFileURL(join(here, '..', 'lib', 'index.js')).href
const {
  restorePlanFingerprint,
  applyRestoreAdvice,
  bundleRowIds,
  disableNotePlugins,
  DEFAULT_NOTE_POLICY,
  isNotePolicy,
} = await import(libUrl)

const yamlUrl = pathToFileURL(join(process.env.TEMP, 'dsh-real-verify', 'yaml-host', 'node_modules', 'yaml', 'dist', 'index.js')).href
const yaml = await import(yamlUrl)

let passed = 0
function ok(cond, label) { assert.ok(cond, label); passed += 1 }
function eq(actual, expected, label) { assert.deepEqual(actual, expected, label); passed += 1 }

// -- policy constants & validation ----------------------------------------
eq(DEFAULT_NOTE_POLICY, 'disable', 'default policy is disable')
eq(isNotePolicy('disable'), true, 'disable is a policy')
eq(isNotePolicy('skip'), true, 'skip is a policy')
eq(isNotePolicy('enable'), true, 'enable is a policy')
eq(isNotePolicy('other'), false, 'unknown value is rejected')
eq(isNotePolicy(undefined), false, 'undefined is rejected')

// -- fingerprint carries the policy ---------------------------------------
const content = JSON.stringify({ hello: 'world' })
const fDefault = restorePlanFingerprint(content, '0.3.0')
eq(restorePlanFingerprint(content, '0.3.0', 'disable'), fDefault, 'disable is the fingerprint default')
ok(restorePlanFingerprint(content, '0.3.0', 'skip') !== fDefault, 'skip changes the fingerprint')
ok(restorePlanFingerprint(content, '0.3.0', 'enable') !== fDefault, 'enable changes the fingerprint')

// -- applyRestoreAdvice: note rows follow the policy ----------------------
const advice = {
  mode: 'restore', status: 'ok', hostVersion: '0.3.0',
  items: [
    { name: '@x/nope', action: 'note', from: '1.0.0', title: '仓库里找不到', reason: 'test' },
    { name: '@x/keep', action: 'keep', from: '1.2.0', title: '原样恢复', reason: 'test' },
  ],
  counts: { keep: 1, switch: 0, skip: 0, note: 1 },
  headline: '', sub: '',
}
const files = [{
  path: 'package.json',
  json: {
    dependencies: { '@x/nope': '^1.0.0', '@x/keep': '^1.2.0' },
    dsh: { profile: { bundles: ['@x/nope', '@x/keep'] } },
  },
}]

const kept = applyRestoreAdvice(files, advice, 'disable')
eq(kept[0].json.dependencies['@x/nope'], '^1.0.0', 'disable keeps the note dep')
eq(kept[0].json.dsh.profile.bundles, ['@x/nope', '@x/keep'], 'disable keeps the note bundle')

const enabled = applyRestoreAdvice(files, advice, 'enable')
eq(enabled[0].json.dependencies['@x/nope'], '^1.0.0', 'enable keeps the note dep')
eq(enabled[0].json.dsh.profile.bundles, ['@x/nope', '@x/keep'], 'enable keeps the note bundle')

const skipped = applyRestoreAdvice(files, advice, 'skip')
eq(skipped[0].json.dependencies['@x/nope'], undefined, 'skip drops the note dep')
eq(skipped[0].json.dsh.profile.bundles, ['@x/keep'], 'skip drops the note bundle')
eq(skipped[0].json.dependencies['@x/keep'], '^1.2.0', 'other rows untouched by skip policy')
// input not mutated
eq(files[0].json.dependencies['@x/nope'], '^1.0.0', 'input files not mutated')

// legacy two-arg call: note rows untouched (old behaviour)
const legacy = applyRestoreAdvice(files, advice)
eq(legacy[0].json.dependencies['@x/nope'], '^1.0.0', 'legacy call keeps note dep')

// -- bundleRowIds + disableNotePlugins against a real package layout ------
const root = mkdtempSync(join(tmpdir(), 'gmp-note-policy-'))
try {
  const profile = join(root, 'profile')
  const pkgDir = join(profile, 'node_modules', 'x-note-plugin')
  mkdirSync(join(pkgDir, 'patch'), { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: 'x-note-plugin', version: '1.0.0',
    dsh: { bundle: { patch: './patch/cordis.patch.yml' } },
  }))
  writeFileSync(join(pkgDir, 'patch', 'cordis.patch.yml'), [
    '- insert:',
    '  - id: group-root',
    '    group: true',
    '    config:',
    '      - id: note-row-1',
    '        name: x-note-plugin-entry',
    '      - id: sub-group',
    '        group: true',
    '        config:',
    '          - id: note-row-2',
    '            name: x-note-plugin-entry2',
    '- id: another',
    '  name: not-inserted',
    '',
  ].join('\n'))
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'profile',
    dsh: { profile: { bundles: ['x-note-plugin'] } },
  }))
  writeFileSync(join(profile, 'cordis.patch.yml'), [
    '# my profile patches',
    '- { id: keep-me, disabled: false }',
    '',
  ].join('\n'))

  const ids = bundleRowIds(pkgDir, { profileDir: profile, yaml })
  eq(ids.error, null, 'row ids parse without error')
  eq(ids.ids.map((r) => r.rowId), ['note-row-1', 'note-row-2'], 'group children are flattened, overrides excluded')

  const outcomes = disableNotePlugins(['x-note-plugin'], { profileDir: profile, yaml })
  eq(outcomes.length, 1, 'one outcome')
  eq(outcomes[0].disabledIds, ['note-row-1', 'note-row-2'], 'both row ids disabled')
  eq(outcomes[0].removedBundle, false, 'bundle row kept')
  eq(outcomes[0].reason, undefined, 'no fallback reason')

  const patchText = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')
  ok(patchText.includes('# my profile patches'), 'comment preserved')
  ok(patchText.includes('id: keep-me'), 'existing rows preserved')
  ok(patchText.includes('id: note-row-1'), 'switch row 1 written')
  ok(patchText.includes('id: note-row-2'), 'switch row 2 written')
  const reparsed = yaml.parseDocument(patchText, { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (v) => v }] })
  eq(reparsed.errors.length, 0, 'written patch parses cleanly')
  const rows = reparsed.toJS()
  eq(rows.filter((r) => r.id === 'note-row-1').length, 1, 'exactly one row for note-row-1')
  eq(rows.find((r) => r.id === 'note-row-1').disabled, true, 'disabled is true')
  eq(rows.find((r) => r.id === 'note-row-2').disabled, true, 'second disabled is true')

  // Idempotent second run does not duplicate rows.
  const again = disableNotePlugins(['x-note-plugin'], { profileDir: profile, yaml })
  eq(again[0].disabledIds.length, 2, 'second run still reports ids')
  const rows2 = yaml.parseDocument(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')).toJS()
  eq(rows2.filter((r) => r.id === 'note-row-1').length, 1, 'no duplicate switch row')

  // Fallback: package without dsh.bundle.patch → bundle row removed, dep kept.
  const bareDir = join(profile, 'node_modules', 'x-bare')
  mkdirSync(bareDir, { recursive: true })
  writeFileSync(join(bareDir, 'package.json'), JSON.stringify({ name: 'x-bare', version: '0.0.1' }))
  const profileManifest = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
  profileManifest.dsh.profile.bundles.push('x-bare')
  writeFileSync(join(profile, 'package.json'), JSON.stringify(profileManifest, null, 2))
  const fallback = disableNotePlugins(['x-bare'], { profileDir: profile, yaml })
  eq(fallback[0].disabledIds, [], 'no ids written for bare package')
  eq(fallback[0].removedBundle, true, 'bare package bundle row removed')
  const after = JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))
  eq(after.dsh.profile.bundles.includes('x-bare'), false, 'bare bundle gone from manifest')

  // Management bundle: never touched.
  const mgmtDir = join(profile, 'node_modules', 'x-mgmt')
  mkdirSync(mgmtDir, { recursive: true })
  writeFileSync(join(mgmtDir, 'package.json'), JSON.stringify({
    name: 'x-mgmt', version: '0.0.1',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }))
  writeFileSync(join(mgmtDir, 'cordis.patch.yml'), '- id: mgmt-row\n  name: "@deepseek-ai/dsh-tools"\n')
  const before = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')
  const mgmt = disableNotePlugins(['x-mgmt'], { profileDir: profile, yaml })
  eq(mgmt[0].disabledIds, [], 'management rows not written')
  eq(mgmt[0].removedBundle, false, 'management bundle not removed')
  eq(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8'), before, 'patch file untouched for management bundle')

  // ---- review flags 1-5 (glm-5.3 PASS WITH FLAGS) ----------------------
  const root2 = mkdtempSync(join(tmpdir(), 'gmp-note-policy-b-'))
  try {
    const profile2 = join(root2, 'profile')
    const pkg2 = join(profile2, 'node_modules', 'x-note-plugin')
    mkdirSync(join(pkg2, 'patch'), { recursive: true })
    writeFileSync(join(pkg2, 'package.json'), JSON.stringify({
      name: 'x-note-plugin', version: '1.0.0',
      dsh: { bundle: { patch: './patch/cordis.patch.yml' } },
    }))
    writeFileSync(join(pkg2, 'patch', 'cordis.patch.yml'), [
      '- insert:',
      '  - id: note-row-1',
      '    name: x-note-plugin-entry',
      '  - id: note-row-2',
      '    name: x-note-plugin-entry2',
      '  - id: note-row-3',
      '    name: x-note-plugin-entry3',
      '',
    ].join('\n'))
    writeFileSync(join(profile2, 'package.json'), JSON.stringify({
      name: 'profile',
      dependencies: { 'x-absent': '^1.0.0', 'x-escape': '^1.0.0' },
      dsh: { profile: { bundles: ['x-note-plugin'] } },
    }))
    const patch2 = join(profile2, 'cordis.patch.yml')
    const rawTag = { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (v) => v }] }

    // flag 1: existing switch rows are flipped in place; name mismatch is not.
    writeFileSync(patch2, [
      '# header stays',
      '- id: keep-me',
      '  disabled: false',
      '- id: note-row-1',
      '  disabled: false',
      '- id: note-row-2',
      '  name: x-note-plugin-entry2',
      '  disabled: false',
      '- id: note-row-1',
      '  name: other-mod',
      '  disabled: false',
      '- id: note-row-3',
      '  name: other-mod',
      '  disabled: false',
      '',
    ].join('\n'))
    const flipped = disableNotePlugins(['x-note-plugin'], { profileDir: profile2, yaml })
    eq(flipped[0].disabledIds, ['note-row-1', 'note-row-2', 'note-row-3'], 'flag1: ids reported')
    eq(flipped[0].removedBundle, false, 'flag1: bundle kept')
    const text2 = readFileSync(patch2, 'utf8')
    const rowsB = yaml.parseDocument(text2, rawTag).toJS()
    eq(rowsB.filter((r) => r.id === 'note-row-1').length, 2, 'flag1: no extra note-row-1 row appended')
    eq(rowsB.filter((r) => r.id === 'note-row-1' && r.name === undefined).map((r) => r.disabled), [true], 'flag1: nameless row flipped in place')
    eq(rowsB.filter((r) => r.id === 'note-row-1' && r.name === 'other-mod').map((r) => r.disabled), [false], 'flag1: name-mismatched row untouched')
    eq(rowsB.filter((r) => r.id === 'note-row-2').length, 1, 'flag1: named row matched, no duplicate')
    eq(rowsB.find((r) => r.id === 'note-row-2').disabled, true, 'flag1: named row flipped to true')
    eq(rowsB.filter((r) => r.id === 'note-row-3').length, 2, 'flag1: unmatched id gets exactly one appended row')
    eq(rowsB.filter((r) => r.id === 'note-row-3' && r.name === undefined).map((r) => r.disabled), [true], 'flag1: appended row is disabled')
    eq(rowsB.filter((r) => r.id === 'note-row-3' && r.name === 'other-mod').map((r) => r.disabled), [false], 'flag1: name-mismatched note-row-3 untouched')
    ok(text2.includes('# header stays'), 'flag1: comment preserved')
    ok(text2.includes('name: other-mod'), 'flag1: existing keys preserved')

    // flag 3: !!js scalars survive the write and the output re-parses clean.
    writeFileSync(patch2, [
      '- id: js-row',
      '  config:',
      '    flag: !!js "process.env.X === \x271\x27"',
      '- id: note-row-2',
      '  disabled: !!js "process.env.OFF === \x271\x27"',
      '',
    ].join('\n'))
    const jsRun = disableNotePlugins(['x-note-plugin'], { profileDir: profile2, yaml })
    eq(jsRun[0].disabledIds, ['note-row-1', 'note-row-2', 'note-row-3'], 'flag3: ids still disabled')
    const text3 = readFileSync(patch2, 'utf8')
    ok(text3.includes('!!js'), 'flag3: !!js tag kept in output')
    const check3 = yaml.parseDocument(text3, rawTag)
    eq(check3.errors.length, 0, 'flag3: output re-parses without errors')
    const rows3 = check3.toJS()
    eq(rows3.find((r) => r.id === 'js-row').config.flag, "process.env.X === '1'", 'flag3: unrelated !!js literal untouched')
    eq(rows3.find((r) => r.id === 'note-row-2').disabled, 'true', 'flag3: targeted !!js row becomes literal true like host setIn')

    // flag 4: a patch path escaping the package (relative or absolute) is refused.
    const escDir = join(profile2, 'node_modules', 'x-escape')
    mkdirSync(escDir, { recursive: true })
    writeFileSync(join(escDir, 'package.json'), JSON.stringify({
      name: 'x-escape', version: '1.0.0',
      dsh: { bundle: { patch: '../escape.yml' } },
    }))
    const escapeFile = join(profile2, 'node_modules', 'escape.yml')
    writeFileSync(escapeFile, '- insert:\n  - id: escaped-row\n    name: x-escape\n')
    const escIds = bundleRowIds(escDir, { profileDir: profile2, yaml })
    eq(escIds.ids, [], 'flag4: escaping patch yields no ids')
    ok((escIds.error ?? '').includes('outside the package'), 'flag4: escape error names the boundary')
    const absDir = join(profile2, 'node_modules', 'x-abs')
    mkdirSync(absDir, { recursive: true })
    writeFileSync(join(absDir, 'package.json'), JSON.stringify({
      name: 'x-abs', version: '1.0.0',
      dsh: { bundle: { patch: escapeFile } },
    }))
    const absIds = bundleRowIds(absDir, { profileDir: profile2, yaml })
    eq(absIds.ids, [], 'flag4: absolute patch path yields no ids')
    ok((absIds.error ?? '').includes('outside the package'), 'flag4: absolute path refused')

    // flag 4 + flag 2 fallbacks: escaping package and missing package dir.
    const manifest2 = JSON.parse(readFileSync(join(profile2, 'package.json'), 'utf8'))
    manifest2.dsh.profile.bundles.push('x-escape', 'x-absent')
    writeFileSync(join(profile2, 'package.json'), JSON.stringify(manifest2, null, 2))
    const escRun = disableNotePlugins(['x-escape'], { profileDir: profile2, yaml })
    eq(escRun[0].disabledIds, [], 'flag4: nothing disabled for escaping package')
    eq(escRun[0].removedBundle, true, 'flag4: escaping package falls back to bundle removal')
    ok((escRun[0].reason ?? '').includes('outside the package'), 'flag4: reason surfaces the boundary error')
    ok(!readFileSync(patch2, 'utf8').includes('escaped-row'), 'flag4: escaped patch never read or written')
    const absentRun = disableNotePlugins(['x-absent'], { profileDir: profile2, yaml })
    eq(absentRun[0].disabledIds, [], 'flag2: no ids for missing package dir')
    eq(absentRun[0].removedBundle, true, 'flag2: missing package dir removes the bundle row')
    ok((absentRun[0].reason ?? '').includes('找不到包目录'), 'flag2: reason explains the missing dir')
    const manifest3 = JSON.parse(readFileSync(join(profile2, 'package.json'), 'utf8'))
    eq(manifest3.dsh.profile.bundles.includes('x-absent'), false, 'flag2: x-absent gone from bundles')
    eq(manifest3.dsh.profile.bundles.includes('x-escape'), false, 'flag4: x-escape gone from bundles')
    eq(manifest3.dependencies['x-absent'], '^1.0.0', 'flag2: dependency stays installed')
    eq(manifest3.dependencies['x-escape'], '^1.0.0', 'flag4: dependency stays installed')

    // flag 5: non-mapping rows and non-sequence documents are refused, file untouched.
    writeFileSync(patch2, '- just-a-string\n')
    const badRun = disableNotePlugins(['x-note-plugin'], { profileDir: profile2, yaml })
    eq(badRun[0].disabledIds, [], 'flag5: nothing reported disabled')
    eq(badRun[0].removedBundle, true, 'flag5: falls back to bundle removal')
    ok((badRun[0].reason ?? '').includes('a row is not a mapping'), 'flag5: reason names the bad row')
    eq(readFileSync(patch2, 'utf8'), '- just-a-string\n', 'flag5: bad patch left untouched')

    writeFileSync(patch2, 'not: a-sequence\n')
    const seqRun = disableNotePlugins(['x-note-plugin'], { profileDir: profile2, yaml })
    ok((seqRun[0].reason ?? '').includes('must be a YAML sequence'), 'flag5: non-sequence patch refused')
    eq(readFileSync(patch2, 'utf8'), 'not: a-sequence\n', 'flag5: non-sequence patch left untouched')

    writeFileSync(patch2, '- id: [unclosed\n')
    const synRun = disableNotePlugins(['x-note-plugin'], { profileDir: profile2, yaml })
    ok((synRun[0].reason ?? '').includes('写禁用开关失败'), 'flag5: unparseable patch falls back with a reason')
    eq(readFileSync(patch2, 'utf8'), '- id: [unclosed\n', 'flag5: unparseable patch left untouched')
  } finally {
    rmSync(root2, { recursive: true, force: true })
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}

console.log(`itest-note-policy: ${passed} assertions passed`)