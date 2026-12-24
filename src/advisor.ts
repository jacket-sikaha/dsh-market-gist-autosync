/**
 * Version advisor — one set of rules shared by backup and restore.
 *
 * The question it answers for every plugin: "does this exact version declare
 * that it works on the DSH that is running right now?"
 *
 *   - backup:  what gets written into the backup copy of package.json. A plugin
 *              whose installed version fits is pinned to that exact version; one
 *              that does not is recorded at the newest published version that
 *              explicitly fits, or left out of the backup when none does. The
 *              local installation is never touched.
 *   - restore: which version to install for the running DSH. The original
 *              version is kept when it fits; otherwise the newest explicitly
 *              compatible published version is chosen; otherwise the plugin is
 *              skipped. A plugin that never declared a range is passed through
 *              untouched (DSH still checks it at boot).
 *
 * Rules are deliberately conservative:
 *   - only an explicit, evaluated `compatible` is ever offered as a substitute;
 *   - "unknown" (no declaration, unparsable range, unreachable registry) never
 *     by itself causes a plugin to be dropped or swapped;
 *   - a lookup that cannot reach the registry leaves that plugin untouched and
 *     marks the advice offline; other plugins whose lookup succeeded may still
 *     carry a suggestion. Restore applies nothing unless the whole advice is
 *     `ok`; backup may apply its partial advice, and the card says so.
 *   - a 404 is an answer, not an outage: the registry says the package is not
 *     published there (or is private). That plugin is skipped on backup and
 *     noted on restore, without turning the rest of the advice offline.
 *
 * Semver judgement uses ./semver.ts, copied from dsh-market/src/check.ts so the
 * advisor and the market agree on ranges, prereleases and caret/tilde ceilings.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { findDshInstallDir } from './analyze.js'
import type { NotePolicy } from './plugin-disable.js'
import { profileRoot } from './config.js'
import type { FileEntry } from './backup.js'
import { compareSemver, isSemver, satisfiesRange } from './semver.js'

export const DEFAULT_REGISTRY = 'https://registry.npmjs.org'

export type AdviceAction = 'keep' | 'switch' | 'skip' | 'note'

export interface AdviceItem {
  /** npm package name, e.g. @scope/dsh-plugin-x */
  name: string
  action: AdviceAction
  /** True when the bundle ships with DSH itself: no version is recorded for it. */
  host?: boolean
  /** What is shown as the "before" version: installed/resolved version, or a spec. */
  from: string
  /** Exact version to write for `switch` (and for backup `keep` pins). */
  to?: string
  /** Short label: 原样恢复 / 换成旧版本 / 先跳过 / 没说明适配范围 … */
  title: string
  /** One plain sentence explaining the decision. */
  reason: string
}

export interface AdviceCounts {
  keep: number
  switch: number
  skip: number
  note: number
}

export type AdviceStatus = 'ok' | 'offline' | 'no_host' | 'no_plugins'

export interface Advice {
  mode: 'backup' | 'restore'
  status: AdviceStatus
  hostVersion: string | null
  items: AdviceItem[]
  counts: AdviceCounts
  /** First sentence shown on the card — the conclusion. */
  headline: string
  /** Second sentence: what it means / what happens to the local machine. */
  sub: string
  /** Restore only: the note policy the plan was made with. */
  notePolicy?: NotePolicy
}

/**
 * Sentinel returned by a fetcher when the registry definitively answered 404
 * for a package. `null` means no usable answer (network error, timeout, 5xx,
 * rate limit) and is treated as offline.
 */
export const PACKUMENT_NOT_FOUND: unique symbol = Symbol('gist-autosync.packument-not-found')

export type PackumentFetcher = (name: string) => Promise<Record<string, unknown> | null | typeof PACKUMENT_NOT_FOUND>

export interface AdviceOptions {
  /** Override the detected DSH version (tests). `null` means "could not tell". */
  hostVersion?: string | null
  registry?: string
  fetcher?: PackumentFetcher
  /** Profile directory used to read installed plugin manifests (backup mode). */
  profileDir?: string
  /**
   * What the restore will do with note rows. Only set on the restore path;
   * backup advice is unaffected and old callers/tests keep their wording.
   */
  notePolicy?: NotePolicy
}

type Json = Record<string, unknown>

function asRecord(value: unknown): Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {}
}

function isRecord(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** The running DSH version, read from the installed host package. */
export function detectHostVersion(): string | null {
  try {
    const dir = findDshInstallDir()
    if (!dir) return null
    const manifest = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')) as Json
    return typeof manifest.version === 'string' && isSemver(manifest.version) ? manifest.version : null
  } catch {
    return null
  }
}

export interface ManifestFacts {
  version: string | null
  /** engines.dsh (top-level wins over dsh.engines.dsh), like dsh-market reads it. */
  enginesDsh: string | null
  /** @deepseek-ai/* peer dependencies. */
  peerDependencies: Record<string, string>
  /** @deepseek-ai/* regular dependencies. */
  dependencies: Record<string, string>
}

/** Pull the compatibility-relevant facts out of a plugin manifest. */
export function manifestFacts(value: unknown): ManifestFacts {
  const facts = factsOf(value)
  // Hand callers their own copy so the memo cannot be poisoned by mutation.
  return {
    version: facts.version,
    enginesDsh: facts.enginesDsh,
    peerDependencies: { ...facts.peerDependencies },
    dependencies: { ...facts.dependencies },
  }
}

function factsOf(value: unknown): ManifestFacts {
  if (isRecord(value)) {
    const cached = factsCache.get(value)
    if (cached !== undefined) return cached
  }
  const root = asRecord(value)
  const engines = asRecord(root.engines)
  const dshEngines = asRecord(asRecord(root.dsh).engines)
  const pickEngines = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)
  const enginesDsh = pickEngines(engines.dsh) ?? pickEngines(dshEngines.dsh)
  const pick = (key: string): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [name, range] of Object.entries(asRecord(root[key]))) {
      if (name.startsWith('@deepseek-ai/') && typeof range === 'string' && range.trim() !== '') out[name] = range.trim()
    }
    return out
  }
  const facts: ManifestFacts = {
    version: typeof root.version === 'string' ? root.version : null,
    enginesDsh,
    peerDependencies: pick('peerDependencies'),
    dependencies: pick('dependencies'),
  }
  if (isRecord(value)) factsCache.set(value, facts)
  return facts
}

/** Facts derived from one manifest object (pure; manifests are not mutated by planning). */
const factsCache = new WeakMap<object, ManifestFacts>()

export type CompatStatus = 'compatible' | 'incompatible' | 'unknown'

export interface Verdict {
  status: CompatStatus
  /** The range that decided it (or null when nothing was declared). */
  requirement: string | null
  /** True when the manifest declared no DSH range at all. */
  undeclared: boolean
}

const HOST_PACKAGE = /^@deepseek-ai\/dsh(?:-|$)/u

/**
 * Judge one plugin manifest against the running DSH version.
 *
 * - engines.dsh supersedes everything else and decides on its own;
 * - otherwise every @deepseek-ai/dsh* peer/dependency is evaluated and all must
 *   hold (conjunction), the same way the market derives compatibility;
 * - no declaration at all → unknown/undeclared.
 *
 * Peer ranges are treated strictly: a range that does not admit the host is
 * `incompatible`. (The market's discovery layer sometimes stretches a peer
 * range with an implicit ceiling; for a backup/restore decision we do not.)
 */
export function hostCompatibility(manifest: unknown, hostVersion: string | null): Verdict {
  const cacheKey = hostVersion === null ? '\u0000null' : hostVersion
  const memo = isRecord(manifest) ? verdictCache.get(manifest) : undefined
  const cached = memo?.get(cacheKey)
  if (cached !== undefined) return { ...cached }
  const facts = factsOf(manifest)
  if (hostVersion === null || !isSemver(hostVersion)) {
    return rememberVerdict(manifest, cacheKey, { status: 'unknown', requirement: facts.enginesDsh, undeclared: facts.enginesDsh === null })
  }
  if (facts.enginesDsh !== null) {
    const r = satisfiesRange(hostVersion, facts.enginesDsh, { includePrerelease: true })
    if (r === true) return rememberVerdict(manifest, cacheKey, { status: 'compatible', requirement: facts.enginesDsh, undeclared: false })
    if (r === false) return rememberVerdict(manifest, cacheKey, { status: 'incompatible', requirement: facts.enginesDsh, undeclared: false })
    return rememberVerdict(manifest, cacheKey, { status: 'unknown', requirement: facts.enginesDsh, undeclared: false })
  }
  const declarations: { range: string; kind: 'peer' | 'dep' }[] = []
  for (const [name, range] of Object.entries(facts.peerDependencies)) if (HOST_PACKAGE.test(name)) declarations.push({ range, kind: 'peer' })
  for (const [name, range] of Object.entries(facts.dependencies)) if (HOST_PACKAGE.test(name)) declarations.push({ range, kind: 'dep' })
  if (declarations.length === 0) return rememberVerdict(manifest, cacheKey, { status: 'unknown', requirement: null, undeclared: true })
  let unknown = false
  for (const d of declarations) {
    const r = satisfiesRange(hostVersion, d.range, { includePrerelease: true })
    if (r === false) return rememberVerdict(manifest, cacheKey, { status: 'incompatible', requirement: d.range, undeclared: false })
    if (r === null) unknown = true
  }
  if (unknown) return rememberVerdict(manifest, cacheKey, { status: 'unknown', requirement: declarations[0].range, undeclared: false })
  return rememberVerdict(manifest, cacheKey, { status: 'compatible', requirement: declarations[0].range, undeclared: false })
}

/**
 * Compatibility verdicts are a pure function of (manifest object, host
 * version). A packument manifest is judged by resolveSpec's caller and again
 * by the substitute search, so remember the verdict per manifest object.
 */
const verdictCache = new WeakMap<object, Map<string, Verdict>>()

function rememberVerdict(manifest: unknown, key: string, verdict: Verdict): Verdict {
  if (isRecord(manifest)) {
    let memo = verdictCache.get(manifest)
    if (memo === undefined) {
      memo = new Map()
      verdictCache.set(manifest, memo)
    }
    if (memo.size < 32) memo.set(key, verdict)
  }
  return verdict
}

/** Fetch a full npm packument (the full document, because custom `dsh` fields are only there). */
async function fetchPackument(name: string, registry: string): Promise<Json | null | typeof PACKUMENT_NOT_FOUND> {
  try {
    const base = registry.replace(/\/+$/u, '')
    const res = await fetch(`${base}/${encodeURIComponent(name)}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(12_000),
    })
    if (res.status === 404) return PACKUMENT_NOT_FOUND
    if (!res.ok) return null
    const data: unknown = await res.json()
    return isRecord(data) ? data : null
  } catch {
    return null
  }
}

/** Default fetcher: npm registry over HTTPS, one request per package per run. */
export function createNpmFetcher(registry: string = DEFAULT_REGISTRY): PackumentFetcher {
  const cache = new Map<string, Promise<Json | null | typeof PACKUMENT_NOT_FOUND>>()
  return (name: string) => {
    let hit = cache.get(name)
    if (!hit) {
      hit = fetchPackument(name, registry)
      cache.set(name, hit)
    }
    return hit
  }
}

interface PublishedVersion {
  version: string
  manifest: Json
}

/** Published versions, newest first (prereleases included; only well-formed semver). */
export function publishedVersions(packument: unknown): PublishedVersion[] {
  return sortedPublished(packument).slice()
}

interface PublishedMemo {
  source: Json
  count: number
  list: PublishedVersion[]
}

/**
 * One packument is consulted repeatedly within a run (resolveSpec, then the
 * substitute search). Sort it once per packument object; the memo is dropped
 * when `versions` is replaced or its key count changes.
 */
const publishedMemo = new WeakMap<object, PublishedMemo>()

function sortedPublished(packument: unknown): PublishedVersion[] {
  const versionMap = asRecord(asRecord(packument).versions)
  const count = Object.keys(versionMap).length
  const memo = isRecord(packument) ? publishedMemo.get(packument) : undefined
  if (memo !== undefined && memo.source === versionMap && memo.count === count) return memo.list
  const out: PublishedVersion[] = []
  for (const [version, manifest] of Object.entries(versionMap)) {
    if (!isSemver(version) || !isRecord(manifest)) continue
    out.push({ version, manifest })
  }
  out.sort((a, b) => compareSemver(b.version, a.version))
  if (isRecord(packument)) publishedMemo.set(packument, { source: versionMap, count, list: out })
  return out
}

const NON_REGISTRY_SPEC = /^(?:workspace:|file:|link:|portal:|git\+|git:|github:|https?:|npm:|catalog:)/iu

/**
 * A dependency spec that names a version range or dist-tag of the registry
 * package with the same name. Aliases (`npm:`), git/github shorthand, URLs,
 * local paths and absolute paths do not: replacing one of those with a bare
 * version would change where the package comes from on restore.
 * Registry specs (semver ranges, tags) never contain a path separator or `:`.
 */
function isPlainRegistrySpec(spec: string): boolean {
  const s = spec.trim()
  return s !== '' && !/[:/\\]/.test(s) && !NON_REGISTRY_SPEC.test(s)
}

/**
 * The version a dependency spec resolves to in the published registry, or null
 * when it cannot be resolved (dist-tag missing, unsupported protocol, no match).
 */
export function resolveSpec(packument: unknown, spec: string): string | null {
  const s = spec.trim()
  if (s === '' || NON_REGISTRY_SPEC.test(s)) return null
  const doc = asRecord(packument)
  const versions = asRecord(doc.versions)
  const tags = asRecord(doc['dist-tags'])
  if (typeof tags[s] === 'string' && isSemver(tags[s] as string) && Object.hasOwn(versions, tags[s] as string)) return tags[s] as string
  if (isSemver(s)) return Object.hasOwn(versions, s) ? s : null
  for (const { version } of sortedPublished(doc)) {
    if (satisfiesRange(version, s) === true) return version
  }
  return null
}

/** The newest published version whose manifest explicitly declares compatibility with hostVersion. */
export function newestCompatible(packument: unknown, hostVersion: string): string | null {
  for (const { version, manifest } of sortedPublished(packument)) {
    if (hostCompatibility(manifest, hostVersion).status === 'compatible') return version
  }
  return null
}

function readInstalledManifest(profileDirectory: string, name: string): Json | null {
  try {
    const file = resolve(profileDirectory, 'node_modules', ...name.split('/'), 'package.json')
    if (!existsSync(file)) return null
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function countActions(items: AdviceItem[]): AdviceCounts {
  const counts: AdviceCounts = { keep: 0, switch: 0, skip: 0, note: 0 }
  for (const item of items) counts[item.action] += 1
  return counts
}

interface BackupPluginLike {
  name: string
  version: string
}

/**
 * Advise what the backup copy of package.json should record. Pure with respect
 * to the local profile: it reads installed manifests, never writes anything.
 */
export async function planBackup(
  files: FileEntry[],
  plugins: BackupPluginLike[],
  opts: AdviceOptions = {},
): Promise<Advice> {
  void files
  const hostVersion = opts.hostVersion !== undefined ? opts.hostVersion : detectHostVersion()
  const mode = 'backup' as const
  const finish = (status: AdviceStatus, items: AdviceItem[], headline: string, sub: string): Advice => ({
    mode,
    status,
    hostVersion: hostVersion ?? null,
    items,
    counts: countActions(items),
    headline,
    sub,
  })
  if (plugins.length === 0) return finish('no_plugins', [], '还没有要备份的插件。', '备份照常进行，只带走配置文件。')
  if (hostVersion === null || !isSemver(hostVersion)) {
    return finish(
      'no_host',
      plugins.map((p) => p.version === ''
        ? { name: p.name, action: 'keep' as const, host: true, from: '随 DSH 提供', title: '跟着 DSH 走', reason: '这个插件由 DSH 本体提供，备份里不用记版本。' }
        : { name: p.name, action: 'note' as const, from: p.version, title: '没认出 DSH 版本', reason: '没法判断插件配不配这台 DSH，备份里保留原来的版本范围。' }),
      '认不出当前的 DSH 版本。',
      '没法判断插件适不适合，备份会照原样记下，本机安装不动。',
    )
  }
  const profileDirectory = opts.profileDir ?? profileRoot()
  const registry = opts.registry ?? DEFAULT_REGISTRY
  const fetcher = opts.fetcher ?? createNpmFetcher(registry)
  const items: AdviceItem[] = []
  let offline = false
  let failedLookups = 0
  for (const plugin of plugins) {
    if (plugin.version === '') {
      items.push({ name: plugin.name, action: 'keep', host: true, from: '随 DSH 提供', title: '跟着 DSH 走', reason: '这个插件由 DSH 本体提供，备份里不用记版本。' })
      continue
    }
    const installed = readInstalledManifest(profileDirectory, plugin.name)
    if (installed === null) {
      items.push({ name: plugin.name, action: 'note', from: plugin.version, title: '没核对上', reason: '没读到本机安装的版本信息，备份里保留原来的版本范围。' })
      continue
    }
    const facts = factsOf(installed)
    const installedVersion = facts.version ?? plugin.version
    const verdict = hostCompatibility(installed, hostVersion)
    if (verdict.status === 'compatible') {
      if (!isPlainRegistrySpec(plugin.version)) {
        items.push({ name: plugin.name, action: 'note', from: installedVersion, title: '不是仓库版本号', reason: `本机装的 ${installedVersion} 适配 DSH ${hostVersion}，但依赖写的是「${plugin.version}」，不是仓库版本号；备份照原样保留，不改成确切版本。` })
        continue
      }
      items.push({ name: plugin.name, action: 'keep', from: installedVersion, to: installedVersion, title: '已适配', reason: `${installedVersion} 适配 DSH ${hostVersion}，备份里记下这个版本。` })
      continue
    }
    if (verdict.status === 'unknown') {
      items.push({ name: plugin.name, action: 'note', from: installedVersion, title: '没说明适配范围', reason: '插件没写支持哪些 DSH 版本，备份里照原样记下，本机安装不动。' })
      continue
    }
    const packument = await fetcher(plugin.name)
    if (packument === PACKUMENT_NOT_FOUND) {
      items.push({
        name: plugin.name,
        action: 'skip',
        from: installedVersion,
        title: '仓库里找不到',
        reason: `本机的 ${installedVersion} 不适配 DSH ${hostVersion}；插件仓库里也查不到它（可能没公开或还没发布），这份备份先不带它。`,
      })
      continue
    }
    if (packument === null) {
      offline = true
      failedLookups += 1
      items.push({ name: plugin.name, action: 'note', from: installedVersion, title: '没核对上', reason: '连不上插件仓库，没找到能替代的版本，备份里保留原来的版本范围。' })
      continue
    }
    const better = newestCompatible(packument, hostVersion)
    if (better !== null) {
      items.push({ name: plugin.name, action: 'switch', from: installedVersion, to: better, title: '备份换记旧版本', reason: `本机的 ${installedVersion} 不适配 DSH ${hostVersion}；备份里改记 ${better}，它声明支持这台 DSH。本机安装不动。` })
    } else {
      items.push({ name: plugin.name, action: 'skip', from: installedVersion, title: '先不放进备份', reason: `本机的 ${installedVersion} 不适配 DSH ${hostVersion}，已发布的版本里也没有声明支持的，这份备份先不带它。` })
    }
  }
  const counts = countActions(items)
  const total = items.length
  const hostProvided = items.filter((item) => item.action === 'keep' && item.host).length
  const versionedKeep = counts.keep - hostProvided
  if (offline) {
    const offlineSub = hostProvided > 0 && versionedKeep === 0 && counts.switch === 0
      ? `随 DSH 提供的 ${hostProvided} 个照常备份；没核对上的照原样记下。本机安装一个都不动。`
      : '它们照原样记进备份；其余插件按建议处理。本机安装一个都不动。'
    return finish(
      'offline',
      items,
      `有 ${failedLookups} 个插件没能核对，连不上插件仓库。`,
      offlineSub,
    )
  }
  // Host-provided bundles are listed for transparency but carry no version and
  // are not things this backup "records" — never count them as carried.
  const carried = versionedKeep + counts.switch + counts.note
  const onlyBackupChanges = '只改备份里记的版本。这台电脑上已经装好的插件，一个都不会动。'
  if (counts.switch > 0 || counts.skip > 0) {
    const parts: string[] = []
    if (counts.switch > 0) parts.push(`${counts.switch} 个改记成适配 DSH ${hostVersion} 的旧版本`)
    if (counts.skip > 0) parts.push(`${counts.skip} 个这份备份先不带`)
    if (counts.note > 0) parts.push(`${counts.note} 个没法核对、照原样记下`)
    if (carried === 0) {
      if (hostProvided > 0) {
        return finish(
          'ok',
          items,
          `随 DSH 提供的 ${hostProvided} 个照常备份；另外 ${counts.skip} 个版本不适配，这份备份先不带。`,
          onlyBackupChanges,
        )
      }
      return finish('ok', items, `这 ${total} 个插件，这份备份都先不带。`, '等有了适配这台 DSH 的版本再备份；本机安装不动。')
    }
    const carriedHead = hostProvided > 0
      ? `这份备份会记下 ${carried} 个插件，另有 ${hostProvided} 个随 DSH 提供；其中 ${parts.join('，')}。`
      : `这份备份会记下 ${carried} 个插件，其中 ${parts.join('，')}。`
    return finish(
      'ok',
      items,
      carriedHead,
      onlyBackupChanges,
    )
  }
  if (counts.note > 0) {
    if (versionedKeep === 0 && hostProvided === 0) {
      return finish('ok', items, `这 ${counts.note} 个插件都没法替你核对。`, '备份会照原样记下它们的版本范围，本机安装不动。')
    }
    if (versionedKeep === 0) {
      return finish(
        'ok',
        items,
        `随 DSH 提供的 ${hostProvided} 个不用记版本，另外 ${counts.note} 个插件没法核对。`,
        '没法核对的照原样记下版本范围。本机安装都不动。',
      )
    }
    return finish(
      'ok',
      items,
      `${versionedKeep} 个插件确认适配 DSH ${hostVersion}${hostProvided > 0 ? `，${hostProvided} 个随 DSH 提供` : ''}，另外 ${counts.note} 个没法核对。`,
      `确认适配的记下现在的版本；${hostProvided > 0 ? '随 DSH 提供的不记版本；' : ''}没法核对的照原样记下。本机安装都不动。`,
    )
  }
  if (versionedKeep === 0) {
    return finish(
      'ok',
      items,
      `这 ${hostProvided} 个插件都随 DSH 提供。`,
      '备份不用单独记它们的版本。这台电脑上已经装好的插件，一个都不会动。',
    )
  }
  const allFitsSub = hostProvided > 0
    ? `备份会记下 ${versionedKeep} 个需要单独装的插件现在的版本；随 DSH 提供的 ${hostProvided} 个不用记。本机安装不动。`
    : '备份会记下它们现在的版本，换台机器也能照着装。本机安装不动。'
  return finish(
    'ok',
    items,
    `这 ${total} 个插件都适配 DSH ${hostVersion}。`,
    allFitsSub,
  )
}

/** Parse the backup's package.json and produce a restore recommendation. */
export async function planRestore(
  backup: { files?: unknown },
  plugins: BackupPluginLike[],
  opts: AdviceOptions = {},
): Promise<Advice> {
  void backup
  const hostVersion = opts.hostVersion !== undefined ? opts.hostVersion : detectHostVersion()
  const mode = 'restore' as const
  // Only an explicit policy is surfaced on the advice. Old callers (and the
  // advisor tests) keep the previous shape and wording; the restore path,
  // which always knows the policy the user chose, gets it echoed back so the
  // client card and the executed plan cannot disagree.
  const notePolicy = opts.notePolicy
  const finish = (status: AdviceStatus, items: AdviceItem[], headline: string, sub: string): Advice => ({
    mode,
    status,
    hostVersion: hostVersion ?? null,
    items,
    counts: countActions(items),
    headline,
    sub,
    ...(notePolicy !== undefined ? { notePolicy } : {}),
  })
  if (plugins.length === 0) return finish('no_plugins', [], '这份备份里没有记录插件版本。', '只恢复配置文件，不动这台电脑上的插件。')
  if (hostVersion === null || !isSemver(hostVersion)) {
    return finish(
      'no_host',
      plugins.map((p) => p.version === ''
        ? { name: p.name, action: 'keep' as const, host: true, from: '随 DSH 提供', title: '跟着 DSH 走', reason: '这个插件由 DSH 本体提供，不用另装。' }
        : { name: p.name, action: 'note' as const, from: p.version, title: '没认出 DSH 版本', reason: '没法判断插件配不配这台 DSH，照备份原样恢复。' }),
      '认不出这台 DSH 的版本。',
      '没法判断哪个插件版本合适，可以照原样恢复；合不合适，要等启动后才知道。',
    )
  }
  const registry = opts.registry ?? DEFAULT_REGISTRY
  const fetcher = opts.fetcher ?? createNpmFetcher(registry)
  const items: AdviceItem[] = []
  let offline = false
  for (const plugin of plugins) {
    if (plugin.version === '') {
      items.push({ name: plugin.name, action: 'keep', host: true, from: '随 DSH 提供', title: '跟着 DSH 走', reason: '这个插件由 DSH 本体提供，不用另装。' })
      continue
    }
    const packument = await fetcher(plugin.name)
    if (packument === PACKUMENT_NOT_FOUND) {
      items.push({
        name: plugin.name,
        action: 'note',
        from: plugin.version,
        title: '仓库里找不到',
        reason: '插件仓库里查不到这个插件（可能没公开或还没发布）；照备份原样尝试安装。',
      })
      continue
    }
    if (packument === null) {
      offline = true
      items.push({ name: plugin.name, action: 'note', from: plugin.version, title: '没核对上', reason: '连不上插件仓库，没核对它配不配这台 DSH；照备份原样恢复。' })
      continue
    }
    const resolved = resolveSpec(packument, plugin.version)
    if (resolved === null) {
      const unsupported = NON_REGISTRY_SPEC.test(plugin.version.trim())
      items.push({
        name: plugin.name,
        action: 'note',
        from: plugin.version,
        title: unsupported ? '不是仓库版本号' : '找不到这个版本',
        reason: unsupported ? '这不是插件仓库的版本号，没法替你核对；照备份原样尝试安装。' : '仓库里没有符合备份范围的版本；照备份原样尝试安装。',
      })
      continue
    }
    const manifest = asRecord(asRecord(asRecord(packument).versions)[resolved])
    const verdict = hostCompatibility(manifest, hostVersion)
    if (verdict.status === 'compatible') {
      items.push({ name: plugin.name, action: 'keep', from: resolved, title: '原样恢复', reason: `${resolved} 声明支持 DSH ${hostVersion}，保持不动。` })
    } else if (verdict.status === 'unknown') {
      items.push({ name: plugin.name, action: 'note', from: resolved, title: '没说明适配范围', reason: '原版本没声明支持哪些 DSH 版本，照原样恢复；合不合适，要等启动后才知道。' })
    } else {
      const better = newestCompatible(packument, hostVersion)
      if (better !== null) {
        items.push({ name: plugin.name, action: 'switch', from: resolved, to: better, title: '换成旧版本', reason: `${resolved} 不适配 DSH ${hostVersion}；${better} 是声明支持它的最新版本。` })
      } else {
        items.push({ name: plugin.name, action: 'skip', from: resolved, title: '先跳过', reason: `${resolved} 不适配 DSH ${hostVersion}，已发布的版本里也没有声明支持的，先不装。` })
      }
    }
  }
  if (offline) {
    // No suggestion at all while the registry is unreachable: a lookup that did
    // answer may still be shown as "fits as-is", but nothing is switched or
    // skipped, so every other row is reported as unverified rather than as a
    // change the user would never get.
    const shown: AdviceItem[] = items.map((i) => {
      // A definitive "not in the registry" answer is still true when another
      // package's lookup timed out; keep it visible instead of calling it unverified.
      if (i.action === 'keep' || i.title === '仓库里找不到') return i
      return {
        name: i.name,
        action: 'note' as const,
        from: i.from,
        title: '未核对',
        reason: '仓库没连上，这次没法确认它配不配这台 DSH；照备份原样恢复，合不合适要等启动后才知道。',
      }
    })
    return finish(
      'offline',
      shown,
      '现在连不上插件仓库，没法告诉你哪个版本适合这台 DSH。',
      '可以照原样恢复。没核对过的插件可能不适配这台 DSH，恢复后请留意启动情况；也可以等联网后再来。',
    )
  }
  const counts = countActions(items)
  const hostProvided = items.filter((item) => item.action === 'keep' && item.host).length
  const versionedKeep = counts.keep - hostProvided
  const restorable = versionedKeep + counts.switch
  if (versionedKeep + counts.switch + counts.skip + counts.note === 0) {
    return finish(
      'ok',
      items,
      `这 ${hostProvided} 个插件都随 DSH 提供。`,
      `这台电脑是 DSH ${hostVersion}。备份不用另装插件，只恢复配置文件。`,
    )
  }
  if (counts.keep + counts.switch + counts.skip === 0) {
    if (hostProvided > 0) {
      return finish(
        'ok',
        items,
        `随 DSH 提供的 ${hostProvided} 个不用另装，另外 ${counts.note} 个没法核对。`,
        `这台电脑是 DSH ${hostVersion}。随 DSH 带的跟着它走；没法核对的照原样尝试，合不合适要等启动后才知道。`,
      )
    }
    return finish('ok', items, '备份里的插件版本没法核对。', '可以照备份原样恢复；合不合适，要等启动后才知道。')
  }
  // Host-provided bundles are always there, so only versioned keep/switch rows
  // count as plugins this restore can bring back or change.
  if (restorable === 0 && counts.skip > 0 && counts.note === 0) {
    return finish(
      'ok',
      items,
      `这份备份里的 ${counts.skip} 个插件，都还不支持这台 DSH（${hostVersion}）。`,
      '可以等插件更新后再试，或者升级 DSH。现在先不恢复这些插件。',
    )
  }
  const parts: string[] = []
  if (restorable > 0) parts.push(`${restorable} 个插件能恢复`)
  if (counts.switch > 0) parts.push(`${counts.switch} 个会换成适配这台 DSH 的旧版本`)
  if (counts.skip > 0) parts.push(`${counts.skip} 个先跳过`)
  if (counts.note > 0) parts.push(`${counts.note} 个没法核对、照原样尝试`)
  const sub = counts.switch > 0 || counts.skip > 0
      ? `这台电脑是 DSH ${hostVersion}。备份里记的原版本不会被改动；只按建议换版本或先跳过，不会在恢复前给已装插件做快照。`
    : counts.note > 0
      ? `这台电脑是 DSH ${hostVersion}。确认适配的保持原版本；没法核对的照原样尝试。`
      : `这台电脑是 DSH ${hostVersion}，这些插件都不用换版本。`
  return finish('ok', items, `${parts.join('，')}。`, sub)
}

/** Transform the backup copy's package.json. The input entries are never mutated. */
export function applyBackupAdvice(files: FileEntry[], advice: Advice): FileEntry[] {
  return files.map((file) => {
    if (file.path !== 'package.json' || !isRecord(file.json)) return file
    const json = structuredClone(file.json) as Json
    const deps = isRecord(json.dependencies) ? { ...json.dependencies } : undefined
    const dsh = isRecord(json.dsh) ? { ...json.dsh } : undefined
    const profile = dsh && isRecord(dsh.profile) ? { ...dsh.profile } : undefined
    let bundles = profile && Array.isArray(profile.bundles) ? profile.bundles.filter((b): b is string => typeof b === 'string') : undefined
    for (const item of advice.items) {
      if (item.action === 'skip') {
        if (deps) delete deps[item.name]
        if (bundles) bundles = bundles.filter((b) => b !== item.name)
      } else if ((item.action === 'keep' || item.action === 'switch') && item.to !== undefined) {
        if (deps && Object.hasOwn(deps, item.name)) deps[item.name] = item.to
      }
    }
    if (deps) json.dependencies = deps
    if (dsh && profile && bundles) {
      profile.bundles = bundles
      dsh.profile = profile
      json.dsh = dsh
    }
    return { ...file, json }
  })
}

/**
 * Transform the backup being restored: pin switched versions, drop skipped
 * plugins. With notePolicy 'skip' the note rows are dropped the same way a
 * skip row is; the other policies keep them — 'disable' turns them off after
 * install instead of mangling the manifest.
 */
export function applyRestoreAdvice(files: FileEntry[], advice: Advice, notePolicy?: NotePolicy): FileEntry[] {
  return files.map((file) => {
    if (file.path !== 'package.json' || !isRecord(file.json)) return file
    const json = structuredClone(file.json) as Json
    const deps = isRecord(json.dependencies) ? { ...json.dependencies } : undefined
    const dsh = isRecord(json.dsh) ? { ...json.dsh } : undefined
    const profile = dsh && isRecord(dsh.profile) ? { ...dsh.profile } : undefined
    let bundles = profile && Array.isArray(profile.bundles) ? profile.bundles.filter((b): b is string => typeof b === 'string') : undefined
    for (const item of advice.items) {
      if (item.action === 'switch' && item.to !== undefined) {
        if (deps && Object.hasOwn(deps, item.name)) deps[item.name] = item.to
      } else if (item.action === 'skip' || (item.action === 'note' && notePolicy === 'skip')) {
        if (deps) delete deps[item.name]
        if (bundles) bundles = bundles.filter((b) => b !== item.name)
      }
    }
    if (deps) json.dependencies = deps
    if (dsh && profile && bundles) {
      profile.bundles = bundles
      dsh.profile = profile
      json.dsh = dsh
    }
    return { ...file, json }
  })
}
