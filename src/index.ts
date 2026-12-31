/**
 * dsh-market-gist-autosync — 把当前 DSH profile 的配置定时备份到 GitHub Gist。
 *
 * Host 半（Cordis 插件入口）。业务逻辑按职责拆分到同目录模块：
 *   config.ts      配置、路径、常量、token 解析、调度间隔
 *   gist.ts        GitHub Gist HTTP 与 create/update/read
 *   backup.ts      profile 文件收集、备份 envelope、严格校验（对齐 dshmarket）
 *   restore.ts     合并 manifest、原子写回、文件回滚
 *   install.ts     恢复后 pnpm install（含逐插件进度回调）
 *   operations.ts  test/backup/restore 高层编排
 *   rpc.ts         HTTP 工具（sendJson/sameOrigin/readJsonBody）
 *
 * 本文件只做 Cordis 接线：inject、Config schema、apply（定时调度 + RPC 路由）。
 */
import { createRequire } from "node:module";
import z from "@deepseek-ai/schemastery";
import {
  deviceName,
  activeProfile,
  initProfileContext,
  readBackupConfig,
  writeBackupConfig,
  scheduleIntervalMs,
  GIST_TOKEN_ENV,
  GIST_MAX_BYTES,
  MAX_UPLOAD_RECORDS,
  err,
  type GistBackupConfig,
  type UploadRecord,
} from "./config.js";
import { doBackup, doRestore, doTest, planBackupNow, planRestoreFromGist } from "./operations.js";
import { DEFAULT_NOTE_POLICY, isNotePolicy } from "./plugin-disable.js";
import type { RestoreProgressEvent, RestorePluginItem } from "./operations.js";
import { readMissing, clearMissing, doInstallMissing } from "./missing.js";
import { previewProfileBackup } from "./backup.js";
import { sendJson, sameOrigin, readJsonBody } from "./rpc.js";
import {
  openUploadStore,
  migrateLegacyUploads,
  type UploadStore,
} from "./storage.js";
// Re-export test surface so existing scripts keep working.
export { mergeManifests, restoreBackup } from "./restore.js";
export {
  validateBackupStrict,
  collectProfileBackup,
  serializeBackup,
  buildBackupEnvelope,
  unportableDeps,
  stripMachineLocalDeps,
  entryText,
  largestBackupEntries,
  previewProfileBackup,
  backupFileTier,
  isNpmrcPath,
  remoteRestoreRefusal,
} from "./backup.js";
export { installRestoredDeps } from "./install.js";
export {
  openUploadStore,
  migrateLegacyUploads,
  uploadDomainSpec,
} from "./storage.js";
export {
  initProfileContext,
  activeProfile,
  SESSION_LOCAL_RECORD,
} from "./config.js";
export {
  analyzeBundles,
  orphanBundles,
  removeBundles,
  findDshInstallDir,
  resolvePackageDir,
  INBOX_BUNDLES,
} from "./analyze.js";
export {
  DEFAULT_NOTE_POLICY,
  isNotePolicy,
  bundleRowIds,
  disableNotePlugins,
} from "./plugin-disable.js";
export type { NotePolicy, DisableOutcome, DisableOptions } from "./plugin-disable.js";
export { planRestoreFromGist, planBackupNow, pendingPlans } from "./operations.js";
export {
  readMissing,
  writeMissing,
  mergeMissing,
  clearMissing,
  missingFromRestore,
  doInstallMissing,
  missingFilePath,
} from "./missing.js";
export { PlanStore, backupPlanFingerprint, restorePlanFingerprint } from "./plans.js";
export {
  DEFAULT_REGISTRY,
  detectHostVersion,
  manifestFacts,
  hostCompatibility,
  createNpmFetcher,
  publishedVersions,
  resolveSpec,
  newestCompatible,
  planBackup,
  planRestore,
  applyBackupAdvice,
  applyRestoreAdvice,
  PACKUMENT_NOT_FOUND,
} from "./advisor.js";

const name = "dsh-market-gist-autosync";

// 插件自身版本号：直接读包根 package.json，发版只改一处（package.json）。
// lib/index.js 由 vite 打包为单文件，运行时位于 <pluginRoot>/lib/，
// createRequire 按文件位置解析 ../package.json，正是已安装插件的根目录。
function pluginVersion(): string {
  try {
    const req = createRequire(import.meta.url);
    const pkg = req("../package.json") as { version?: string };
    return typeof pkg.version === "string" ? pkg.version : "unknown";
  } catch {
    return "unknown";
  }
}
const VERSION = pluginVersion();

const inject = ["webServer"];

const Config: z<{ gistApiHost: string }> = z.object({
  gistApiHost: z.string().default("api.github.com"),
});

type StageStatus = "pending" | "running" | "ok" | "fail";

/** One row of the restore progress view. */
interface RestoreStage {
  key: string;
  label: string;
  status: StageStatus;
  /** Right-hand text: byte count, plugin count, or the failure reason. */
  detail: string;
  /** Wall time from the stage starting to its result landing. */
  ms: number | null;
}

interface RestoreCounters {
  resolved: number;
  reused: number;
  added: number;
}

interface RestoreSummary {
  ok: boolean;
  files: number;
  installed: number;
  skipped: number;
  /** Note plugins that were installed but left disabled. */
  disabled: number;
  durationMs: number;
  message: string;
}

/**
 * Live restore progress, kept in memory for the client to poll.
 *
 * The stages are ordered the way a restore runs, and every progress event
 * means "the stage before this one finished" — the UI therefore never has to
 * reconcile start/stop pairs, it just watches the statuses.
 */
interface RestoreProgressState {
  active: boolean;
  done: boolean;
  /** Whether the restore finished successfully; the RPC envelope owns `ok`. */
  success: boolean | null;
  startedAt: number;
  updatedAt: number;
  /** Bumped on every change so the client can skip identical polls. */
  seq: number;
  stages: RestoreStage[];
  /** When each stage started; parallel to `stages`, not sent to the client. */
  starts: number[];
  counters: RestoreCounters | null;
  /** Per-plugin checklist shown as category tabs while the restore runs. */
  plugins: RestorePluginItem[];
  /** Human-readable log, for the details panel. */
  lines: string[];
  /** pnpm's own output when the install failed. */
  stderr: string[];
  summary: RestoreSummary | null;
}

const RESTORE_STAGES: Array<{ key: string; label: string }> = [
  { key: "fetch", label: "读取备份" },
  { key: "validate", label: "格式校验" },
  { key: "write", label: "写入文件" },
  { key: "probe", label: "依赖比对" },
  { key: "install", label: "安装依赖" },
  { key: "boot", label: "启动自检" },
];

function fmtBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function resetRestoreProgress(): RestoreProgressState {
  const now = Date.now();
  const stages: RestoreStage[] = RESTORE_STAGES.map((s) => ({
    ...s,
    status: "pending" as StageStatus,
    detail: "",
    ms: null,
  }));
  // The first stage is running the moment the restore is accepted, so the card
  // has something to show before the first progress event arrives.
  stages[0].status = "running";
  return {
    active: true,
    done: false,
    success: null,
    startedAt: now,
    updatedAt: now,
    seq: 0,
    stages,
    starts: RESTORE_STAGES.map(() => now),
    counters: null,
    plugins: [],
    lines: [],
    stderr: [],
    summary: null,
  };
}

let restoreProgress: RestoreProgressState = {
  active: false,
  done: true,
  success: null,
  startedAt: 0,
  updatedAt: 0,
  seq: 0,
  stages: RESTORE_STAGES.map((s) => ({ ...s, status: "pending" as StageStatus, detail: "", ms: null })),
  starts: RESTORE_STAGES.map(() => 0),
  counters: null,
  plugins: [],
  lines: [],
  stderr: [],
  summary: null,
};

/** Shallow copy, so a poll cannot observe an object the restore is mutating. */
function restoreStateSnapshot(): RestoreProgressState {
  return {
    ...restoreProgress,
    stages: restoreProgress.stages.map((s) => ({ ...s })),
    starts: [...restoreProgress.starts],
    counters: restoreProgress.counters ? { ...restoreProgress.counters } : null,
    plugins: restoreProgress.plugins.map((p) => ({ ...p })),
    lines: [...restoreProgress.lines],
    stderr: [...restoreProgress.stderr],
    summary: restoreProgress.summary ? { ...restoreProgress.summary } : null,
  };
}

function pushLine(state: RestoreProgressState, line: string): void {
  // The slow install path emits two lines per plugin; a big profile would
  // otherwise keep megabytes of text alive for a panel nobody scrolled.
  if (state.lines.length < 400) state.lines.push(line);
}

/** Close everything before `index` and make that stage the running one. */
function advanceTo(state: RestoreProgressState, index: number): void {
  const now = Date.now();
  for (let i = 0; i < index; i++) {
    const stage = state.stages[i];
    if (stage.status === "pending" || stage.status === "running") {
      stage.status = "ok";
      stage.ms = now - state.starts[i];
    }
  }
  const next = state.stages[index];
  if (next && next.status === "pending") {
    next.status = "running";
    state.starts[index] = now;
  }
}

function applyRestoreProgress(p: RestoreProgressEvent): void {
  const state = restoreProgress;
  state.updatedAt = Date.now();
  state.seq += 1;
  switch (p.phase) {
    case "planned":
      state.plugins = p.plugins.map((item) => ({ ...item }));
      return;
    case "fetch":
      pushLine(state, "正在下载备份…");
      return;
    case "fetched":
      advanceTo(state, 1);
      state.stages[0].detail = fmtBytes(p.bytes);
      pushLine(state, `已下载 ${fmtBytes(p.bytes)}`);
      return;
    case "validated":
      advanceTo(state, 2);
      state.stages[1].detail = `${p.files} 个文件`;
      pushLine(state, `格式校验通过（${p.files} 个文件）`);
      return;
    case "written":
      advanceTo(state, 3);
      state.stages[2].detail = `${p.restored} 个文件${p.skipped > 0 ? `，跳过 ${p.skipped}` : ""}`;
      pushLine(state, `已写入 ${p.restored} 个文件${p.skipped > 0 ? `（跳过 ${p.skipped} 个本机记录）` : ""}`);
      return;
    case "probe": {
      advanceTo(state, 4);
      state.stages[3].detail = p.missing.length > 0 ? `需装 ${p.missing.length} 个` : "均已安装";
      pushLine(
        state,
        p.missing.length > 0
          ? `需安装 ${p.missing.length} 个插件：${p.missing.join("、")}`
          : "依赖均已安装",
      );
      const missing = new Set(p.missing);
      for (const item of state.plugins) {
        if (item.category === "skip") item.status = "skipped";
        else if (item.category === "host") item.status = "present";
        else item.status = missing.has(item.name) ? "pending" : "present";
      }
      return;
    }
    case "install-all": {
      advanceTo(state, 4);
      state.counters = null;
      for (const item of state.plugins) {
        if (item.status === "pending") item.status = "running";
      }
      pushLine(state, "正在安装依赖…");
      return;
    }
    case "install-count":
      // Counts are packages, not plugins — one plugin pulls dozens — so they
      // stay counters rather than becoming a percentage.
      state.counters = { resolved: p.resolved, reused: p.reused, added: p.added };
      return;
    case "install-one": {
      state.counters = null;
      state.stages[4].detail = `${p.index}/${p.total}`;
      pushLine(state, `正在安装 ${p.name}（${p.index}/${p.total}）…`);
      for (const item of state.plugins) {
        if (item.name === p.name) item.status = "running";
      }
      return;
    }
    case "done-one": {
      for (const item of state.plugins) {
        if (item.name === p.name) item.status = p.ok ? "ok" : "failed";
      }
      pushLine(state, `${p.name} ${p.ok ? "✓ 安装成功" : "✗ 安装失败"}`);
      return;
    }
    case "boot": {
      advanceTo(state, 5);
      const boot = state.stages[5];
      boot.status = "ok";
      boot.ms = Date.now() - state.starts[5];
      boot.detail = p.errors > 0 ? `移除 ${p.errors} 个` : "通过";
      pushLine(
        state,
        p.errors > 0 ? `启动预检：移除 ${p.errors} 个无法解析的 bundle` : "启动预检通过",
      );
      return;
    }
    default:
      return;
  }
}

/** Seal the state after doRestore settles, success or failure. */
function finishRestoreProgress(result: Record<string, unknown>, startedAt: number): void {
  const state = restoreProgress;
  const now = Date.now();
  const ok = result.ok === true;
  state.active = false;
  state.done = true;
  state.success = ok;
  state.updatedAt = now;
  state.seq += 1;
  // On failure the stage that was still running is the one to blame: "依赖安装"
  // failing is actionable, a red line across the whole card is not. Stages that
  // never started stay pending instead of being marked done.
  let failedIndex = -1;
  if (!ok) {
    const running = state.stages.findIndex((stage) => stage.status === "running");
    if (running >= 0) {
      failedIndex = running;
    } else {
      for (let i = state.stages.length - 1; i >= 0; i -= 1) {
        if (state.stages[i].ms !== null) {
          failedIndex = i;
          break;
        }
      }
      if (failedIndex < 0) failedIndex = 0;
    }
  }
  for (let i = 0; i < state.stages.length; i++) {
    if (i === failedIndex) continue;
    const stage = state.stages[i];
    if (stage.status === "running") {
      stage.status = "ok";
      stage.ms = Math.max(0, now - state.starts[i]);
    }
  }
  if (!ok) {
    const failed = state.stages[failedIndex];
    failed.status = "fail";
    failed.ms = Math.max(0, now - state.starts[failedIndex]);
    const reason = typeof result.error === "string" ? result.error : "恢复失败";
    failed.detail = reason.length > 40 ? `${reason.slice(0, 40)}…` : reason;
    state.lines.push(`恢复失败：${reason}`);
  }
  // Close the per-plugin checklist from the restore's own report. Names in
  // installedNames succeeded; names in prunedNames were dropped after failing.
  // Anything still pending on a successful run was already present on disk,
  // while a failed run leaves untouched rows honest about never being reached.
  const installedSet = new Set(
    Array.isArray(result.installedNames)
      ? result.installedNames.filter((name): name is string => typeof name === "string")
      : [],
  );
  const prunedSet = new Set(
    Array.isArray(result.prunedNames)
      ? result.prunedNames.filter((name): name is string => typeof name === "string")
      : [],
  );
  const disabledSet = new Set(
    Array.isArray(result.disabledPlugins)
      ? result.disabledPlugins.filter((name): name is string => typeof name === "string")
      : [],
  );
  for (const item of state.plugins) {
    if (item.category === "skip") {
      item.status = "skipped";
      continue;
    }
    if (item.category === "host") {
      item.status = "present";
      continue;
    }
    if (disabledSet.has(item.name)) {
      item.status = "disabled";
      continue;
    }
    if (installedSet.has(item.name)) {
      item.status = "ok";
      continue;
    }
    if (prunedSet.has(item.name)) {
      item.status = "failed";
      continue;
    }
    if (ok) {
      if (result.installOk === false) {
        // The dependency install did not finish. A row that was mid-flight is
        // the one that failed; rows still queued were never reached.
        if (item.status === "running") item.status = "failed";
        else if (item.status === "pending" || item.status === "unknown") item.status = "unreached";
      } else if (item.status === "pending" || item.status === "running" || item.status === "unknown") {
        item.status = "present";
      }
    } else if (item.status === "running") {
      item.status = "failed";
    } else if (item.status === "pending" && result.installOk === false) {
      item.status = "failed";
    } else if (item.status === "pending" || item.status === "unknown") {
      // The run stopped before this plugin was reached: say so instead of
      // leaving a "pending" row that reads like it is still queued.
      item.status = "unreached";
    }
  }
  state.summary = {
    ok,
    files: typeof result.restored === "number" ? result.restored : 0,
    installed: Array.isArray(result.installedNames) ? result.installedNames.length : 0,
    skipped: Array.isArray(result.sessionLocalSkipped) ? result.sessionLocalSkipped.length : 0,
    disabled: Array.isArray(result.disabledPlugins) ? result.disabledPlugins.length : 0,
    durationMs: now - startedAt,
    message:
      typeof result.message === "string"
        ? result.message
        : typeof result.error === "string"
          ? result.error
          : "",
  };
  state.stderr = Array.isArray(result.installStderr)
    ? result.installStderr.filter((line): line is string => typeof line === "string")
    : [];
}

/**
 * Backup mutex. A backup collects the live profile and PATCHes a single gist:
 * two concurrent backups race the same file, and a "create fresh gist" run
 * racing a scheduled "update" run can spawn a second orphan gist whose id
 * then overwrites the real one in config.json. Scheduled runs SKIP (log +
 * skip this tick); manual runs are rejected so the UI can surface the clash.
 */
let backupInFlight = false;

async function apply(ctx: any, rawConfig: any) {
  const apiHost: string = rawConfig?.gistApiHost ?? "api.github.com";

  // Resolve the booted profile (desktopProfiles on Desktop, --profile argv on
  // plain dsh web) BEFORE anything reads activeProfile()/profileRoot().
  initProfileContext(ctx);

  let interval: ReturnType<typeof setInterval> | undefined;
  /** ETA (epoch ms) of the next scheduled backup, null when the timer is off. */
  let nextRunAt: number | null = null;

  // Upload records live in the dsh-storage domain (schema-validated, crash-safe
  // KV), not in the settings file.
  //
  // The domain service is PROVIDED ASYNCHRONOUSLY by @deepseek-ai/dsh-storage-domain
  // (it waits for its own storage backend via ctx.inject before calling
  // provide('storageDomain')). A one-shot ctx.get() at apply() time therefore
  // races that provisioning: when it loses, the plugin used to fall back to
  // config.json permanently and records split across the two stores. Retry
  // until the service appears, so the store is opened once it is available.
  const STORAGE_OPEN_RETRY_MS = 250;
  const STORAGE_OPEN_TIMEOUT_MS = 15_000;
  const openStoreWhenReady = async (): Promise<UploadStore | null> => {
    const deadline = Date.now() + STORAGE_OPEN_TIMEOUT_MS;
    for (;;) {
      // The service is provided asynchronously; retry silently until it shows.
      if (ctx.get("storageDomain") === undefined) {
        if (Date.now() >= deadline) {
          console.error(
            "[gist-autosync] storage domain service never appeared, falling back to config.json",
          );
          return null;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, STORAGE_OPEN_RETRY_MS),
        );
        continue;
      }
      // Service is present: an open failure is deterministic (schema/backend),
      // not a provisioning race — fail once, don't spam retries.
      try {
        const store = await openUploadStore(ctx);
        if (store) {
          const moved = await migrateLegacyUploads(store);
          if (moved > 0)
            ctx.logger?.info?.(
              "migrated legacy upload record(s) into the storage domain",
            );
          return store;
        }
        return null;
      } catch (e) {
        console.error(
          "[gist-autosync] storage domain open failed, falling back to config.json: " +
            (e instanceof Error ? e.message : String(e)),
        );
        return null;
      }
    }
  };
  const storePromise: Promise<UploadStore | null> = openStoreWhenReady();

  /**
   * Upload records, MERGED from both stores.
   *
   * The domain is the destination, but config.json rows written by an earlier
   * layout (or by a boot that lost the provisioning race before this fix) are
   * still real history and must not disappear from the UI. Merge by
   * (gistId, uploadedAt) and keep the newest MAX_UPLOAD_RECORDS.
   */
  const listUploads = async (): Promise<UploadRecord[]> => {
    const legacy = (readBackupConfig().uploads || []).filter(
      (u) => typeof u?.gistId === "string",
    );
    const store = await storePromise;
    if (!store) return legacy;
    const seen = new Set<string>();
    const merged: UploadRecord[] = [];
    for (const u of [...store.list(), ...legacy]) {
      const key = u.gistId + "|" + u.uploadedAt;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(u);
    }
    merged.sort((a, b) => (a.uploadedAt < b.uploadedAt ? 1 : -1));
    return merged.slice(0, MAX_UPLOAD_RECORDS);
  };

  /** Persist the record doBackup produced (store when available, else legacy). */
  const recordUpload = async (record: UploadRecord): Promise<void> => {
    const store = await storePromise;
    if (store) {
      await store.put(record);
    } else {
      const cfg = readBackupConfig();
      writeBackupConfig({
        ...cfg,
        uploads: [record, ...(cfg.uploads || [])].slice(0, 20),
      });
    }
  };

  /**
   * doBackup + record persistence, shared by the timer and the RPC.
   *
   * Mutex: only one backup at a time. Scheduled runs that collide are
   * skipped (returning a no-op Result with code 'backup_in_progress'); manual
   * runs that collide are rejected the same way so the UI can toast it.
   *
   * Failure recording: when doBackup returns !ok, we persist a 'failed' record
   * so the broken backup chain is visible in the upload-history UI instead of
   * only in a console.error nobody reads. The gistId on a failure is the
   * configured one (or '-' when none is saved yet) — the attempt never reached
   * GitHub, so there is no real id to record.
   */
  const runBackup = async (
    gistOverride?: string,
    source: "scheduled" | "manual" = "manual",
    compat = false,
    planId?: string,
  ) => {
    if (backupInFlight) {
      // A skip, not a failure: do not pollute the history with a red row.
      return err("backup_in_progress", "已有备份操作正在进行，请稍后再试");
    }
    backupInFlight = true;
    try {
      const cfg = readBackupConfig();
      const r = await doBackup(cfg, apiHost, gistOverride, source, compat, undefined, planId);
      // On success, persist the success record doBackup produced.
      if (r.ok && r.record) {
        try {
          await recordUpload(r.record as UploadRecord);
        } catch (e) {
          console.error(
            `[gist-autosync] failed to record upload: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
        return r;
      }
      // On failure, persist a 'failed' record so the gap is visible in the
      // UI history instead of silently swallowed. The configured gistId is
      // the best label we have (the attempt may not have reached GitHub).
      //
      // Type narrowing: Result's ok:true branch carries an index signature
      // ([k: string]: unknown), so a successful-but-recordless result leaves
      // r typed as the success branch where .error is unknown. Guard with
      // !r.ok so TS knows we are in the error branch where .error is string.
      if (!r.ok) {
        const failed: UploadRecord = {
          gistId: (gistOverride ?? cfg.gistId).trim() || "-",
          deviceName: cfg.deviceName.trim() || deviceName(),
          uploadedAt: new Date().toISOString(),
          status: "failed",
          bytes: 0,
          source,
          error: r.error,
        };
        try {
          await recordUpload(failed);
        } catch (e) {
          console.error(
            `[gist-autosync] failed to record failed upload: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      return r;
    } finally {
      backupInFlight = false;
    }
  };

  /** Wipe upload history (domain store when available, else legacy file). */
  const clearUploads = async (): Promise<void> => {
    const store = await storePromise;
    if (store) {
      await store.clear();
    } else {
      const cfg = readBackupConfig();
      writeBackupConfig({ ...cfg, uploads: [] });
    }
  };

  const schedule = (cfg: GistBackupConfig) => {
    if (interval) {
      clearInterval(interval);
      interval = undefined;
    }
    nextRunAt = null;
    if (cfg.scheduleEnabled) {
      const ms = scheduleIntervalMs(cfg);
      // Track the ETA of the next scheduled run so the UI can show it.
      // Updated again on every tick — the interval keeps firing.
      nextRunAt = Date.now() + ms;
      interval = setInterval(() => {
        nextRunAt = Date.now() + ms;
        // Scheduled backups have no one to ask: apply the advisor silently.
        // It only ever changes the backup copy, never the local installation.
        runBackup(undefined, "scheduled", true)
          .then((r) => {
            if (!r.ok)
              console.error(
                `[gist-autosync] scheduled backup failed: ${r.error}`,
              );
          })
          .catch((e) =>
            console.error(
              `[gist-autosync] scheduled backup error: ${e instanceof Error ? e.message : String(e)}`,
            ),
          );
      }, ms);
      interval.unref?.();
    }
  };

  ctx.effect(() => {
    const stop = () => {
      if (interval) {
        clearInterval(interval);
        interval = undefined;
      }
      // Release the domain handle when this fiber stops.
      void storePromise.then((store) => store?.close()).catch(() => {});
    };
    schedule(readBackupConfig());
    return stop;
  });

  // Keep the route owned by this plugin's fiber: register() returns the
  // disposer, and ctx.effect() runs it on dispose/HMR reload. Without this
  // the stale route stays on the host webserver and a re-apply throws
  // "duplicate exact route '/dsh-market-gist-autosync/rpc'".
  ctx.effect(() => ctx.webServer.register({
    kind: "exact",
    path: "/dsh-market-gist-autosync/rpc",
    handler: async (request: any, response: any) => {
      if (request.method !== "POST") {
        response.writeHead(405, { allow: "POST" });
        response.end();
        return;
      }
      if (!sameOrigin(request))
        return sendJson(response, 403, { error: "untrusted origin" });
      try {
        const body = await readJsonBody(request);
        const action = body.action;
        if (action === "getConfig") {
          const envToken =
            typeof process.env[GIST_TOKEN_ENV] === "string" &&
            process.env[GIST_TOKEN_ENV].trim() !== "";
          const cfg = readBackupConfig();
          sendJson(response, 200, {
            ok: true,
            config: { ...cfg, uploads: await listUploads() },
            deviceNameDetected: deviceName(),
            activeProfile: activeProfile(),
            envTokenSet: envToken,
            version: VERSION,
            nextRunAt,
            missing: readMissing(),
          });
        } else if (action === "saveConfig") {
          const incoming = (body.config as Partial<GistBackupConfig>) || {};
          const cfg = { ...readBackupConfig(), ...incoming };
          cfg.scheduleEnabled = Boolean(cfg.scheduleEnabled);
          cfg.scheduleIntervalValue = Math.max(
            1,
            Number(cfg.scheduleIntervalValue) || 24,
          );
          cfg.scheduleIntervalUnit =
            cfg.scheduleIntervalUnit === "minute" ? "minute" : "hour";
          writeBackupConfig(cfg);
          schedule(cfg);
          sendJson(response, 200, { ok: true, config: cfg });
        } else if (action === "previewBackup") {
          // Read-only: the UI opens a dialog listing what the next backup would
          // weigh, so a size problem shows up before an upload — and so "why is
          // my backup 800 KB" has a per-file answer instead of a guess.
          try {
            sendJson(response, 200, {
              ok: true,
              limitBytes: GIST_MAX_BYTES,
              preview: previewProfileBackup(),
            });
          } catch (error) {
            sendJson(response, 200, err("other", (error as Error).message));
          }
        } else if (action === "testConnection") {
          // Test the token that is on screen, not the last saved one: since the
          // save button is shared, someone who just pasted a fresh token and hit
          // "测试连接" would otherwise be told their new token is无效.
          const testConfig = readBackupConfig();
          if (typeof body.token === "string") testConfig.gistToken = body.token;
          sendJson(response, 200, await doTest(testConfig, apiHost));
        } else if (action === "backupNow") {
          // The UI field is the source of truth for a manual backup: pass it
          // through even when empty (empty = create a fresh gist), instead of
          // silently falling back to the last-saved gistId on disk.
          sendJson(
            response,
            200,
            await runBackup(
              typeof body.gist === "string" ? body.gist : undefined,
              "manual",
              body.compat === true,
              typeof body.planId === "string" ? body.planId : undefined,
            ),
          );
        } else if (action === "planBackup") {
          // Read-only advice for the next backup. Nothing is uploaded and the
          // local profile is not modified.
          try {
            sendJson(response, 200, await planBackupNow());
          } catch (error) {
            sendJson(response, 200, err("other", (error as Error).message));
          }
        } else if (action === "planRestore") {
          // Read-only advice for restoring a gist. Same token/parse/validation
          // gates as the real restore; nothing is written. The note policy rides
          // along because it is part of the plan the user will accept.
          const notePolicy = isNotePolicy(body.notePolicy) ? body.notePolicy : DEFAULT_NOTE_POLICY;
          try {
            sendJson(
              response,
              200,
              await planRestoreFromGist(
                readBackupConfig(),
                apiHost,
                typeof body.gist === "string" ? body.gist : "",
                undefined,
                notePolicy,
              ),
            );
          } catch (error) {
            sendJson(response, 200, err("other", (error as Error).message));
          }
        } else if (action === "restore") {
          // Restore is a long operation (pull gist, write files, pnpm install).
          // A second concurrent restore would race the first on the same profile
          // files and pnpm runs — not just garble progress, but cause real data
          // corruption. Reject with 409 instead of queueing: the UI polls
          // restoreProgress and already shows the in-flight state.
          if (restoreProgress.active) {
            sendJson(response, 409, {
              ok: false,
              code: "restore_in_progress",
              error: "已有恢复操作正在进行，请等待其完成后再试",
            });
          } else {
            const gistInput = typeof body.gist === "string" ? body.gist : "";
            const startedAt = Date.now();
            restoreProgress = resetRestoreProgress();
            let result: Record<string, unknown>;
            try {
              result = (await doRestore(
                readBackupConfig(),
                apiHost,
                gistInput,
                applyRestoreProgress,
                body.compat === true,
                undefined,
                typeof body.planId === "string" ? body.planId : undefined,
                isNotePolicy(body.notePolicy) ? body.notePolicy : DEFAULT_NOTE_POLICY,
              )) as Record<string, unknown>;
            } catch (error) {
              // A throw would leave `active` stuck at true, which the client
              // reads as "still restoring" forever and the 409 guard never
              // clears. Seal the state before reporting.
              result = err("other", (error as Error).message);
            }
            finishRestoreProgress(result, startedAt);
            sendJson(response, 200, {
              ...result,
              progress: restoreStateSnapshot(),
              progressLines: restoreProgress.lines,
            });
          }
        } else if (action === "restoreProgress") {
          sendJson(response, 200, { ok: true, ...restoreStateSnapshot() });
        } else if (action === "listUploads") {
          // nextRunAt rides along: the client already polls this endpoint,
          // and the ETA changes on every tick / schedule save.
          sendJson(response, 200, {
            ok: true,
            uploads: await listUploads(),
            nextRunAt,
          });
        } else if (action === "clearUploads") {
          await clearUploads();
          sendJson(response, 200, { ok: true });
        } else if (action === "installMissing") {
          // Retry the missing-plugins list (one-click 装回). Each entry is
          // independent: one failure never blocks the others, and a hard error
          // restores the manifest snapshot — no half-written state.
          try {
            const names = Array.isArray(body.names)
              ? body.names.filter((n): n is string => typeof n === "string")
              : undefined;
            sendJson(response, 200, await doInstallMissing(names));
          } catch (error) {
            sendJson(response, 200, err("other", (error as Error).message));
          }
        } else if (action === "clearMissing") {
          // Manual dismissal of the missing card (the user handled it by hand,
          // or simply does not want the plugin here).
          const names = Array.isArray(body.names)
            ? body.names.filter((n): n is string => typeof n === "string")
            : [];
          sendJson(response, 200, { ok: true, missing: clearMissing(names.length > 0 ? names : readMissing().map((m) => m.name)) });
        } else {
          sendJson(response, 400, {
            ok: false,
            code: "invalid_action",
            error: "invalid action",
          });
        }
      } catch (e) {
        sendJson(response, 400, {
          ok: false,
          code: "other",
          error: e instanceof Error ? e.message : String(e),
        });
      }
    },
  }));
  // Note: no model tool here. Registering a tool requires the @deepseek-ai/dsh-tools
  // defineTool contract (output { schema, render }) which is easy to get wrong and
  // will abort host boot; the core capability is fully covered by the RPC endpoint
  // above plus self-scheduling. A tool can be added later once the host half is stable.
}

export { name, inject, Config, apply };
