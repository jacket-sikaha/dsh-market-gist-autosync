// Pending advisor plans: the user accepts the advice they were shown, not a
// fresh recomputation. Pure in-memory assertions against lib/index.js.
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const lib = await import(pathToFileURL(join(here, '..', 'lib', 'index.js')).href)
const { PlanStore, backupPlanFingerprint, restorePlanFingerprint, pendingPlans } = lib

let passed = 0
function ok(cond, label) {
  assert.ok(cond, label)
  passed += 1
}
function eq(actual, expected, label) {
  assert.deepEqual(actual, expected, label)
  passed += 1
}

const advice = {
  mode: 'restore',
  status: 'ok',
  hostVersion: '0.3.0',
  items: [{ name: '@s/old', action: 'switch', from: '2.0.0', to: '1.9.0', title: '换成旧版本', reason: 'test' }],
  counts: { keep: 0, switch: 1, skip: 0, note: 0 },
  headline: '1 个插件能恢复。',
  sub: 'test',
}

// 1) put / take returns exactly the advice that was shown, once
{
  let now = 1_000
  let n = 0
  const store = new PlanStore({ now: () => now, newId: () => `plan-${++n}` })
  const put = store.put({ mode: 'restore', advice, fingerprint: 'fp-a', gistId: 'g1' })
  eq(put.planId, 'plan-1', 'put returns the generated plan id')
  eq(put.expiresAt, 1_000 + 5 * 60_000, 'default ttl is five minutes')
  eq(store.size, 1, 'one pending plan stored')
  const taken = store.take('plan-1', 'restore', 'fp-a')
  ok(taken.ok, 'matching plan is accepted')
  eq(taken.plan.advice, advice, 'the exact stored advice object is returned, not recomputed')
  eq(taken.plan.gistId, 'g1', 'gist id travels with the plan')
  const again = store.take('plan-1', 'restore', 'fp-a')
  ok(!again.ok && again.code === 'plan_stale', 'a plan is single-use')
  ok(!again.error.includes('plan_stale'), 'stale error is plain language, not a code')
  eq(store.size, 0, 'consumed plan is gone')
}

// 2) wrong operation mode is refused and does not consume the right one
{
  const store = new PlanStore({ newId: () => 'p' })
  store.put({ mode: 'backup', advice: { ...advice, mode: 'backup' }, fingerprint: 'fp-b' })
  const wrong = store.take('p', 'restore', 'fp-b')
  ok(!wrong.ok && wrong.code === 'plan_stale', 'backup plan cannot be accepted as restore')
  eq(store.size, 1, 'wrong-mode refusal leaves the plan pending')
  ok(store.take('p', 'backup', 'fp-b').ok, 'correct mode still accepts it')
}

// 3) changed inputs make the plan stale and burn it
{
  const store = new PlanStore({ newId: () => 'p' })
  store.put({ mode: 'restore', advice, fingerprint: 'fp-old' })
  const mismatch = store.take('p', 'restore', 'fp-new')
  ok(!mismatch.ok && mismatch.code === 'plan_stale', 'fingerprint mismatch is stale')
  eq(store.size, 0, 'mismatched plan is discarded')
  ok(!store.take('p', 'restore', 'fp-old').ok, 'a discarded plan cannot be replayed')
  ok(!store.take('unknown', 'restore', 'fp-old').ok, 'unknown id is stale')
}

// 4) expiry
{
  let now = 10_000
  const store = new PlanStore({ now: () => now, ttlMs: 100, newId: () => 'exp' })
  eq(store.put({ mode: 'backup', advice: { ...advice, mode: 'backup' }, fingerprint: 'f' }).expiresAt, 10_100, 'ttl is applied to expiry')
  now = 10_099
  eq(store.size, 1, 'still pending just before expiry')
  now = 10_100
  eq(store.size, 0, 'pruned at expiry')
  ok(!store.take('exp', 'backup', 'f').ok, 'expired plan is refused')
}

// 5) capacity: oldest pending plan is evicted, newest still accepted
{
  let n = 0
  const store = new PlanStore({ maxEntries: 2, newId: () => `k${++n}` })
  for (const fp of ['a', 'b', 'c']) store.put({ mode: 'restore', advice, fingerprint: fp })
  eq(store.size, 2, 'store never exceeds maxEntries')
  ok(!store.take('k1', 'restore', 'a').ok, 'oldest plan evicted')
  ok(store.take('k2', 'restore', 'b').ok, 'second plan kept')
  ok(store.take('k3', 'restore', 'c').ok, 'newest plan kept')
}

// 6) fingerprints cover exactly what advice depends on
{
  const files = (dep, extra) => [
    { path: 'package.json', json: { dependencies: { '@s/p': dep }, dsh: { profile: { bundles: ['@s/p'] } } } },
    ...(extra ? [{ path: 'config.json', json: extra }] : []),
  ]
  const a = backupPlanFingerprint(files('^1.0.0'), '0.3.0')
  eq(a, backupPlanFingerprint(files('^1.0.0'), '0.3.0'), 'backup fingerprint is stable for same manifest + host')
  ok(a !== backupPlanFingerprint(files('^2.0.0'), '0.3.0'), 'dependency change invalidates backup plan')
  ok(a !== backupPlanFingerprint(files('^1.0.0'), '0.3.1'), 'host version change invalidates backup plan')
  eq(a, backupPlanFingerprint(files('^1.0.0', { unrelated: true }), '0.3.0'), 'unrelated config file change does not invalidate plugin advice')
  ok(a !== backupPlanFingerprint([], '0.3.0'), 'missing manifest differs from present manifest')

  const r = restorePlanFingerprint('{"files":[]}', '0.3.0')
  eq(r, restorePlanFingerprint('{"files":[]}', '0.3.0'), 'restore fingerprint is stable for same content + host')
  ok(r !== restorePlanFingerprint('{"files":[{"path":"a"}]}', '0.3.0'), 'backup content change invalidates restore plan')
  ok(r !== restorePlanFingerprint('{"files":[]}', '0.3.1'), 'host version change invalidates restore plan')
  ok(!Object.is(backupPlanFingerprint(files('^1.0.0'), '0.3.0'), restorePlanFingerprint('x', '0.3.0')), 'backup and restore fingerprints are distinct')
}

// 7) the process-wide store exported for RPC and operations is the same class
ok(pendingPlans instanceof PlanStore, 'pendingPlans is a PlanStore')

console.log(`itest-plans: ${passed} assertions passed`)
