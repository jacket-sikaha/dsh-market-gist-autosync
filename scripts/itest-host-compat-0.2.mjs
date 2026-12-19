// itest-host-compat-0.2.mjs
//
// Entry for the OLDEST supported host line (0.2.x): the peer floor
// ">=0.2.1-rc.1" of package.json is a claim, and this test is the proof. It
// runs the shared suite against the pinned 0.2 fixture stack in
// scripts/host-compat-0.2/:
//
//   cordis 4.1.0 + dsh-host-webserver 0.2.2-rc.1   (the 0.2 host face)
//   dsh-storage 0.2.2-rc.5 + dsh-storage-domain 0.2.2-rc.5 (the storage line
//   a current 0.2.x host installs; rc.1 pulled a zod with a HIGH advisory,
//   GHSA-mrhx-c7xc-m3w5, fixed at rc.5's zod 4.6.6)
//
// Two differences from the 0.3 entry are the point of this test:
//   - the 0.2 carrier never asks for authentication: no authorize fixture
//     is registered, and named routes must still answer 200 directly.
//   - storage is the REAL stack here: the genuine dsh-storage hub, a genuine
//     in-memory kv backend registered under the 'json' name (matching the
//     production dsh-base json backend contract), and the genuine
//     dsh-storage-domain 0.2 layer providing 'storageDomain'. The plugin's
//     domain open, schema validation, and table read/write paths all run
//     against the 0.2 domain package, not a stub.
//
// The plugin bundle is copied into the fixture so its bare imports
// (@deepseek-ai/schemastery, zod, @deepseek-ai/dsh-storage-domain) resolve
// against the 0.2 fixture's node_modules 鈥?the exact resolution a 0.2 host
// performs. Everything runs on the same 0.2 cordis instance, so the plugin
// proves itself against one Context, not two.
//
// The fixture is installed on demand: running this script npm-installs the
// pinned 0.2 packages when the fixture's node_modules is missing.

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const here = fileURLToPath(new URL('.', import.meta.url))
const FIXTURE = join(here, 'host-compat-0.2')
const FIXTURE_NM = join(FIXTURE, 'node_modules')

// On-demand install, straight from the fixture's own package.json. The
// registry is pinned to npmjs.org because the user-level npm config points
// at a mirror whose 0.2-era metadata can be stale. The committed lockfile
// (fixture .gitignore keeps it) pins the transitive tree too, so a fresh
// install resolves the same versions this run was validated against.
// Windows spawn chain: there is no npm.exe (bare 'npm' ENOENTs), and since
// Node's CVE-2024-27980 mitigation execFileSync also refuses .cmd/.bat
// without a shell (EINVAL) — so go through cmd.exe /c, which works on
// every Node line still in use.
if (!existsSync(FIXTURE_NM)) {
  console.log('host-compat (0.2): fixture node_modules missing, installing pinned stack...')
  const lockfile = join(FIXTURE, 'package-lock.json')
  const args = [existsSync(lockfile) ? 'ci' : 'install', '--registry', 'https://registry.npmjs.org/']
  const command = process.platform === 'win32' ? 'cmd.exe' : 'npm'
  const argv = process.platform === 'win32' ? ['/c', 'npm', ...args] : args
  execFileSync(command, argv, { cwd: FIXTURE, stdio: 'inherit' })
}

// The plugin bundle runs from inside the fixture so its bare imports resolve
// against the 0.2 node_modules tree.
const PLUGIN_DIR = join(FIXTURE, 'plugin')
mkdirSync(PLUGIN_DIR, { recursive: true })
cpSync(join(here, '..', 'lib', 'index.js'), join(PLUGIN_DIR, 'index.js'))

const { pathToFileURL } = await import('node:url')
const mod = (p) => import(pathToFileURL(p).href)
const { default: webserver } = await mod(join(FIXTURE_NM, '@deepseek-ai', 'dsh-host-webserver', 'lib', 'index.js'))
const { Context, Service } = await mod(join(FIXTURE_NM, '@deepseek-ai', 'cordis', 'lib', 'index.js'))
const StorageHub = (await mod(join(FIXTURE_NM, '@deepseek-ai', 'dsh-storage', 'lib', 'index.js'))).default
const storageDomainPlugin = await mod(join(FIXTURE_NM, '@deepseek-ai', 'dsh-storage-domain', 'lib', 'index.js'))
const plugin = await mod(join(PLUGIN_DIR, 'index.js'))

// The in-memory kv backend stands where dsh-base's json backend sits in a
// real 0.2 host: one named backend on the storage hub, exposing the kv
// facet. The domain layer opens units on it via backend.kv.open(descriptor).
class MemoryKvUnit {
  constructor() {
    this.tables = new Map()
  }
  async loadAll() {
    const out = {}
    for (const [t, records] of this.tables) out[t] = Object.fromEntries(records)
    return { tables: out, global: null }
  }
  async putRecord(table, key, value) {
    let records = this.tables.get(table)
    if (!records) {
      records = new Map()
      this.tables.set(table, records)
    }
    records.set(key, value)
  }
  async deleteRecord(table, key) {
    this.tables.get(table)?.delete(key)
  }
  async deleteRecords(table, keys) {
    for (const k of keys) this.tables.get(table)?.delete(k)
  }
  async setGlobal() {}
  async close() {}
}

const { runHostCompatSuite } = await import('./host-compat-suite.mjs')

// The 0.2 kv backend records every open the PLUGIN performs, so afterMount
// can assert the plugin drove the REAL storage stack: the storageDomain
// service present, and the gist_autosync unit opened through the domain
// layer's backend.kv.open(descriptorOf(spec)) path. Recording happens IN
// kv.open itself (not in a unit constructor): the pre-seeded loopback unit
// is a plain MemoryKvUnit, so constructing it must NOT count as a
// plugin-driven open — otherwise the poll budget is defeated and the
// domain-open assertion becomes a tautology.
const openedUnits = []
const unitByDomain = new Map()

// A valid record PRE-SEEDED in the backend's persisted state (before loadAll
// snapshots it): the domain layer must read it, pass it through the zod
// schema, serve it to the plugin's store — and the plugin's getConfig must
// return it. This closes the loop the openedUnits check cannot: not merely
// "kv.open was called", but the full open (loadAll + per-record parse)
// succeeded and the store is actually used, not a silent config.json
// fallback. Fields match src/storage.ts uploadRecordSchema exactly.
const LOOPBACK_RECORD = {
  gistId: 'domain-loopback',
  deviceName: 'compat',
  uploadedAt: new Date().toISOString(),
  status: 'update',
  bytes: 123,
}
const seededUnit = new MemoryKvUnit()
await seededUnit.putRecord('uploads', LOOPBACK_RECORD.uploadedAt + '-loopback', LOOPBACK_RECORD)
unitByDomain.set('gist_autosync', seededUnit)

const failures = await runHostCompatSuite({
  stackLabel: '0.2',
  Context,
  webserver,
  plugin,
  authorizeAdmission: false,
  afterMount: async (ctx, wrap) => {
    // Poll up to just past the plugin's own 15s retry deadline (STORAGE_OPEN_
    // TIMEOUT_MS in src/index.ts): a shorter budget would flake on slow
    // machines where the domain service legitimately appears at 11-14s.
    for (let i = 0; i < 80 && openedUnits.length === 0; i++) {
await new Promise((resolve) => setTimeout(resolve, 250))
}
    // Diagnostic split: an empty openedUnits with no storageDomain service
    // means provisioning failed; a service present but no unit means the
    // plugin's open failed after (or before) kv.open — different bugs.
    const servicePresent = ctx.get('storageDomain') !== undefined
    wrap(
      'the 0.2 storageDomain service is provisioned',
      servicePresent,
      servicePresent ? '' : 'no storageDomain service on the context',
    )
    wrap(
      'the plugin opened its domain on the real 0.2 storage stack',
      openedUnits.some((d) => d.name === 'gist_autosync'),
      JSON.stringify(openedUnits.map((d) => ({ name: d.name, version: d.version, tables: d.tables }))),
    )
    // Close the loop the openedUnits check cannot: the PRE-SEEDED record in
    // the backend must come back through the plugin's own RPC — proving
    // loadAll + zod parse + store wiring all succeeded, not just kv.open.
    const port = ctx.get('webServer')?.port
    if (port) {
      const res = await fetch(`http://127.0.0.1:${port}/dsh-market-gist-autosync/rpc`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'getConfig' }),
      })
      const payload = await res.json().catch(() => null)
      wrap(
        'a record in the real domain store is served by the plugin RPC',
        payload?.config?.uploads?.some((u) => u.gistId === 'domain-loopback') === true,
        JSON.stringify(payload?.config?.uploads ?? null),
      )
    }
  },
  mountStorage: async (ctx) => {
    await ctx.plugin(StorageHub)
    ctx.storage.backend.register('json', {
      kv: {
        open: async (descriptor) => {
          openedUnits.push(descriptor)
          return unitByDomain.get(descriptor.name) ?? new MemoryKvUnit()
        },
      },
      async close() {},
    })
    // Backend plugins are lifecycle services named storage.backend.<name>; the
    // domain layer injects these keys so activation cannot race registration.
    // A plain class-based Service satisfies that contract here.
    class JsonBackendService extends Service {
      constructor(c) {
        super(c, 'storage.backend.json')
      }
    }
    await ctx.plugin(JsonBackendService)
    await ctx.plugin(storageDomainPlugin, { backend: 'json' })
  },
})

process.exit(failures === 0 ? 0 : 1)
