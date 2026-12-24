/**
 * Pending advisor plans.
 *
 * A plan is the exact advice the user is looking at when they press the
 * primary button. Accepting a plan must execute that advice, not recompute a
 * new one: the registry, the local profile or the Gist can change between the
 * two clicks, and the user only agreed to what was on screen.
 *
 * Plans live in process memory only, are single-use and expire quickly. A plan
 * is bound to a fingerprint of the inputs it was computed from, so stale
 * consent is refused rather than silently applied to a different profile or
 * backup.
 */
import { createHash, randomUUID } from 'node:crypto'
import type { Advice } from './advisor.js'
import type { FileEntry } from './backup.js'

export type PlanMode = 'backup' | 'restore'

export interface PendingPlan {
  id: string
  mode: PlanMode
  advice: Advice
  fingerprint: string
  gistId?: string
  createdAt: number
  expiresAt: number
}

export interface PlanStoreOptions {
  ttlMs?: number
  maxEntries?: number
  now?: () => number
  newId?: () => string
}

export type PlanTake =
  | { ok: true; plan: PendingPlan }
  | { ok: false; code: 'plan_stale'; error: string }

const STALE_ERROR = '情况有变化，这张建议已经失效。正在按现在的情况重新核对，请再看一眼。'

export class PlanStore {
  private readonly plans = new Map<string, PendingPlan>()
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly now: () => number
  private readonly newId: () => string

  constructor(opts: PlanStoreOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 5 * 60_000
    this.maxEntries = Math.max(1, opts.maxEntries ?? 16)
    this.now = opts.now ?? (() => Date.now())
    this.newId = opts.newId ?? (() => randomUUID())
  }

  private prune(): void {
    const now = this.now()
    for (const [id, plan] of this.plans) {
      if (plan.expiresAt <= now) this.plans.delete(id)
    }
  }

  /** Remember one plan and return its opaque id. */
  put(input: { mode: PlanMode; advice: Advice; fingerprint: string; gistId?: string }): { planId: string; expiresAt: number } {
    this.prune()
    while (this.plans.size >= this.maxEntries) {
      const oldest = this.plans.keys().next().value as string | undefined
      if (oldest === undefined) break
      this.plans.delete(oldest)
    }
    const createdAt = this.now()
    const plan: PendingPlan = {
      id: this.newId(),
      mode: input.mode,
      advice: input.advice,
      fingerprint: input.fingerprint,
      ...(input.gistId !== undefined ? { gistId: input.gistId } : {}),
      createdAt,
      expiresAt: createdAt + this.ttlMs,
    }
    this.plans.set(plan.id, plan)
    return { planId: plan.id, expiresAt: plan.expiresAt }
  }

  /**
   * Consume a plan. It must exist, not be expired, be for the same operation,
   * and match the inputs the operation is about to act on. Any mismatch is a
   * stale plan: nothing may be applied, and the caller re-plans.
   */
  take(planId: string, mode: PlanMode, fingerprint: string): PlanTake {
    this.prune()
    const plan = this.plans.get(planId)
    if (!plan || plan.mode !== mode) return { ok: false, code: 'plan_stale', error: STALE_ERROR }
    if (plan.fingerprint !== fingerprint) {
      this.plans.delete(planId)
      return { ok: false, code: 'plan_stale', error: STALE_ERROR }
    }
    this.plans.delete(planId)
    return { ok: true, plan }
  }

  get size(): number {
    this.prune()
    return this.plans.size
  }
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Fingerprint of everything a backup advice depends on: host version + profile manifest. */
export function backupPlanFingerprint(files: FileEntry[], hostVersion: string | null): string {
  const manifest = files.find((file) => file.path === 'package.json')
  return sha256(JSON.stringify({ mode: 'backup', hostVersion: hostVersion ?? null, manifest: manifest?.json ?? null }))
}

/**
 * Fingerprint of everything a restore advice depends on: host version, the
 * exact Gist content shown, and the note policy the card was displaying —
 * the user consented to that three-way choice, not just the item list.
 */
export function restorePlanFingerprint(
  content: string,
  hostVersion: string | null,
  notePolicy: 'skip' | 'disable' | 'enable' = 'disable',
): string {
  return sha256(JSON.stringify({ mode: 'restore', hostVersion: hostVersion ?? null, notePolicy, content }))
}
