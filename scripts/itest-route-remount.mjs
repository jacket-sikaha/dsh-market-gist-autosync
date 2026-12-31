// itest-route-remount.mjs
//
// Regression: the RPC route must be owned by the plugin fiber.
//
// When another plugin is installed/updated/removed, the host may hot-reload
// modules and re-run apply() on a fresh module instance. webserver.register()
// throws "duplicate exact route" if the previous registration is still in the
// host table. register() returns the disposer; the plugin must run it on
// dispose (ctx.effect). This test mounts, disposes, and mounts a reloaded
// module instance against the real cordis + dsh-host-webserver.

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import webserver from '@deepseek-ai/dsh-host-webserver'

const ROUTE = '/dsh-market-gist-autosync/rpc'

class StorageStub extends Service {
  constructor(c) {
    super(c, 'storageDomain')
  }

  async open() {
    return {
      table() {
        return {
          async put() {},
          get() {},
          keys() {
            return [][Symbol.iterator]()
          },
          entries() {
            return [][Symbol.iterator]()
          },
          async delete() {},
        }
      },
      async close() {},
    }
  }
}

let failures = 0
function check(label, ok, detail = '') {
  if (ok) console.log(`  PASS ${label}`)
  else {
    failures++
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

const root = mkdtempSync(join(tmpdir(), 'dsh-route-remount-'))
mkdirSync(join(root, 'profiles', 'compat'), { recursive: true })
writeFileSync(join(root, 'profiles', 'compat', 'package.json'), JSON.stringify({ name: 'compat-profile', version: '1.0.0', dependencies: {} }, null, 2))
process.env.DSH_HOME = root
process.env.DSH_PROFILE = 'compat'
delete process.env.DSH_GITHUB_TOKEN

let ctx
try {
  ctx = new Context()
  await ctx.plugin(webserver, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(StorageStub)
  ctx.on('webserver/authorize', () => ({ kind: 'allow', peer: { signal: new AbortController().signal } }))
  const port = ctx.get('webServer').port

  const probe = async () => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${ROUTE}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'getConfig' }),
      })
      return res.status
    } catch (e) {
      return `error: ${e?.message ?? e}`
    }
  }

  const pluginUrl = new URL('../lib/index.js', import.meta.url).href
  const plugin1 = await import(pluginUrl)
  const fiber1 = ctx.plugin(plugin1, {})
  await fiber1
  check('first mount serves the RPC route', (await probe()) === 200)

  await fiber1.dispose()
  check('disposing the plugin fiber removes its RPC route', (await probe()) === 404)

  // A fresh module instance mirrors the host's hot reload; mounting the same
  // module object twice is deduplicated by cordis and would hide the bug.
  const plugin2 = await import(`${pluginUrl}?reload=1`)
  let mounted = true
  try {
    const fiber2 = ctx.plugin(plugin2, {})
    await fiber2
  } catch (e) {
    mounted = false
    check('a reloaded module mounts again without duplicate route', false, e?.message ?? String(e))
  }
  if (mounted) check('a reloaded module mounts again without duplicate route', true)
  check('reloaded plugin serves the RPC route', (await probe()) === 200)
} catch (e) {
  failures++
  console.log(`  FAIL the remount sequence completed — ${e?.stack ?? e}`)
} finally {
  try {
    if (ctx) await ctx.fiber.dispose()
  } catch {
    /* already disposed */
  }
  rmSync(root, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nroute-remount: all checks passed' : `\nroute-remount: ${failures} check(s) failed`)
process.exit(failures === 0 ? 0 : 1)
