import type { NotePolicy } from './plugin-disable.js';
import type { FileEntry } from './backup.js';
export declare const DEFAULT_REGISTRY = "https://registry.npmjs.org";
export type AdviceAction = 'keep' | 'switch' | 'skip' | 'note';
export interface AdviceItem {
    /** npm package name, e.g. @scope/dsh-plugin-x */
    name: string;
    action: AdviceAction;
    /** True when the bundle ships with DSH itself: no version is recorded for it. */
    host?: boolean;
    /** What is shown as the "before" version: installed/resolved version, or a spec. */
    from: string;
    /** Exact version to write for `switch` (and for backup `keep` pins). */
    to?: string;
    /** Short label: 原样恢复 / 换成旧版本 / 先跳过 / 没说明适配范围 … */
    title: string;
    /** One plain sentence explaining the decision. */
    reason: string;
}
export interface AdviceCounts {
    keep: number;
    switch: number;
    skip: number;
    note: number;
}
export type AdviceStatus = 'ok' | 'offline' | 'no_host' | 'no_plugins';
export interface Advice {
    mode: 'backup' | 'restore';
    status: AdviceStatus;
    hostVersion: string | null;
    items: AdviceItem[];
    counts: AdviceCounts;
    /** First sentence shown on the card — the conclusion. */
    headline: string;
    /** Second sentence: what it means / what happens to the local machine. */
    sub: string;
    /** Restore only: the note policy the plan was made with. */
    notePolicy?: NotePolicy;
}
/**
 * Sentinel returned by a fetcher when the registry definitively answered 404
 * for a package. `null` means no usable answer (network error, timeout, 5xx,
 * rate limit) and is treated as offline.
 */
export declare const PACKUMENT_NOT_FOUND: unique symbol;
export type PackumentFetcher = (name: string) => Promise<Record<string, unknown> | null | typeof PACKUMENT_NOT_FOUND>;
export interface AdviceOptions {
    /** Override the detected DSH version (tests). `null` means "could not tell". */
    hostVersion?: string | null;
    registry?: string;
    fetcher?: PackumentFetcher;
    /** Profile directory used to read installed plugin manifests (backup mode). */
    profileDir?: string;
    /**
     * What the restore will do with note rows. Only set on the restore path;
     * backup advice is unaffected and old callers/tests keep their wording.
     */
    notePolicy?: NotePolicy;
}
type Json = Record<string, unknown>;
/** The running DSH version, read from the installed host package. */
export declare function detectHostVersion(): string | null;
export interface ManifestFacts {
    version: string | null;
    /** engines.dsh (top-level wins over dsh.engines.dsh), like dsh-market reads it. */
    enginesDsh: string | null;
    /** @deepseek-ai/* peer dependencies. */
    peerDependencies: Record<string, string>;
    /** @deepseek-ai/* regular dependencies. */
    dependencies: Record<string, string>;
}
/** Pull the compatibility-relevant facts out of a plugin manifest. */
export declare function manifestFacts(value: unknown): ManifestFacts;
export type CompatStatus = 'compatible' | 'incompatible' | 'unknown';
export interface Verdict {
    status: CompatStatus;
    /** The range that decided it (or null when nothing was declared). */
    requirement: string | null;
    /** True when the manifest declared no DSH range at all. */
    undeclared: boolean;
}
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
export declare function hostCompatibility(manifest: unknown, hostVersion: string | null): Verdict;
/** Default fetcher: npm registry over HTTPS, one request per package per run. */
export declare function createNpmFetcher(registry?: string): PackumentFetcher;
interface PublishedVersion {
    version: string;
    manifest: Json;
}
/** Published versions, newest first (prereleases included; only well-formed semver). */
export declare function publishedVersions(packument: unknown): PublishedVersion[];
/**
 * The version a dependency spec resolves to in the published registry, or null
 * when it cannot be resolved (dist-tag missing, unsupported protocol, no match).
 */
export declare function resolveSpec(packument: unknown, spec: string): string | null;
/** The newest published version whose manifest explicitly declares compatibility with hostVersion. */
export declare function newestCompatible(packument: unknown, hostVersion: string): string | null;
interface BackupPluginLike {
    name: string;
    version: string;
}
/**
 * Advise what the backup copy of package.json should record. Pure with respect
 * to the local profile: it reads installed manifests, never writes anything.
 */
export declare function planBackup(files: FileEntry[], plugins: BackupPluginLike[], opts?: AdviceOptions): Promise<Advice>;
/** Parse the backup's package.json and produce a restore recommendation. */
export declare function planRestore(backup: {
    files?: unknown;
}, plugins: BackupPluginLike[], opts?: AdviceOptions): Promise<Advice>;
/** Transform the backup copy's package.json. The input entries are never mutated. */
export declare function applyBackupAdvice(files: FileEntry[], advice: Advice): FileEntry[];
/**
 * Transform the backup being restored: pin switched versions, drop skipped
 * plugins. With notePolicy 'skip' the note rows are dropped the same way a
 * skip row is; the other policies keep them — 'disable' turns them off after
 * install instead of mangling the manifest.
 */
export declare function applyRestoreAdvice(files: FileEntry[], advice: Advice, notePolicy?: NotePolicy): FileEntry[];
export {};
