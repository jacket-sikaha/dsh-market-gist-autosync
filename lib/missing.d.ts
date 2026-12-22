import { type PruneDetail } from './install.js';
import { type AdviceOptions } from './advisor.js';
import type { StrippedDepRecord } from './backup.js';
export interface MissingEntry {
    name: string;
    /** Original spec from the backup (record for the user, not used for install). */
    spec?: string;
    /** Why it is on the list, shown as-is in the card. */
    reason: string;
    /** When the entry first landed on the list. */
    since: string;
    /** Last install attempt, if any. */
    attemptedAt?: string;
}
export declare function missingFilePath(): string;
/** Read the persisted list; a missing or corrupt file reads as empty. */
export declare function readMissing(): MissingEntry[];
export declare function writeMissing(entries: MissingEntry[]): void;
/** Merge new entries into the list (dedupe by name; a repeat refreshes reason). */
export declare function mergeMissing(entries: MissingEntry[]): MissingEntry[];
/** Remove entries by name (installed successfully — they came back). */
export declare function clearMissing(names: string[]): MissingEntry[];
/** Collect missing entries from a restore's inputs, for doRestore to persist. */
export declare function missingFromRestore(stripped: StrippedDepRecord[] | undefined, pruneDetail: PruneDetail[] | undefined): MissingEntry[];
export interface InstallMissingOutcome {
    ok: boolean;
    /** Per-entry result, in input order. */
    results: {
        name: string;
        installed: boolean;
        version?: string;
        reason?: string;
    }[];
    /** Entries still on the list after this run. */
    missing: MissingEntry[];
    summary: string;
}
/**
 * Retry every entry on the missing list (or the given subset). Each entry is
 * independent: one failure never blocks the others, and the manifest is
 * snapshotted before the run and restored on a hard error, so a crash leaves
 * the profile exactly as it was.
 */
export declare function doInstallMissing(names?: string[], adviceOptions?: AdviceOptions): Promise<InstallMissingOutcome>;
