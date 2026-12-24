import type { Advice } from './advisor.js';
import type { FileEntry } from './backup.js';
export type PlanMode = 'backup' | 'restore';
export interface PendingPlan {
    id: string;
    mode: PlanMode;
    advice: Advice;
    fingerprint: string;
    gistId?: string;
    createdAt: number;
    expiresAt: number;
}
export interface PlanStoreOptions {
    ttlMs?: number;
    maxEntries?: number;
    now?: () => number;
    newId?: () => string;
}
export type PlanTake = {
    ok: true;
    plan: PendingPlan;
} | {
    ok: false;
    code: 'plan_stale';
    error: string;
};
export declare class PlanStore {
    private readonly plans;
    private readonly ttlMs;
    private readonly maxEntries;
    private readonly now;
    private readonly newId;
    constructor(opts?: PlanStoreOptions);
    private prune;
    /** Remember one plan and return its opaque id. */
    put(input: {
        mode: PlanMode;
        advice: Advice;
        fingerprint: string;
        gistId?: string;
    }): {
        planId: string;
        expiresAt: number;
    };
    /**
     * Consume a plan. It must exist, not be expired, be for the same operation,
     * and match the inputs the operation is about to act on. Any mismatch is a
     * stale plan: nothing may be applied, and the caller re-plans.
     */
    take(planId: string, mode: PlanMode, fingerprint: string): PlanTake;
    get size(): number;
}
/** Fingerprint of everything a backup advice depends on: host version + profile manifest. */
export declare function backupPlanFingerprint(files: FileEntry[], hostVersion: string | null): string;
/**
 * Fingerprint of everything a restore advice depends on: host version, the
 * exact Gist content shown, and the note policy the card was displaying —
 * the user consented to that three-way choice, not just the item list.
 */
export declare function restorePlanFingerprint(content: string, hostVersion: string | null, notePolicy?: 'skip' | 'disable' | 'enable'): string;
