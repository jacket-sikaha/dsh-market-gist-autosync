/**
 * High-level operations the RPC handler exposes: test connection, backup now,
 * restore from a gist. These compose the config / gist / backup / restore /
 * install modules and own the cross-cutting concerns (token resolution,
 * gistId persistence, upload records, install-failure rollback).
 */
import {
  GIST_MAX_BYTES,
  activeProfile,
  deviceName,
  err,
  parseGistId,
  readBackupConfig,
  resolveToken,
  writeBackupConfig,
  profileRoot,
  type GistBackupConfig,
  type Result,
  type UploadRecord,
} from './config.js'
import { createGist, updateGist, verifyToken, readGistBackupContent, gistHttp, classify, failNet } from './gist.js'
import { collectProfileBackup, serializeBackup, buildBackupEnvelope, validateBackupStrict, remoteRestoreRefusal, unportableDeps, largestBackupEntries, backupPlugins, type ParsedBackup, type UnportableDep, type StrippedDepRecord } from './backup.js'
import { restoreBackup } from './restore.js'
import { installRestoredDeps, type InstallProgress } from './install.js'
import { orphanBundles, removeBundles, findDshInstallDir } from './analyze.js'
import { DEFAULT_NOTE_POLICY, disableNotePlugins, type NotePolicy, type DisableOutcome } from './plugin-disable.js'
import { planBackup, planRestore, applyBackupAdvice, applyRestoreAdvice, detectHostVersion, type Advice, type AdviceItem, type AdviceOptions } from './advisor.js'
import { PlanStore, backupPlanFingerprint, restorePlanFingerprint } from './plans.js'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { missingFromRestore, readMissing, mergeMissing } from './missing.js'

/**
 * Progress events a restore reports. The install phases come straight from
 * install.ts; the rest are the boundaries the UI needs to switch stages on.
 * Every event means "the previous stage finished": the UI derives stage
 * transitions from arrival order instead of needing explicit start/stop pairs.
 */
export type RestoreProgressEvent =
  | { phase: 'fetch' }
  | { phase: 'fetched'; bytes: number }
  | { phase: 'validated'; files: number }
  | { phase: 'written'; restored: number; skipped: number }
  | { phase: 'planned'; plugins: RestorePluginItem[] }
  | InstallProgress
  | { phase: 'boot'; errors: number }

export type ProgressFn = (p: RestoreProgressEvent) => void

/** Where a plugin sits in the restore plan; drives the category tabs in the UI. */
export type RestorePluginCategory = 'keep' | 'switch' | 'skip' | 'host' | 'note' | 'unknown'
/** What the restore has done to this plugin so far. */
export type RestorePluginStatus = 'pending' | 'running' | 'ok' | 'failed' | 'skipped' | 'present' | 'unknown' | 'unreached' | 'disabled'
export interface RestorePluginItem {
  name: string
  category: RestorePluginCategory
  from?: string
  to?: string
  title?: string
  reason?: string
  status: RestorePluginStatus
}

function adviceItemToPlugin(item: AdviceItem): RestorePluginItem {
  const category: RestorePluginCategory =
    item.action === 'keep' && item.host === true ? 'host' : item.action
  const out: RestorePluginItem = {
    name: item.name,
    category,
    status: category === 'host' ? 'present' : category === 'skip' ? 'skipped' : 'pending',
  }
  if (typeof item.from === 'string' && item.from !== '') out.from = item.from
  if (typeof item.to === 'string' && item.to !== '') out.to = item.to
  if (typeof item.title === 'string' && item.title !== '') out.title = item.title
  if (typeof item.reason === 'string' && item.reason !== '') out.reason = item.reason
  return out
}

/**
 * Advice the user is currently looking at. Accepting a plan executes exactly
 * this advice; see src/plans.ts. Process-local by design: a restarted host has
 * no card on screen to honour.
 */
export const pendingPlans = new PlanStore()

function hostForPlan(adviceOptions?: AdviceOptions): string | null {
  return adviceOptions?.hostVersion !== undefined ? adviceOptions.hostVersion : detectHostVersion()
}

/**
 * Read-only backup advice plus a plan id the UI can accept later. Nothing is
 * uploaded or modified here.
 */
export async function planBackupNow(adviceOptions?: AdviceOptions): Promise<Result> {
  try {
    const collected = collectProfileBackup()
    const advice = await planBackup(collected.files, backupPlugins(collected.files), adviceOptions)
    const stored = pendingPlans.put({
      mode: 'backup',
      advice,
      fingerprint: backupPlanFingerprint(collected.files, advice.hostVersion),
    })
    return { ok: true, advice, planId: stored.planId, expiresAt: stored.expiresAt }
  } catch (error) {
    return err('other', error instanceof Error ? error.message : String(error))
  }
}

/** Dependencies of the profile's manifest as it currently stands on disk. */
function readManifestDeps(profileDirectory: string): unknown {
  try {
    const manifest = JSON.parse(readFileSync(resolve(profileDirectory, 'package.json'), 'utf8'))
    return manifest?.dependencies
  } catch {
    return undefined
  }
}

export async function doTest(cfg: GistBackupConfig, host: string): Promise<Result> {
  const resolved = resolveToken(cfg)
  if (!resolved) return err('no_token', '未配置 Gist token（请在下方填写，或设置环境变量 DSH_GITHUB_TOKEN）')
  const token = resolved.token
  const r = await verifyToken(token, host)
  if (!r.ok) return r
  if (cfg.gistId.trim() !== '') {
    let gid: string
    try {
      gid = parseGistId(cfg.gistId)
    } catch (e) {
      return err('invalid_gist', e instanceof Error ? e.message : String(e))
    }
    const get = await gistHttp(token, 'GET', `/gists/${gid}`, undefined, host)
    if (get.netError) return failNet(get)
    if (get.status !== 200) return classify(get.status, get.body)
  }
  return { ok: true, message: `连接正常（token 来源：${resolved.source === 'env' ? '环境变量' : '已保存配置'}）` }
}

/**
 * gistOverride: when provided (including the empty string), it is the source of
 * truth for which gist to update — the UI field value, so "clear the field and
 * back up" really creates a fresh gist. undefined = use cfg.gistId (scheduled
 * backups, which have no UI context).
 */
export async function doBackup(
  cfg: GistBackupConfig,
  host: string,
  gistOverride?: string,
  source: 'scheduled' | 'manual' = 'manual',
  /**
   * Version advisor. When set, the backup copy of package.json is adjusted
   * (never the local installation): fitting plugins are pinned to the installed
   * version, incompatible ones are recorded at a compatible published version or
   * left out. `adviceOptions` exists for tests (inject host version / fetcher).
   */
  compat = false,
  adviceOptions?: AdviceOptions,
  /**
   * Id of the plan the user accepted (from planBackupNow). When present with
   * compat=true, that exact stored advice is executed — no registry lookup,
   * no recomputation — provided the manifest and host version still match what
   * was shown. Anything else returns plan_stale.
   */
  planId?: string,
): Promise<Result> {
  const resolved = resolveToken(cfg)
  if (!resolved) return err('no_token', '未配置 Gist token（请在下方填写，或设置环境变量 DSH_GITHUB_TOKEN）')
  let gid: string
  try {
    gid = parseGistId(gistOverride !== undefined ? gistOverride : cfg.gistId)
  } catch (e) {
    return err('invalid_gist', e instanceof Error ? e.message : String(e))
  }
  const token = resolved.token
  let files
  let containsSecrets = false
  let strippedDeps: UnportableDep[] = []
  let strippedBundles: string[] = []
  try {
    const collected = collectProfileBackup()
    files = collected.files
    containsSecrets = collected.containsSecrets
    strippedDeps = collected.strippedDeps
    strippedBundles = collected.strippedBundles
  } catch (e) {
    return err('other', e instanceof Error ? e.message : String(e))
  }
  let advice: Advice | null = null
  if (compat) {
    if (typeof planId === 'string' && planId !== '') {
      const taken = pendingPlans.take(planId, 'backup', backupPlanFingerprint(files, hostForPlan(adviceOptions)))
      if (!taken.ok) return err(taken.code, taken.error)
      advice = taken.plan.advice
      if (advice.status === 'ok' || advice.status === 'offline') files = applyBackupAdvice(files, advice)
    } else {
      try {
        advice = await planBackup(files, backupPlugins(files), adviceOptions)
        if (advice.status === 'ok' || advice.status === 'offline') files = applyBackupAdvice(files, advice)
      } catch {
        // The advisor is an aid, never a gate: a failure here leaves the backup
        // exactly as collected and says so in the result.
        advice = null
      }
    }
  }
  const strippedRecord: StrippedDepRecord[] = strippedDeps.map((d) => ({
    name: d.name,
    spec: d.spec,
    reason: '本地路径依赖（link:/file: 指向绝对路径），换机器后路径不存在',
    ...(strippedBundles.includes(d.name) ? { bundles: [d.name] } : {}),
  }))
  const backup = buildBackupEnvelope(files, strippedRecord)
  const content = serializeBackup(backup)
  const bytes = Buffer.byteLength(content)
  if (bytes > GIST_MAX_BYTES) {
    // Name what is taking the space. "Too large" alone leaves the user guessing,
    // and the exclusion list is not configurable — so the answer has to be
    // "these two files are the whole backup, shrink them".
    const detail = `；占用最大的是 ${largestBackupEntries(files).map((e) => `${e.path}（${(e.bytes / 1024).toFixed(1)}KB）`).join('、')}`
    return err(
      'too_large',
      `备份 ${(bytes / 1024).toFixed(0)}KB 超过 GitHub Gist 单文件 1MB 上限${detail}。GitHub 读取时会截断超过 1MB 的文件，恢复端只能拿到半份 JSON，所以这里不会上传。`,
    )
  }
  const isNew = gid === ''
  const ref = isNew ? await createGist(token, content, host) : await updateGist(token, gid, content, host)
  if (!ref.ok) return ref
  // Persist the gist id so the user never has to look it up. The upload record
  // itself is returned to the caller, which stores it in the storage domain
  // (history does not belong in the settings file).
  const newGistId = String(ref.gistId || gid)
  const gistUrl = String(ref.gistUrl || `https://gist.github.com/${newGistId}`)
  const record: UploadRecord = {
    gistId: newGistId,
    deviceName: cfg.deviceName.trim() || deviceName(),
    uploadedAt: new Date().toISOString(),
    status: isNew ? 'new' : 'update',
    bytes,
    source,
  }
  writeBackupConfig({ ...cfg, gistId: newGistId })
  // Tell the user what did not travel, rather than silently dropping it: this
  // backup is read by their other machines, and a plugin that vanishes there
  // with no explanation looks like data loss.
  const stripNote = strippedDeps.length > 0
    ? `；已排除 ${strippedDeps.length} 个指向本机路径的本地依赖（换机器后路径不存在，同步过去也无法安装）：${strippedDeps.map((d) => `${d.name}（${d.spec}）`).join('、')}${strippedBundles.length > 0 ? `，并同时移除了对应的 bundle 记录：${strippedBundles.join('、')}` : ''}`
    : ''
  const adviceNote = advice === null ? '' : `；${advice.headline}`
  return { ok: true, gistId: newGistId, gistUrl, bytes, isNew, record, containsSecrets, strippedDeps, strippedBundles, advice, message: stripNote === '' && adviceNote === '' ? undefined : `备份完成${stripNote}${adviceNote}` }
}

export async function doRestore(
  cfg: GistBackupConfig,
  host: string,
  gistInput: string,
  onProgress?: ProgressFn,
  /**
   * Version advisor. When set and the registry answered, the backup is adjusted
   * before writing: incompatible plugins are switched to the newest explicitly
   * compatible published version, or skipped when none exists. Offline / unknown
   * host means no suggestion is applied — the backup is restored as written.
   */
  compat = false,
  adviceOptions?: AdviceOptions,
  /**
   * Id of the restore plan the user accepted (from planRestoreFromGist). When
   * present with compat=true, exactly that advice is applied after the freshly
   * fetched Gist content and host version are checked against the plan's
   * fingerprint. No registry lookup happens at accept time.
   */
  planId?: string,
  /**
   * What to do with note rows: skip (drop dep + bundle), disable (install but
   * write disabled switch rows, the default) or enable (install as written).
   * Part of the plan fingerprint, so changing the choice invalidates the plan.
   */
  notePolicy: NotePolicy = DEFAULT_NOTE_POLICY,
): Promise<Result> {
  const resolved = resolveToken(cfg)
  if (!resolved) return err('no_token', '未配置 Gist token（请在下方填写，或设置环境变量 DSH_GITHUB_TOKEN）')
  let gid: string
  try {
    gid = parseGistId(gistInput || cfg.gistId)
  } catch (e) {
    return err('invalid_gist', e instanceof Error ? e.message : String(e))
  }
  if (gid === '') return err('invalid_gist', '请提供要恢复的 Gist id 或 URL')

  onProgress?.({ phase: 'fetch' })
  const got = await readGistBackupContent(resolved.token, gid, host)
  if (!got.ok) return got
  onProgress?.({ phase: 'fetched', bytes: got.content.length })
  let parsed: ParsedBackup
  try {
    parsed = JSON.parse(got.content)
  } catch {
    return err('invalid_gist', '备份文件内容不是有效 JSON')
  }
  // Strict validation, aligned with dshmarket's validatedBackup.
  const vErr = validateBackupStrict(parsed)
  if (vErr) return err('invalid_gist', vErr)
  // Remote restore gate (aligned with dshmarket's remote restore, 21259c1):
  // a Gist backup carrying `.npmrc` is refused before anything is written.
  // Gist is always a remote channel — there is no trusted local-folder path
  // in this plugin — so the refusal applies to every restore here.
  const refusal = remoteRestoreRefusal(parsed)
  if (refusal) return err('restore_refused', refusal)
  onProgress?.({ phase: 'validated', files: Array.isArray(parsed.files) ? parsed.files.length : 0 })

  // The plugin checklist rides along with the progress stream so the settings
  // card can show what this restore is about to touch while it runs. Start
  // from what the backup's package.json declares: the names are certain, the
  // per-plugin outcome is not yet ("unknown" until advice says otherwise).
  let plugins: RestorePluginItem[] = []
  try {
    plugins = backupPlugins(parsed.files).map((p) => {
      const item: RestorePluginItem = { name: p.name, category: 'unknown', status: 'pending' }
      if (p.version !== '') item.from = p.version
      return item
    })
  } catch {
    plugins = []
  }
  onProgress?.({ phase: 'planned', plugins })

  let advice: Advice | null = null
  if (compat) {
    if (typeof planId === 'string' && planId !== '') {
      const taken = pendingPlans.take(planId, 'restore', restorePlanFingerprint(got.content, hostForPlan(adviceOptions), notePolicy))
      if (!taken.ok) return err(taken.code, taken.error)
      advice = taken.plan.advice
      if (advice.status === 'ok') parsed = { ...parsed, files: applyRestoreAdvice(parsed.files, advice, notePolicy) }
    } else {
      try {
        advice = await planRestore(parsed, backupPlugins(parsed.files), { ...adviceOptions, notePolicy })
        if (advice.status === 'ok') parsed = { ...parsed, files: applyRestoreAdvice(parsed.files, advice, notePolicy) }
      } catch {
        advice = null
      }
    }
  }

  // Compatibility advice is what turns the neutral list into the categories the
  // UI tabs through. Only an `ok` advice is a plan that will actually run; any
  // other status leaves the rows "unknown" rather than inventing one.
  if (advice && advice.status === 'ok') {
    const byName = new Map<string, RestorePluginItem>()
    for (const item of advice.items) byName.set(item.name, adviceItemToPlugin(item))
    const merged = plugins.map((p) => byName.get(p.name) ?? p)
    const listed = new Set(plugins.map((p) => p.name))
    for (const item of advice.items) {
      if (!listed.has(item.name)) merged.push(adviceItemToPlugin(item))
    }
    plugins = merged
    onProgress?.({ phase: 'planned', plugins })
  }

  const result = restoreBackup(profileRoot(), parsed)
  if (!result.ok) return err('restore_failed', result.error || '恢复失败')
  // Envelopes from this plugin carry the machine-local deps the SOURCE machine
  // stripped (optional field: older envelopes and dshmarket's have none — an
  // empty list, same behaviour).
  const envelopeStripped = Array.isArray(parsed.stripped) ? parsed.stripped : []
  // Session-local records in the backup are deliberately not written back; say
  // so, because "the backup had 141 files, 140 were restored" otherwise reads
  // like a bug.
  const skipped = result.skipped ?? []
  onProgress?.({
    phase: 'written',
    restored: typeof result.restored === 'number' ? result.restored : 0,
    skipped: skipped.length,
  })

  // Detect link:/file: dependencies pointing at absolute paths on another
  // machine (aligned with dshmarket unportableDeps #205). New backups no longer
  // carry these — the backup half strips them (stripMachineLocalDeps) — but a
  // backup written by an older version, or by another tool, still can, so the
  // restore half reports what it sees.
  //
  // Reported from the manifest as it stands AFTER the install ran, not from the
  // incoming backup: install.ts prunes a machine-local dep whose path is gone,
  // and reporting the pre-install list would announce the same dependency twice
  // with contradictory advice — "pruned" in one sentence and "install it by
  // hand" in the next. Re-read the file so the message describes the profile
  // the user actually has.
  // A `switch` in the advice pinned the dependency to an exact published
  // version. Merging only rewrites package.json; if another copy of that
  // plugin is already in node_modules, the install probe would call it
  // "present" and the incompatible copy would stay. Hand those names to the
  // installer so pnpm actually reconciles them to the pin.
  const repinned = advice === null
    ? []
    : advice.items.filter((item) => item.action === 'switch' && item.to !== undefined).map((item) => item.name)
  const install = await installRestoredDeps(profileRoot(), onProgress, repinned)

  // Whatever did not make it onto this machine goes on the missing list so the
  // UI can offer "装回" later (installMissing). Persist even on the rollback
  // path below: the user will retry the restore, and the list keeps its history.
  const missingNow = missingFromRestore(envelopeStripped, install.pruneDetail)
  if (missingNow.length > 0) mergeMissing(missingNow)

  // If pnpm could not run at all AND nothing was installed AND we pruned
  // nothing (manifest untouched), the files are still valid — no rollback.
  // Roll back files ONLY when we pruned every single dependency (install ran,
  // everything failed): the manifest is now empty of plugins and the restore
  // achieved nothing, so mirror dshmarket and undo the file writes.
  if (!install.installed && install.prunedNames.length > 0 && install.installedNames.length === 0) {
    result.rollback?.()
    return err('restore_failed', `依赖全部安装失败，已回滚恢复。${install.summary}`)
  }

  // Install-but-disable for note rows. The row id only exists in the
  // INSTALLED package's dsh.bundle.patch, so this must run after the install:
  // applyRestoreAdvice saw only the backup and could not have known it.
  const disableOutcomes: DisableOutcome[] = []
  if (advice?.status === 'ok' && notePolicy === 'disable') {
    const noteNames = advice.items.filter((item) => item.action === 'note').map((item) => item.name)
    const manifestDeps = readManifestDeps(profileRoot())
    const installed = new Set(install.installedNames)
    const pruned = new Set(install.prunedNames)
    const candidates = noteNames.filter((name) => {
      if (pruned.has(name)) return false
      if (installed.has(name)) return true
      // Already-present packages (install probe said "present") count too: the
      // backup put them on this machine and their switch rows are just as unknown.
      return manifestDeps !== undefined && typeof manifestDeps === 'object' && Object.hasOwn(manifestDeps as Record<string, unknown>, name)
    })
    if (candidates.length > 0) disableOutcomes.push(...disableNotePlugins(candidates))
  }

  const warnings = unportableDeps(readManifestDeps(profileRoot()))

  // Boot pre-check (#339, aligned with dshmarket's restoredBootErrors /
  // orphanBundles). The loader reads dsh.profile.bundles and dies on the FIRST
  // name it cannot resolve — the whole profile, not just that plugin — and it
  // does so at the NEXT restart, with nothing tying that failure back to the
  // restore that caused it. The offending plugin is unloadable either way, so
  // drop the row and report it: that is what lets the rest of the profile boot
  // instead of landing the user in recovery mode.
  const orphans = orphanBundles(profileRoot(), findDshInstallDir())
  const droppedBundles = removeBundles(profileRoot(), orphans)
  onProgress?.({ phase: 'boot', errors: droppedBundles.length })
  // A bundle row that survived install but names a dropped dep would boot-block
  // the profile; if the plugin actually got installed by installMissing earlier
  // its bundle row was never re-added — offer that fact in the result so the UI
  // card can suggest a restart instead of a second restore.
  const missingAfterInstall = readMissing()
  const missingNote = missingAfterInstall.length > 0
    ? `；另有 ${missingAfterInstall.length} 个插件没能跟着备份来到这台机器（恢复完成后可在下方「未恢复插件」一键装回）：${missingAfterInstall.map((m) => m.name).join('、')}`
    : ''

  // Wording matters here: `warnings` is the POST-install manifest, so any dep
  // still listed is one that survived pruning — typically its local path exists
  // on this machine too, or the spec was relative. Saying "won't auto-install,
  // reinstall by hand" would contradict the "pruned" sentence above and send
  // the user to fix something that is already fine. The honest statement is
  // that these specs are machine-specific and travel badly.
  const warnNote = warnings.length > 0
    ? `；另有 ${warnings.length} 个依赖指向本机绝对路径，${warnings.map((w) => `${w.name}（${w.spec}）`).join('、')}——本机可用，但换机器后路径不存在，建议改为可移植的来源或在本机插件市场重装`
    : ''
  const bootNote = droppedBundles.length > 0
    ? `；启动预检发现 ${droppedBundles.length} 个无法解析的 bundle，已从 profile 移除（保留的话下次重启会直接进恢复模式）：${droppedBundles.join('、')}`
    : ''
  const skipNote = skipped.length > 0
    ? `；已跳过 ${skipped.length} 个只属于备份来源机器的文件：${skipped.join('、')}（run.json 记录的是那台机器上正在运行的 pnpm 进程号，写回来会让本机下次装插件报「process N is still running」）`
    : ''
  const disabledNames = disableOutcomes.filter((o) => o.disabledIds.length > 0).map((o) => o.name)
  const disabledNote = disabledNames.length > 0
    ? `，安装但先禁用 ${disabledNames.length} 个（${disabledNames.join('、')}；确认没问题后在插件页启用）`
    : ''
  const fallbackNotes = disableOutcomes.filter((o) => o.disabledIds.length === 0 && o.removedBundle)
    .map((o) => `${o.name}：${o.reason ?? '未能写禁用开关，已改为不随启动加载'}`)
  const skippedDisableNotes = disableOutcomes.filter((o) => o.disabledIds.length === 0 && !o.removedBundle)
    .map((o) => `${o.name}：${o.reason ?? '未改动'}`)
  const disableDetail = [...fallbackNotes, ...skippedDisableNotes].length > 0
    ? `；${[...fallbackNotes, ...skippedDisableNotes].join('；')}`
    : ''
  const adviceNote = advice === null
    ? ''
    : advice.status === 'ok'
      ? advice.counts.switch + advice.counts.skip > 0 || disabledNames.length > 0
        ? `已按你确认的建议处理了 ${advice.counts.switch + advice.counts.skip + disabledNames.length} 个插件（换版本 ${advice.counts.switch} 个，跳过 ${advice.counts.skip} 个${disabledNote}）。`
        : '插件版本不用换也不用跳过，按备份原样恢复。'
      : '这次没有按建议改动插件，备份按原样恢复。'
  return {
    ok: true,
    restored: result.restored,
    mergedManifest: result.mergedManifest,
    sessionLocalSkipped: skipped,
    installOk: install.installed,
    installedNames: install.installedNames,
    prunedNames: install.prunedNames,
    unportableDepsWarnings: warnings,
    bootErrors: droppedBundles,
    installStderr: install.stderrTail ?? [],
    missing: missingAfterInstall,
    advice,
    notePolicy,
    disabledPlugins: disabledNames,
    disableOutcomes,
    message: `已恢复 ${result.restored} 个文件到 profile「${activeProfile()}」${result.mergedManifest ? '（package.json 已合并，未覆盖现有插件）' : ''}。${install.summary}${adviceNote}${disableDetail}${skipNote}${warnNote}${bootNote}${missingNote}。重启 DSH 后生效。`,
  }
}

/**
 * Read a Gist backup and work out what restoring it onto this DSH would mean,
 * without writing anything. Same gates as doRestore (token, parse, strict
 * validation, remote .npmrc refusal) so the advice is never given for a backup
 * that could not be restored anyway.
 */
export async function planRestoreFromGist(
  cfg: GistBackupConfig,
  host: string,
  gistInput: string,
  adviceOptions?: AdviceOptions,
  notePolicy: NotePolicy = DEFAULT_NOTE_POLICY,
): Promise<Result> {
  const resolved = resolveToken(cfg)
  if (!resolved) return err('no_token', '未配置 Gist token（请在下方填写，或设置环境变量 DSH_GITHUB_TOKEN）')
  let gid: string
  try {
    gid = parseGistId(gistInput || cfg.gistId)
  } catch (e) {
    return err('invalid_gist', e instanceof Error ? e.message : String(e))
  }
  if (gid === '') return err('invalid_gist', '请提供要恢复的 Gist id 或 URL')
  const got = await readGistBackupContent(resolved.token, gid, host)
  if (!got.ok) return got
  let parsed: ParsedBackup
  try {
    parsed = JSON.parse(got.content)
  } catch {
    return err('invalid_gist', '备份文件内容不是有效 JSON')
  }
  const vErr = validateBackupStrict(parsed)
  if (vErr) return err('invalid_gist', vErr)
  const refusal = remoteRestoreRefusal(parsed)
  if (refusal) return err('restore_refused', refusal)
  const advice = await planRestore(parsed, backupPlugins(parsed.files), { ...adviceOptions, notePolicy })
  const stored = pendingPlans.put({
    mode: 'restore',
    advice,
    fingerprint: restorePlanFingerprint(got.content, advice.hostVersion, notePolicy),
    gistId: gid,
  })
  return { ok: true, gistId: gid, advice, planId: stored.planId, expiresAt: stored.expiresAt }
}
