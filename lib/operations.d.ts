/**
 * High-level operations the RPC handler exposes: test connection, backup now,
 * restore from a gist. These compose the config / gist / backup / restore /
 * install modules and own the cross-cutting concerns (token resolution,
 * gistId persistence, upload records, install-failure rollback).
 */
import { type GistBackupConfig, type Result } from './config.js';
import { type InstallProgress } from './install.js';
import { type NotePolicy } from './plugin-disable.js';
import { type AdviceOptions } from './advisor.js';
import { PlanStore } from './plans.js';
/**
 * Progress events a restore reports. The install phases come straight from
 * install.ts; the rest are the boundaries the UI needs to switch stages on.
 * Every event means "the previous stage finished": the UI derives stage
 * transitions from arrival order instead of needing explicit start/stop pairs.
 */
export type RestoreProgressEvent = {
    phase: 'fetch';
} | {
    phase: 'fetched';
    bytes: number;
} | {
    phase: 'validated';
    files: number;
} | {
    phase: 'written';
    restored: number;
    skipped: number;
} | {
    phase: 'planned';
    plugins: RestorePluginItem[];
} | InstallProgress | {
    phase: 'boot';
    errors: number;
};
export type ProgressFn = (p: RestoreProgressEvent) => void;
/** Where a plugin sits in the restore plan; drives the category tabs in the UI. */
export type RestorePluginCategory = 'keep' | 'switch' | 'skip' | 'host' | 'note' | 'unknown';
/** What the restore has done to this plugin so far. */
export type RestorePluginStatus = 'pending' | 'running' | 'ok' | 'failed' | 'skipped' | 'present' | 'unknown' | 'unreached' | 'disabled';
export interface RestorePluginItem {
    name: string;
    category: RestorePluginCategory;
    from?: string;
    to?: string;
    title?: string;
    reason?: string;
    status: RestorePluginStatus;
}
/**
 * Advice the user is currently looking at. Accepting a plan executes exactly
 * this advice; see src/plans.ts. Process-local by design: a restarted host has
 * no card on screen to honour.
 */
export declare const pendingPlans: PlanStore;
/**
 * Read-only backup advice plus a plan id the UI can accept later. Nothing is
 * uploaded or modified here.
 */
export declare function planBackupNow(adviceOptions?: AdviceOptions): Promise<Result>;
export declare function doTest(cfg: GistBackupConfig, host: string): Promise<Result>;
/**
 * gistOverride: when provided (including the empty string), it is the source of
 * truth for which gist to update — the UI field value, so "clear the field and
 * back up" really creates a fresh gist. undefined = use cfg.gistId (scheduled
 * backups, which have no UI context).
 */
export declare function doBackup(cfg: GistBackupConfig, host: string, gistOverride?: string, source?: 'scheduled' | 'manual', 
/**
 * Version advisor. When set, the backup copy of package.json is adjusted
 * (never the local installation): fitting plugins are pinned to the installed
 * version, incompatible ones are recorded at a compatible published version or
 * left out. `adviceOptions` exists for tests (inject host version / fetcher).
 */
compat?: boolean, adviceOptions?: AdviceOptions, 
/**
 * Id of the plan the user accepted (from planBackupNow). When present with
 * compat=true, that exact stored advice is executed — no registry lookup,
 * no recomputation — provided the manifest and host version still match what
 * was shown. Anything else returns plan_stale.
 */
planId?: string): Promise<Result>;
export declare function doRestore(cfg: GistBackupConfig, host: string, gistInput: string, onProgress?: ProgressFn, 
/**
 * Version advisor. When set and the registry answered, the backup is adjusted
 * before writing: incompatible plugins are switched to the newest explicitly
 * compatible published version, or skipped when none exists. Offline / unknown
 * host means no suggestion is applied — the backup is restored as written.
 */
compat?: boolean, adviceOptions?: AdviceOptions, 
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
notePolicy?: NotePolicy): Promise<Result>;
/**
 * Read a Gist backup and work out what restoring it onto this DSH would mean,
 * without writing anything. Same gates as doRestore (token, parse, strict
 * validation, remote .npmrc refusal) so the advice is never given for a backup
 * that could not be restored anyway.
 */
export declare function planRestoreFromGist(cfg: GistBackupConfig, host: string, gistInput: string, adviceOptions?: AdviceOptions, notePolicy?: NotePolicy): Promise<Result>;
