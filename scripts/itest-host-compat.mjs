// itest-host-compat.mjs
//
// Entry for the CURRENT dev-dependency host line (see package.json devDeps:
// the release line this repo builds against today). The shared body lives in
// host-compat-suite.mjs; this file pins the pieces and the 0.3-line
// authorize admission.
//
// What it pins down (the parts this plugin depends on):
//   - cordis 4.x plugin shape: an exported { name, inject, apply, Config } module
//     object mounts and applies without throwing.
//   - webServer.register({ kind: 'exact', path, handler }) still exists and the
//     handler is reached through real HTTP on a loopback port.
//   - the route keeps its posture: POST only (405 + allow for anything else),
//     cross-site Origin refused with 403, same-origin config read answered 200.
//   - starting with host-webserver 0.3, every named route is authenticated by
//     default and the carrier makes no credentials itself: without an admission
//     it answers 503. The fixture plays the connection's authorize listener and
//     admits the request as a live Peer; the DSH connection supplies that in
//     the real app. The plugin's own Origin / method checks still run after it.
//
// The storageDomain service is a small in-memory facility here (the 0.2 entry
// runs the real storage stack); see host-compat-suite.mjs.

import { Context, Service } from '@deepseek-ai/cordis'
import webserver from '@deepseek-ai/dsh-host-webserver'
import { runHostCompatSuite } from './host-compat-suite.mjs'

const plugin = await import(new URL('../lib/index.js', import.meta.url).href)

// The plugin opens its upload table through ctx.get('storageDomain') and only
// falls back to config.json after a retry deadline when the service never
// appears — which would make every RPC call here wait out that deadline. The
// service contract is the only thing this test needs from storage, so a small
// in-memory facility stands in for the real domain package.
class StorageStub extends Service {
  constructor(c) {
    super(c, 'storageDomain')
  }

  async open() {
    const tables = new Map()
    return {
      table(name) {
        let map = tables.get(name)
        if (map === undefined) {
          map = new Map()
          tables.set(name, map)
        }
        return {
          async put(key, value) {
            map.set(String(key), value)
          },
          get(key) {
            return map.get(String(key))
          },
          get size() {
            return map.size
          },
          keys() {
            return [...map.keys()][Symbol.iterator]()
          },
          entries() {
            return [...map.entries()][Symbol.iterator]()
          },
          async delete(key) {
            return map.delete(String(key))
          },
        }
      },
      async close() {},
    }
  }
}

const failures = await runHostCompatSuite({
  stackLabel: '0.3',
  Context,
  webserver,
  plugin,
  mountStorage: async (ctx) => {
    await ctx.plugin(StorageStub)
  },
  authorizeAdmission: true,
})

process.exit(failures === 0 ? 0 : 1)
