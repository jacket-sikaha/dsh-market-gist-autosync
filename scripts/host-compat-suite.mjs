// host-compat-suite.mjs
//
// The shared body of the host-compat integration tests. It exercises the
// plugin against a real cordis Context and a real web server service, with
// every host piece supplied by the entry script:
//
//   - Context, Service: the cordis classes of that release line
//   - webserver: the dsh-host-webserver entry module of that line
//   - plugin: the plugin bundle's module object
//   - mountStorage: optional async (ctx) => void; entries use it to install
//     a real storageDomain service (or leave it out to accept the fallback
//     to config.json, which is also a supported mode of the plugin)
//   - authorizeAdmission: boolean; entries on host-webserver 0.3+ pass true
//     to register the authorize fixture the 0.3 carrier requires (named
//     routes are authenticated by default and answer 503 without an
     // admission). Entries on 0.2 pass false: that carrier never asks.
//   - stackLabel: for the console output
//
// What the suite proves on every line (the plugin declares peers
// ">=0.2.1-rc.1 <0.4.0-0"):
//   - the plugin mounts through ctx.plugin() without throwing
//   - webServer.register({ kind: 'exact', path, handler }) is reached through
//     real HTTP on an OS-assigned loopback port
//   - route posture: POST-only (405 + allow), cross-site Origin 403
//   - getConfig / previewBackup / restoreProgress / restore contracts
//   - disposing the context releases the listener

import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { request as httpRequest } from 'node:http'

const here = fileURLToPath(new URL('.', import.meta.url))
const ROUTE = '/dsh-market-gist-autosync/rpc'

export function check(label, ok, detail = '') {
  if (ok) console.log(`  PASS ${label}`)
  else {
    console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

export function makeCall() {
  return function call(port, { method = 'POST', body, origin } = {}) {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method,
          path: ROUTE,
          headers: {
            ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
            ...(origin === undefined ? {} : { origin }),
          },
        },
        (res) => {
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
        },
      )
      const timer = setTimeout(() => req.destroy(new Error('request timed out')), 5000)
      req.on('error', (e) => {
        clearTimeout(timer)
        reject(e)
      })
      req.on('close', () => clearTimeout(timer))
      if (body !== undefined) req.write(body)
      req.end()
    })
  }
}

export async function runHostCompatSuite({ stackLabel, Context, webserver, plugin, mountStorage, authorizeAdmission, afterMount }) {
  let failures = 0
  const wrap = (label, ok, detail) => {
    check(label, ok, detail)
    if (!ok) failures++
  }

  // A throwaway DSH home so the plugin reads and writes its own config file here
  // instead of touching the real profile of whoever runs the test.
  const root = mkdtempSync(join(tmpdir(), `dsh-host-compat-${stackLabel}-`))
  const profile = join(root, 'profiles', 'compat')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'compat-profile', version: '1.0.0', dependencies: {} }, null, 2))
  process.env.DSH_HOME = root
  process.env.DSH_PROFILE = 'compat'
  delete process.env.DSH_GITHUB_TOKEN

  const call = makeCall()
  let ctx
  try {
    ctx = new Context()
    try {
      await ctx.plugin(webserver, { host: '127.0.0.1', port: 0 })
      if (mountStorage) await mountStorage(ctx)
      if (authorizeAdmission) {
        // host-webserver 0.3 default: every named route is authenticated,
        // the carrier makes no credentials itself, and without an admission
        // it answers 503. The fixture plays the connection's authorize
        // listener with a never-aborted signal — the test host's stand-in
        // for the app's login. (0.2 carriers never ask.)
        const peer = { signal: new AbortController().signal }
        ctx.on('webserver/authorize', () => ({ kind: 'allow', peer }))
      }
    } catch (e) {
      wrap('the host web server boots on the pinned contract', false, String(e?.message ?? e))
      throw e
    }
    const server = ctx.get('webServer')
    wrap('the host web server boots on the pinned contract', server !== undefined)
    const port = server?.port
    wrap('the host hands out an OS-assigned loopback port', typeof port === 'number' && port > 0, String(port))

    try {
      await ctx.plugin(plugin, {})
    } catch (e) {
      wrap('the plugin mounts into the real context', false, String(e?.message ?? e))
      throw e
    }
    wrap('the plugin mounts into the real context', true)

    // Entries with a real storage stack hook here: the place to assert the
    // plugin actually opened its domain (and did not silently fall back to
    // config.json while all the RPC checks still passed on the fallback).
    if (afterMount) await afterMount(ctx, wrap)

    // A config.json written by an older version still carries switches that no
    // longer exist (`includePluginLogs` went away when the collector started
    // skipping every hidden directory; `includeLock` when pnpm-lock.yaml joined
    // PROFILE_SKIP). Read must drop them, or the UI would show a switch that does
    // nothing and every save would copy the dead key forward.
    mkdirSync(join(root, 'gist-autosync'), { recursive: true })
    writeFileSync(
      join(root, 'gist-autosync', 'config.json'),
      JSON.stringify({ gistId: 'legacy-abc', scheduleIntervalValue: 6, includePluginLogs: true, includeLock: true }, null, 2),
    )

    const ok = await call(port, { body: JSON.stringify({ action: 'getConfig' }) })
    let payload
    try {
      payload = JSON.parse(ok.text)
    } catch {
      payload = undefined
    }
    wrap('POST getConfig is answered 200', ok.status === 200, `status ${ok.status} body ${ok.text.slice(0, 200)}`)
    wrap('the answer is the plugin JSON envelope', payload?.ok === true, ok.text.slice(0, 200))
    wrap('the answer carries the config the UI reads', payload?.config?.scheduleIntervalUnit === 'hour', JSON.stringify(payload?.config ?? null).slice(0, 200))
    wrap('the answer reports the active profile', payload?.activeProfile === 'compat', String(payload?.activeProfile))
    wrap('no token is reported when none is set', payload?.envTokenSet === false, String(payload?.envTokenSet))
    wrap('a legacy includePluginLogs key is not echoed back', payload?.config !== undefined && !('includePluginLogs' in payload.config), JSON.stringify(Object.keys(payload?.config ?? {})))
    wrap('a legacy includeLock key is not echoed back', payload?.config !== undefined && !('includeLock' in payload.config))
    wrap('the real settings in that file still come back', payload?.config?.scheduleIntervalValue === 6, String(payload?.config?.scheduleIntervalValue))
    wrap('the profile package.json is left alone', JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).name === 'compat-profile')

    // The UI's "查看备份内容" dialog: same route, read-only action. It has to work
    // through the real host too, and its size numbers come from the same collector
    // the upload path uses.
    const preview = await call(port, { body: JSON.stringify({ action: 'previewBackup' }) })
    let previewPayload
    try {
      previewPayload = JSON.parse(preview.text)
    } catch {
      previewPayload = undefined
    }
    wrap('POST previewBackup is answered 200', preview.status === 200, `status ${preview.status} body ${preview.text.slice(0, 200)}`)
    wrap(
      'the preview lists the manifest as a primary entry',
      previewPayload?.preview?.entries?.[0]?.path === 'package.json' && previewPayload?.preview?.entries?.[0]?.tier === 'primary',
      preview.text.slice(0, 200),
    )
    wrap('the preview reports the 1 MB ceiling', previewPayload?.limitBytes === 1048576, String(previewPayload?.limitBytes))
    const previewExtra = await call(port, { body: JSON.stringify({ action: 'previewBackup', includePluginLogs: true }) })
    wrap(
      'a stale log toggle in the body is ignored, not echoed',
      JSON.parse(previewExtra.text)?.preview?.includePluginLogs === undefined,
      previewExtra.text.slice(0, 200),
    )

    // The restore progress the settings card polls while a restore runs. Its shape
    // is a contract with the client: six fixed stages in order, a state machine the
    // card renders as-is, and the outcome on `success` so it never collides with
    // the RPC envelope's own `ok`.
    const idle = await call(port, { body: JSON.stringify({ action: 'restoreProgress' }) })
    const idlePayload = JSON.parse(idle.text)
    wrap('POST restoreProgress is answered 200', idle.status === 200, `status ${idle.status} body ${idle.text.slice(0, 200)}`)
    wrap('an idle progress reports itself as finished', idlePayload?.active === false && idlePayload?.done === true, idle.text.slice(0, 200))
    wrap('the progress keeps the RPC envelope ok', idlePayload?.ok === true)
    wrap('the outcome rides on success, not on the envelope ok', idlePayload?.success === null, String(idlePayload?.success))
    wrap(
      'the progress carries the six ordered stages',
      JSON.stringify((idlePayload?.stages ?? []).map((s) => s.key)) === JSON.stringify(['fetch', 'validate', 'write', 'probe', 'install', 'boot']),
      JSON.stringify((idlePayload?.stages ?? []).map((s) => s.key)),
    )
    wrap(
      'every stage is labelled for the UI',
      (idlePayload?.stages ?? []).every((s) => typeof s.label === 'string' && s.label.length > 0),
      JSON.stringify((idlePayload?.stages ?? []).map((s) => s.label)),
    )

    // A restore that cannot even start has to come back with a finished progress
    // state, otherwise the card would spin forever and the 409 gate would stay shut.
    // This fixture has no token, so the restore dies in resolveToken before anything
    // touches the profile.
    const badRestore = await call(port, { body: JSON.stringify({ action: 'restore', gist: 'not-a-gist' }) })
    const badPayload = JSON.parse(badRestore.text)
    wrap('a restore that cannot start reports a failure', badPayload?.ok === false, badRestore.text.slice(0, 200))
    wrap('the failure still ships a progress the card can draw', badPayload?.progress !== undefined && badPayload?.progress?.active === false, badRestore.text.slice(0, 300))
    wrap('the failed restore is attributed to a stage', badPayload?.progress?.stages?.[0]?.status === 'fail', JSON.stringify(badPayload?.progress?.stages?.[0] ?? null))
    wrap('the failed restore carries its reason', badPayload?.progress?.success === false, String(badPayload?.progress?.success))
    wrap(
      'a failed restore leaves the profile manifest untouched',
      JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8')).name === 'compat-profile',
    )

    const cross = await call(port, { body: JSON.stringify({ action: 'getConfig' }), origin: 'https://evil.example' })
    wrap('a cross-site Origin is refused 403', cross.status === 403, `status ${cross.status}`)
    wrap('the refusal carries no config', !cross.text.includes('scheduleIntervalUnit'), cross.text.slice(0, 120))

    const wrongMethod = await call(port, { method: 'GET' })
    wrap('GET is refused 405', wrongMethod.status === 405, `status ${wrongMethod.status}`)
    wrap('the 405 advertises POST', String(wrongMethod.headers?.allow ?? '').toUpperCase().includes('POST'), String(wrongMethod.headers?.allow))

    await ctx.fiber.dispose()
    let closed = false
    try {
      await call(port, { body: JSON.stringify({ action: 'getConfig' }) })
    } catch {
      closed = true
    }
    wrap('disposing the context releases the listener', closed)
  } catch (e) {
    failures++
    console.log(`  FAIL the boot sequence completed — ${e?.stack ?? e}`)
  } finally {
    try {
      if (ctx) await ctx.fiber.dispose()
    } catch {
      /* already disposed */
    }
    rmSync(root, { recursive: true, force: true })
  }

  console.log(failures === 0 ? `\nhost-compat (${stackLabel}): all checks passed` : `\nhost-compat (${stackLabel}): ${failures} check(s) failed`)
  return failures
}
