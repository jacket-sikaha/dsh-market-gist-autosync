/**
 * The missing-plugins list: what a restore did not bring onto this machine,
 * persisted across restarts, and the one-click install-back (installMissing).
 *
 * Two sources feed the list:
 * - `stripped` from the backup envelope: machine-local deps (link:/file:) the
 *   backup half removed on the SOURCE machine (#205) — they never even tried
 *   to install here.
 * - install-time pruneDetail: deps the restore attempted but pnpm could not
 *   install (404 / network / no compatible version), pruned so the rest of the
 *   profile still boots.
 *
 * installMissing then retries each entry: look the package up in the registry,
 * pre-check host compatibility (same advisor the restore uses), install the
 * latest when it fits, else the newest explicitly compatible version. A
 * package that is simply not on npm stays on the list with the reason shown.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { configDirPath, writeFileAtomic, profileRoot } from './config.js'
import { spawnCmd, type PruneDetail } from './install.js'
import { hostCompatibility, newestCompatible, resolveSpec, createNpmFetcher, PACKUMENT_NOT_FOUND, detectHostVersion, type AdviceOptions } from './advisor.js'
import type { StrippedDepRecord } from './backup.js'

export interface MissingEntry {
  name: string
  /** Original spec from the backup (record for the user, not used for install). */
  spec?: string
  /** Why it is on the list, shown as-is in the card. */
  reason: string
  /** When the entry first landed on the list. */
  since: string
  /** Last install attempt, if any. */
  attemptedAt?: string
}

const MISSING_FILE = 'missing.json'

export function missingFilePath(): string {
  return join(configDirPath(), MISSING_FILE)
}

/** Read the persisted list; a missing or corrupt file reads as empty. */
export function readMissing(): MissingEntry[] {
  try {
    const parsed = JSON.parse(readFileSync(missingFilePath(), 'utf8')) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((e): e is MissingEntry => {
      if (e === null || typeof e !== 'object') return false
      const r = e as Record<string, unknown>
      return typeof r.name === 'string' && typeof r.reason === 'string'
    })
  } catch {
    return []
  }
}

export function writeMissing(entries: MissingEntry[]): void {
  writeFileAtomic(missingFilePath(), JSON.stringify(entries, null, 2) + '\n')
}

/** Merge new entries into the list (dedupe by name; a repeat refreshes reason). */
export function mergeMissing(entries: MissingEntry[]): MissingEntry[] {
  const current = readMissing()
  const byName = new Map(current.map((e) => [e.name, e]))
  for (const e of entries) {
    const hit = byName.get(e.name)
    if (hit) {
      hit.reason = e.reason
      hit.spec = e.spec ?? hit.spec
      // keep the original `since` — the plugin did not come back in between
    } else {
      byName.set(e.name, e)
    }
  }
  const merged = [...byName.values()]
  writeMissing(merged)
  return merged
}

/** Remove entries by name (installed successfully — they came back). */
export function clearMissing(names: string[]): MissingEntry[] {
  const drop = new Set(names)
  const kept = readMissing().filter((e) => !drop.has(e.name))
  writeMissing(kept)
  return kept
}

/** Collect missing entries from a restore's inputs, for doRestore to persist. */
export function missingFromRestore(stripped: StrippedDepRecord[] | undefined, pruneDetail: PruneDetail[] | undefined): MissingEntry[] {
  const now = new Date().toISOString()
  const entries: MissingEntry[] = []
  const seen = new Set<string>()
  for (const s of stripped ?? []) {
    if (seen.has(s.name)) continue
    seen.add(s.name)
    entries.push({ name: s.name, spec: s.spec, reason: s.reason, since: now })
  }
  for (const p of pruneDetail ?? []) {
    if (seen.has(p.name)) continue
    seen.add(p.name)
    entries.push({ name: p.name, reason: p.reason, since: now })
  }
  return entries
}

export interface InstallMissingOutcome {
  ok: boolean
  /** Per-entry result, in input order. */
  results: { name: string; installed: boolean; version?: string; reason?: string }[]
  /** Entries still on the list after this run. */
  missing: MissingEntry[]
  summary: string
}

/**
 * Retry every entry on the missing list (or the given subset). Each entry is
 * independent: one failure never blocks the others, and the manifest is
 * snapshotted before the run and restored on a hard error, so a crash leaves
 * the profile exactly as it was.
 */
export async function doInstallMissing(
  names?: string[],
  adviceOptions?: AdviceOptions,
): Promise<InstallMissingOutcome> {
  let list = readMissing()
  if (names && names.length > 0) {
    const want = new Set(names)
    list = list.filter((e) => want.has(e.name))
  }
  if (list.length === 0) {
    return { ok: true, results: [], missing: [], summary: '没有待装回的插件。' }
  }

  const root = profileRoot()
  const manifestFile = join(root, 'package.json')
  let manifestSnapshot: string | null = null
  try {
    manifestSnapshot = readFileSync(manifestFile, 'utf8')
  } catch {
    return { ok: false, results: [], missing: list, summary: `无法读取 profile 的 package.json（${manifestFile}），装回未执行。` }
  }

  const fetcher = adviceOptions?.fetcher ?? createNpmFetcher(adviceOptions?.registry)
  const hostVersion = adviceOptions?.hostVersion !== undefined ? adviceOptions.hostVersion : detectHostVersion()
  const results: InstallMissingOutcome['results'] = []
  const done = new Set<string>()
  // pnpm add writes the entry itself when it succeeds — "present in manifest
  // AND node_modules" is the only success signal that cannot lie.
  const inManifest = (name: string): boolean => {
    try {
      const m = JSON.parse(readFileSync(manifestFile, 'utf8')) as { dependencies?: Record<string, string> }
      return typeof m.dependencies?.[name] === 'string'
    } catch {
      return false
    }
  }

  try {
    for (const entry of list) {
      // A spec that is not a plain registry reference cannot be installed by
      // name (git+ / https: / github:…) — keep it on the list with the reason.
      const packument = await fetcher(entry.name)
      if (packument === PACKUMENT_NOT_FOUND) {
        results.push({ name: entry.name, installed: false, reason: '未发布：registry 里没有这个包（只能手动发版或拷贝源码）' })
        continue
      }
      if (packument === null) {
        results.push({ name: entry.name, installed: false, reason: 'registry 暂时访问不到（网络问题），稍后可重试' })
        continue
      }
      // Which version? latest when the host fits it, else the newest version
      // that explicitly fits, else give up with the reason stated.
      const distTags = (packument as Record<string, unknown>)['dist-tags'] as Record<string, string> | undefined
      const latest = distTags?.latest
      let pick: string | null = null
      let pickedWhy = ''
      if (latest) {
        const versions = (packument as Record<string, unknown>)['versions'] as Record<string, unknown> | undefined
        const verdict = versions ? hostCompatibility(versions[latest], hostVersion) : { status: 'unknown' as const }
        if (verdict.status === 'compatible') {
          pick = latest
          pickedWhy = ''
        }
      }
      if (pick === null) {
        if (hostVersion === null) {
          results.push({ name: entry.name, installed: false, reason: '无法检测本机 DSH 版本，未敢自动装回' })
          continue
        }
        pick = newestCompatible(packument, hostVersion)
        if (pick === null) {
          results.push({ name: entry.name, installed: false, reason: '没有与本机 DSH 版本兼容的发布版' })
          continue
        }
        pickedWhy = `最新版不适配本机 DSH，已选最新兼容版 ${pick}`
      }
      const resolved = resolveSpec(packument, pick) ?? pick
      const r = await spawnCmd('pnpm', ['add', `${entry.name}@${resolved}`, '--config.auto-install-peers=false', '--save-exact'], root)
      const present = r.exitCode === 0 && inManifest(entry.name)
      if (present) {
        done.add(entry.name)
        results.push({ name: entry.name, installed: true, version: resolved, ...(pickedWhy ? { reason: pickedWhy } : {}) })
      } else {
        const reason = /ERR_PNPM_NO_VERSION|404|not found/i.test(r.stderr)
          ? 'registry 里找不到这个包（可能未发布或已下架）'
          : `pnpm 安装失败（${r.spawnError ?? '退出码 ' + r.exitCode}）`
        results.push({ name: entry.name, installed: false, reason })
      }
    }
  } catch (e) {
    // Hard error mid-run: put the manifest back untouched — 装回失败不落痕.
    try {
      writeFileAtomic(manifestFile, manifestSnapshot)
    } catch {
      // best effort; results below still tell the user what happened
    }
    return {
      ok: false,
      results,
      missing: list,
      summary: `装回中断（${e instanceof Error ? e.message : String(e)}），package.json 已恢复原状。`,
    }
  }

  const kept = clearMissing([...done])
  for (const r of results) if (!r.installed) r.reason = r.reason ?? '未装回'
  const okCount = done.size
  const failCount = list.length - okCount
  const summary = okCount > 0 && failCount === 0
    ? `已装回 ${okCount} 个插件。重启 DSH 后生效。`
    : okCount > 0
      ? `已装回 ${okCount} 个，仍有 ${failCount} 个装不上（见下方原因）。`
      : '这次没有装回任何插件（见下方原因）。'
  return { ok: true, results, missing: kept, summary }
}
