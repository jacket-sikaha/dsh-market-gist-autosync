import { createRequire } from "node:module";
import z from "@deepseek-ai/schemastery";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z as z$1 } from "zod";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
//#region src/config.ts
/**
* Config, paths, and shared constants for the gist-autosync host plugin.
*/
/**
* Write a file atomically: stage a sibling temp file, then rename it over the
* target.
*
* The rename is the only step that touches the real path, so a crash, a kill,
* or a full disk mid-write leaves the ORIGINAL file intact rather than a
* truncated one. That matters most for `package.json`: it is the file the boot
* loader parses, and a half-written manifest is not a smaller profile — it is a
* profile that cannot boot at all, with the user's plugin list lost.
*
* The temp name carries pid + a counter so concurrent writers (a scheduled
* backup, a restore, an install) cannot stage over each other. It is removed on
* failure so a rejected write leaves no debris behind.
*/
var atomicCounter = 0;
function writeFileAtomic(file, content) {
	const temp = `${file}.gist-tmp-${process.pid}-${atomicCounter += 1}`;
	try {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(temp, content);
		renameSync(temp, file);
	} catch (e) {
		try {
			rmSync(temp, { force: true });
		} catch {}
		throw e;
	}
}
var CONFIG_DIR = "gist-autosync";
var CONFIG_FILE = "config.json";
var GIST_FILENAME = "dsh-profile-backup.json";
var GIST_MAX_BYTES = 1048576;
var REQUEST_TIMEOUT_MS = 3e4;
var GIST_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
var GIST_TOKEN_ENV = "DSH_GITHUB_TOKEN";
/** dshmarket backup format constants — kept identical so backups interoperate. */
var BACKUP_FORMAT = "dsh-profile-backup";
var BACKUP_VERSION = .2;
/**
* Whole-backup ceiling, enforced on restore. Deliberately looser than
* GIST_MAX_BYTES (1MB) — that one is GitHub's upload limit, while this one only
* exists so a corrupt or hostile backup cannot make restore buffer something
* absurd before it is rejected.
*/
var MAX_BACKUP_BYTES = 2097152;
/**
* Names that never appear in a profile backup. Kept identical to dshmarket's
* SKIP_NAMES so the two tools accept each other's backups: upstream rejects any
* path touching these names as an "excluded backup path", so a backup that
* carried one could be written here but never restored there.
*
* pnpm-lock.yaml is on the list because a lockfile pins one machine's resolved
* tree and registry; `pnpm install` rebuilds it correctly on the restoring
* machine, so shipping it only fights the install instead of helping it.
*/
var PROFILE_SKIP = /* @__PURE__ */ new Set([
	"node_modules",
	".dsh-market",
	".git",
	"pnpm-lock.yaml"
]);
/**
* The host plugin-manager's run record inside a profile: `run.json` names the pid
* of a running pnpm install, so a successor can detect an orphan.
*
* The collector never meets it — every hidden directory is skipped, and
* `.plugin-manager` is one. This constant exists for the RESTORE side: backups
* written by older versions of this plugin, or by dshmarket, can still carry the
* record, and writing it back would tell the host that a pid from ANOTHER machine
* owns this profile (the host then refuses every package operation here).
*
* Deliberately NOT part of PROFILE_SKIP: that set also decides what a restore
* REJECTS, and dshmarket's older backups do carry these files. Putting them there
* would make us refuse backups we can restore perfectly well.
*/
var SESSION_LOCAL_RECORD = ".plugin-manager/run.json";
/**
* The profile this host process actually booted, resolved once in apply() via
* initProfileContext() and consumed by the pure functions below.
*
* Detection order (mirrors dshmarket's src/index.ts):
*   1. DSH Desktop's `desktopProfiles` service (`current.name`/`current.dir`) —
*      authoritative on Desktop, present before Loader entries mount.
*   2. `--profile <name>` in process.argv — how plain `dsh web` is launched.
*   3. DSH_PROFILE env — test/escape hatch (the runtime itself never sets it).
*   4. 'desktop' — historical default.
*/
var detectedProfile;
function initProfileContext(ctx) {
	detectedProfile = void 0;
	const current = (ctx?.get?.("desktopProfiles"))?.current;
	if (current && typeof current.name === "string" && current.name !== "") {
		detectedProfile = {
			name: current.name,
			dir: typeof current.dir === "string" && current.dir !== "" ? current.dir : void 0
		};
		return;
	}
	const argv = process.argv;
	const flag = argv.indexOf("--profile");
	if (flag !== -1 && flag + 1 < argv.length) {
		const value = argv[flag + 1];
		if (!value.startsWith("-")) {
			detectedProfile = { name: value };
			return;
		}
	}
	const env = process.env.DSH_PROFILE;
	if (typeof env === "string" && env.trim() !== "") detectedProfile = { name: env.trim() };
}
/** The active profile this backup covers (the profile this host booted). */
function activeProfile() {
	return detectedProfile?.name ?? process.env.DSH_PROFILE ?? "desktop";
}
var DEFAULTS = {
	gistToken: "",
	gistId: "",
	deviceName: "",
	scheduleEnabled: false,
	scheduleIntervalValue: 24,
	scheduleIntervalUnit: "hour",
	uploads: []
};
function err(code, error) {
	return {
		ok: false,
		code,
		error
	};
}
function dshHome() {
	return process.env.DSH_HOME || homedir();
}
function profileRoot() {
	return detectedProfile?.dir ?? join(dshHome(), "profiles", activeProfile());
}
function configDirPath() {
	return join(dshHome(), CONFIG_DIR);
}
function configFilePath() {
	return join(configDirPath(), CONFIG_FILE);
}
function readBackupConfig() {
	try {
		const text = readFileSync(configFilePath(), "utf8");
		const parsed = JSON.parse(text);
		if (parsed && typeof parsed === "object") {
			const cfg = {
				...DEFAULTS,
				...parsed
			};
			if (!Array.isArray(cfg.uploads)) cfg.uploads = [];
			const legacy = cfg;
			delete legacy.includeLock;
			delete legacy.includePluginLogs;
			return cfg;
		}
	} catch {}
	return { ...DEFAULTS };
}
function writeBackupConfig(cfg) {
	writeFileAtomic(configFilePath(), JSON.stringify(cfg, null, 2));
}
function deviceName() {
	return process.env.COMPUTERNAME || process.env.HOSTNAME || hostname();
}
function parseGistId(input) {
	const trimmed = String(input || "").trim();
	if (trimmed === "") return "";
	let candidate = trimmed;
	try {
		const u = new URL(trimmed);
		if (u.protocol === "https:" && (u.hostname === "gist.github.com" || u.hostname.endsWith(".gist.github.com"))) {
			const parts = u.pathname.split("/").filter(Boolean);
			if (parts.length < 2) throw new Error("gist url 缺少 gist id（这是 gist 主页，不是某个具体 gist；留空则每次自动新建）");
			candidate = parts[parts.length - 1] || "";
		}
	} catch (e) {
		if (e instanceof Error && e.message.startsWith("gist url")) throw e;
	}
	if (!GIST_ID_RE.test(candidate)) throw new Error("invalid gist id/url");
	return candidate;
}
/** Resolve the Gist token, env first (DSH_GITHUB_TOKEN), config value as fallback. */
function resolveToken(cfg) {
	const env = process.env[GIST_TOKEN_ENV];
	if (typeof env === "string" && env.trim() !== "") return {
		token: env.trim(),
		source: "env"
	};
	const saved = cfg.gistToken.trim();
	if (saved !== "") return {
		token: saved,
		source: "config"
	};
	return null;
}
/** Schedule interval in ms (minute-granularity). */
function scheduleIntervalMs(cfg) {
	const v = Math.max(1, Number(cfg.scheduleIntervalValue) || 24);
	return cfg.scheduleIntervalUnit === "minute" ? v * 60 * 1e3 : v * 60 * 60 * 1e3;
}
//#endregion
//#region src/gist.ts
/**
* GitHub Gist HTTP layer + create/update/read operations.
* Pure network + response shaping; no config or restore logic here.
*
* Error model (aligned with dsh-market's GistError/GistErrorCode):
* - classify() maps HTTP status → {auth, rate_limit, not_found, invalid, other}
* - classifyNetError() maps a thrown request error → {timeout, network, other}
*   so the UI can distinguish "GitHub is unreachable" from "the request timed
*   out" instead of collapsing both into a generic 'network' code.
*
* Request hardening (aligned with dsh-market's gistRequest):
* - AbortSignal.any([caller signal, 30s hard ceiling]) so a wedged connection
*   or a forgotten caller signal can never leave a request running forever.
* - Response body capped by content-length pre-check + streaming byte count, so
*   a hostile or malformed Gist cannot OOM the process while it is being read.
*/
/** Node network error codes that mean "GitHub is unreachable". */
var NETWORK_ERROR_CODES = /* @__PURE__ */ new Set([
	"ENOTFOUND",
	"EAI_AGAIN",
	"ECONNRESET",
	"ECONNREFUSED",
	"ETIMEDOUT",
	"EPIPE",
	"EHOSTUNREACH",
	"ENETUNREACH",
	"ECONNABORTED"
]);
/** Reason attached when a response body exceeds the cap; it reaches the UI. */
var RESPONSE_TOO_LARGE = "GitHub 返回的内容超过备份大小上限，已中止读取";
/** Map a thrown request-level error to a stable code (timeout / network / other). */
function classifyNetError(error) {
	if (error instanceof Error) {
		if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout";
		const raw = error.code ?? error.cause?.code;
		if (typeof raw === "string" && NETWORK_ERROR_CODES.has(raw)) return "network";
	}
	return "other";
}
/**
* One HTTP round-trip to api.github.com. The 30s hard ceiling always applies
* (AbortSignal.timeout); when a caller signal is given it is merged with
* AbortSignal.any so the route-level ceiling wins first and the 30s is the
* fallback that guarantees termination.
*/
function gistHttp(token, method, path, body, host = "api.github.com", signal) {
	return new Promise((resolve) => {
		const headers = {
			authorization: `Bearer ${token}`,
			"user-agent": "dsh-market-gist-autosync",
			accept: "application/vnd.github+json"
		};
		if (body !== void 0) {
			headers["content-type"] = "application/json";
			headers["content-length"] = String(Buffer.byteLength(body));
		}
		const hardCeiling = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
		const effectiveSignal = signal !== void 0 ? AbortSignal.any([signal, hardCeiling]) : hardCeiling;
		const req = request({
			hostname: host,
			path,
			method,
			headers,
			signal: effectiveSignal
		}, (res) => {
			const chunks = [];
			let size = 0;
			res.once("error", (e) => resolve({
				status: 0,
				body: "",
				netError: e.message,
				netErrorCode: classifyNetError(e)
			}));
			const maxBytes = GIST_MAX_BYTES + 16384;
			const declared = Number(res.headers["content-length"]);
			if (Number.isFinite(declared) && declared > maxBytes) {
				res.destroy(/* @__PURE__ */ new Error(RESPONSE_TOO_LARGE));
				return;
			}
			res.on("data", (chunk) => {
				size += chunk.length;
				chunks.push(chunk);
				if (size > maxBytes) res.destroy(/* @__PURE__ */ new Error(RESPONSE_TOO_LARGE));
			});
			res.on("end", () => resolve({
				status: res.statusCode || 0,
				body: Buffer.concat(chunks).toString("utf8")
			}));
		});
		req.on("error", (e) => resolve({
			status: 0,
			body: "",
			netError: e.message,
			netErrorCode: classifyNetError(e)
		}));
		if (body !== void 0) req.end(body);
		else req.end();
	});
}
/** Map a GitHub HTTP failure to a typed Result. */
function classify(status, body) {
	let msg = body;
	try {
		const p = JSON.parse(body);
		if (typeof p.message === "string" && p.message) msg = p.message;
	} catch {}
	if (status === 401) return err("invalid_token", "GitHub token 无效或已撤销");
	if (status === 403) return err("rate_limit", `GitHub 拒绝（限流或 Token 权限不足）：${msg}`);
	if (status === 404) return err("not_found", "Gist 不存在（请检查 id/URL）");
	if (status === 422) return err("invalid", `GitHub 拒绝：${msg}`);
	return err("other", `HTTP ${status} ${msg}`);
}
/** Turn a netError-bearing GistHttpResult into a typed Result. */
function failNet(r) {
	const code = r.netErrorCode ?? "other";
	return err(code, {
		timeout: "GitHub 请求超时，请检查网络后重试",
		network: `无法连接 GitHub：${r.netError ?? ""}`,
		auth: "GitHub token 无效或已撤销",
		not_found: "Gist 不存在（请检查 id/URL）",
		rate_limit: "GitHub 限流或 Token 权限不足",
		invalid: "Gist 内容无效或备份格式不受支持",
		other: r.netError ?? "请求失败"
	}[code]);
}
async function createGist(token, content, host, signal) {
	const r = await gistHttp(token, "POST", "/gists", JSON.stringify({
		description: "dsh profile backup (dsh-market-gist-autosync)",
		public: false,
		files: { [GIST_FILENAME]: { content } }
	}), host, signal);
	if (r.netError) return failNet(r);
	if (r.status !== 201) return classify(r.status, r.body);
	const data = JSON.parse(r.body);
	return {
		ok: true,
		gistId: data.id,
		gistUrl: data.html_url || `https://gist.github.com/${data.id}`,
		createdAt: data.created_at,
		updatedAt: data.updated_at
	};
}
async function updateGist(token, gistId, content, host, signal) {
	const body = JSON.stringify({ files: { [GIST_FILENAME]: { content } } });
	const r = await gistHttp(token, "PATCH", `/gists/${gistId}`, body, host, signal);
	if (r.netError) return failNet(r);
	if (r.status !== 200) return classify(r.status, r.body);
	const data = JSON.parse(r.body);
	return {
		ok: true,
		gistId: data.id || gistId,
		gistUrl: data.html_url || `https://gist.github.com/${gistId}`,
		createdAt: data.created_at,
		updatedAt: data.updated_at
	};
}
async function verifyToken(token, host, signal) {
	const r = await gistHttp(token, "GET", "/user", void 0, host, signal);
	if (r.netError) return failNet(r);
	if (r.status !== 200) return classify(r.status, r.body);
	return {
		ok: true,
		message: "连接正常"
	};
}
/** Fetch the raw text of the backup file inside a gist. Accepts our own
* filename, or any single file whose content identifies itself as a dsh profile
* backup (so a gist put together by hand still works). No other file-name
* guesses: a name we never write only widens the surface for misreading the
* wrong file.
*
* A file GitHub truncated is reported as too large rather than left to fail
* JSON.parse downstream: the API hands back at most 1 MB per file and flags the
* rest with `truncated`, so the honest diagnosis is "too big", not "corrupt". */
async function readGistBackupContent(token, gistId, host, signal) {
	const r = await gistHttp(token, "GET", `/gists/${gistId}`, void 0, host, signal);
	if (r.netError) return failNet(r);
	if (r.status !== 200) return classify(r.status, r.body);
	let data;
	try {
		data = JSON.parse(r.body);
	} catch {
		return err("invalid", "Gist 响应不是有效 JSON");
	}
	const filesObj = data.files ?? {};
	const named = filesObj[GIST_FILENAME];
	const chosen = typeof named?.content === "string" ? named : Object.values(filesObj).find((f) => typeof f?.content === "string" && f.content.includes("\"dsh-profile-backup\""));
	if (typeof chosen?.content !== "string") return err("invalid", "Gist 中找不到 dsh 备份文件");
	if (chosen.truncated === true) return err("too_large", "Gist 里的备份文件超过 1MB，GitHub 只返回了前一部分（truncated: true），这份内容一定不是完整的 JSON。请用小于 1MB 的备份重新上传后再恢复。");
	return {
		ok: true,
		content: chosen.content
	};
}
//#endregion
//#region src/backup.ts
/**
* Backup collection: gather the active profile's config files exactly like
* dshmarket (single profile, paths relative to the profile root), build the
* backup envelope, and validate it strictly (aligned with dshmarket's
* validatedBackup).
*/
/**
* Dependencies whose spec points at an absolute local path — `link:/Users/…`
* or `file:C:\…` (aligned with dshmarket's unportableDeps, #205).
*
* These are perfectly valid on the machine that wrote them and meaningless
* anywhere else, so a backup carrying one restores a manifest that `pnpm
* install` cannot satisfy: the path does not exist on the new machine.
*
* Only POSIX-absolute, Windows drive-letter and UNC shapes count. Relative
* `file:./vendor/x` specs are deliberately excluded: they resolve against the
* profile directory, which the backup recreates, so they travel fine.
*/
function unportableDeps(dependencies) {
	if (dependencies === null || typeof dependencies !== "object" || Array.isArray(dependencies)) return [];
	const found = [];
	for (const [name, raw] of Object.entries(dependencies)) {
		if (typeof raw !== "string") continue;
		const match = /^(?:link|file):(.+)$/i.exec(raw);
		if (match === null) continue;
		let p = match[1];
		try {
			p = decodeURIComponent(p);
		} catch {}
		if (/^\//.test(p) || /^[A-Za-z]:[\\/]/.test(p) || /^\\\\/.test(p)) found.push({
			name,
			spec: raw
		});
	}
	return found;
}
/**
* Strip machine-local dependencies out of a manifest before it is backed up.
*
* This is the root-cause fix for cross-machine sync. `link:C:/Users/me/dev/x`
* is a statement about ONE machine's disk layout, and a shared Gist is read by
* every machine: leaving it in the backup makes the peer's restore inherit a
* dependency nothing there can satisfy. The peer's only options are then to
* fail the install or to prune the dep and drop the bundle row — a local
* limitation rewritten into shared state, which the next backup carries back.
*
* Removing it HERE keeps the Gist a description of the portable composition.
* The machine that owns the path is not harmed: restore merges manifests as a
* union (deps overlay, bundles union), so a peer's backup can never take away
* a dependency the local profile still declares.
*
* The bundle rows naming a stripped dep go with it — a row whose package can
* never be installed fails the boot, which is the failure the pre-check exists
* to prevent. Stripping both here means the peer never has to clean up after us.
*
* @returns the sanitized manifest plus what was removed, for reporting.
*/
function stripMachineLocalDeps(manifest) {
	const json = manifest !== null && typeof manifest === "object" && !Array.isArray(manifest) ? manifest : {};
	const strippedDeps = unportableDeps(json.dependencies);
	if (strippedDeps.length === 0) return {
		json,
		strippedDeps,
		strippedBundles: []
	};
	const drop = new Set(strippedDeps.map((d) => d.name));
	const dependencies = {};
	for (const [name, spec] of Object.entries(json.dependencies)) if (!drop.has(name)) dependencies[name] = spec;
	const dsh = json.dsh !== null && typeof json.dsh === "object" && !Array.isArray(json.dsh) ? json.dsh : {};
	const profile = dsh.profile !== null && typeof dsh.profile === "object" && !Array.isArray(dsh.profile) ? dsh.profile : {};
	const declared = Array.isArray(profile.bundles) ? profile.bundles : [];
	const strippedBundles = declared.filter((n) => typeof n === "string" && drop.has(n));
	return {
		json: {
			...json,
			dependencies,
			dsh: {
				...dsh,
				profile: {
					...profile,
					bundles: declared.filter((n) => typeof n !== "string" || !drop.has(n))
				}
			}
		},
		strippedDeps,
		strippedBundles
	};
}
/**
* Collect the profile's files, relative and '/'-separated.
*
* Hidden directories are skipped wholesale: `.plugin-manager` (the host's pnpm
* install logs — one real profile carried 141 of them, 790 KB of an 887 KB
* backup), `.dsh-market`, `.git`. None of it is configuration, and dshmarket
* 1.70.1+ walks a profile exactly this way (#972). Hidden FILES still travel,
* because `.env` and `.npmrc` are real config.
*
* `.bak` / `.tmp` leftovers and symlinks are skipped too: atomic writes and
* crashed installs leave `package.json.bak-asm`, `*.yml.rp-merged.bak`,
* `*.json.tmp-30356`, `pnpm-lock.yaml.<hash>.tmp` behind, and a backup that
* carried them would restore the wreckage onto every other machine (#205,
* #1393). The shape test is dshmarket's walker regex `/\.(?:bak|tmp)\b/i`.
* A backup is a snapshot of this profile's own files, not of whatever a link
* happens to point at.
*/
/**
* The single skip rule for the walk below. Keeping it in one place means the
* rules documented in the README and the ones the code applies cannot drift.
*/
function skipEntry(entry) {
	if (PROFILE_SKIP.has(entry.name)) return true;
	if (/\.(?:bak|tmp)\b/i.test(entry.name)) return true;
	if (entry.isDirectory() && entry.name.startsWith(".")) return true;
	return entry.isSymbolicLink();
}
/**
* A pnpmfile is executable configuration: pnpm loads and runs it on every
* install. Aligned with dshmarket's validatedBackup (21259c1): a backup must
* not carry one in any of the shapes pnpm accepts (`.pnpmfile.cjs`,
* `pnpmfile.mjs`, `.pnpmfile.ts`, …), because restoring it would let the
* backup author run code on the target machine at the next install.
*/
var PNPMFILE_RE = /(?:^|\/)\.?pnpmfile\.(?:[cm]?js|ts)$/iu;
/** Whether a normalized backup path names `.npmrc` (at the root or any subdirectory). */
function isNpmrcPath(path) {
	return /(?:^|\/)\.npmrc$/iu.test(path.replaceAll("\\", "/"));
}
/**
* Gate for restores from a remote channel (Gist): returns the refusal message
* when the backup would write `.npmrc` into the profile, or null when it may
* proceed. Aligned with dshmarket's remote restore gate (21259c1): `.npmrc`
* decides which registry pnpm downloads from and which credentials it sends,
* so a tampered Gist (or a leaked token) must not be able to plant one. Only
* a local-folder restore is trusted with it upstream; Gist is always remote.
*/
function remoteRestoreRefusal(backup) {
	const npmrc = backup.files.filter((file) => isNpmrcPath(file.path)).map((file) => file.path);
	if (npmrc.length === 0) return null;
	return `备份里含有 ${npmrc.join("、")}，已拒绝从 Gist 恢复：.npmrc 决定 pnpm 从哪个源下载、用哪份凭据，远程备份可能被篡改或泄露，不允许把它写进本机 profile。请从 profile 移除 .npmrc 后重新备份；本机需要的下载源或凭据请手动配置。`;
}
function profileFiles(root, dir, out) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (skipEntry(entry)) continue;
		const abs = resolve(dir, entry.name);
		if (entry.isDirectory()) profileFiles(root, abs, out);
		else if (entry.isFile()) out.push(abs.slice(root.length + 1).split(sep).join("/"));
		if (out.length > 256) throw new Error(`profile has more than 256 configuration files`);
	}
}
/** Collect this profile's configuration. Nothing about it is configurable: the
* exclusion list matches dshmarket's, so both tools back up the same files. */
function collectProfileBackup() {
	const root = resolve(profileRoot());
	const manifestFile = resolve(root, "package.json");
	if (!existsSync(manifestFile)) throw new Error("profile package.json is missing");
	const relPaths = [];
	profileFiles(root, root, relPaths);
	let strippedDeps = [];
	let strippedBundles = [];
	const files = relPaths.sort().map((path) => {
		const content = readFileSync(resolve(root, path), "utf8");
		if (path !== "package.json") return {
			path,
			lines: content.split(/\r?\n/)
		};
		const stripped = stripMachineLocalDeps(JSON.parse(content));
		strippedDeps = stripped.strippedDeps;
		strippedBundles = stripped.strippedBundles;
		return {
			path,
			json: stripped.json
		};
	});
	if (!files.some((f) => f.path === "package.json")) throw new Error("profile package.json is missing");
	return {
		files,
		containsSecrets: files.some((f) => /\.credentials|\.env|secrets?/i.test(f.path)),
		strippedDeps,
		strippedBundles
	};
}
/** The exact text a file entry becomes in the serialized backup (and on disk). */
function entryText(file) {
	if (file.json !== void 0) return JSON.stringify(file.json, null, 2) + "\n";
	return (file.lines ?? []).join("\n");
}
/**
* The largest entries in a serialized backup, so a size error can name what to
* drop instead of only stating the total.
*/
function largestBackupEntries(files, limit = 3) {
	return files.map((file) => ({
		path: file.path,
		bytes: Buffer.byteLength(entryText(file))
	})).sort((a, b) => b.bytes - a.bytes).slice(0, limit);
}
/** Serialize the backup with 2-space indent so it reads well on the Gist web UI. */
function serializeBackup(backup) {
	return JSON.stringify(backup, null, 2);
}
function buildBackupEnvelope(files, stripped) {
	return {
		format: BACKUP_FORMAT,
		version: BACKUP_VERSION,
		createdAt: (/* @__PURE__ */ new Date()).toISOString(),
		profile: activeProfile(),
		files,
		...stripped && stripped.length > 0 ? { stripped } : {}
	};
}
/**
* Files that decide what a restore actually installs and how the profile boots.
* Everything else is optional config: restoring it changes no behaviour, which is
* why the UI can list it separately instead of pushing one flat 100-line list.
*/
var PRIMARY_BACKUP_PATHS = /* @__PURE__ */ new Set([
	"package.json",
	"cordis.patch.yml",
	"cordis.yml",
	"pnpm-workspace.yaml"
]);
function backupFileTier(path) {
	return PRIMARY_BACKUP_PATHS.has(path) ? "primary" : "secondary";
}
/**
* The plugins this backup actually carries: the declared bundles (what the
* profile boots) joined with their dependency specs. Dependencies that are not
* bundles are left out on purpose — those are the plugins' own dependencies,
* not plugins, and listing them would turn a 30-line answer into a 200-line one.
*/
function backupPlugins(files) {
	const manifest = files.find((file) => file.path === "package.json")?.json;
	if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) return [];
	const record = manifest;
	const dsh = record.dsh !== null && typeof record.dsh === "object" && !Array.isArray(record.dsh) ? record.dsh : {};
	const profile = dsh.profile !== null && typeof dsh.profile === "object" && !Array.isArray(dsh.profile) ? dsh.profile : {};
	const bundles = Array.isArray(profile.bundles) ? profile.bundles.filter((name) => typeof name === "string") : [];
	const dependencies = record.dependencies !== null && typeof record.dependencies === "object" && !Array.isArray(record.dependencies) ? record.dependencies : {};
	return bundles.map((name) => ({
		name,
		version: typeof dependencies[name] === "string" ? dependencies[name] : ""
	})).sort((a, b) => a.name.localeCompare(b.name));
}
/**
* What the next backup would contain, without uploading anything. Same collection
* path as doBackup, so the sizes shown are the sizes that would be sent.
*/
function previewProfileBackup() {
	const collected = collectProfileBackup();
	const entries = collected.files.map((file) => ({
		path: file.path,
		bytes: Buffer.byteLength(entryText(file)),
		tier: backupFileTier(file.path)
	}));
	return {
		profileName: activeProfile(),
		fileCount: entries.length,
		totalBytes: Buffer.byteLength(serializeBackup(buildBackupEnvelope(collected.files)), "utf8"),
		entries,
		plugins: backupPlugins(collected.files)
	};
}
/**
* Strict structural validation aligned with dshmarket's validatedBackup:
* - format is exactly BACKUP_FORMAT and version exactly BACKUP_VERSION
* - files is an array of at most MAX_BACKUP_FILES entries
* - path is non-empty, not absolute, no `..` segments, no PROFILE_SKIP segments,
*   no duplicates
* - package.json is REQUIRED and must be a json object; every other entry must
*   be `lines` of strings
* - the whole backup stays under MAX_BACKUP_BYTES
* Returns an error message phrased as what happened / why / what to do next, or
* null when valid.
*/
function validateBackupStrict(value) {
	if (value === null || typeof value !== "object") return "备份不是对象";
	const b = value;
	if (b.format !== "dsh-profile-backup") return `这不是本插件的备份：format 是 ${JSON.stringify(b.format) ?? "缺失"}，应为 "${BACKUP_FORMAT}"。请确认这个 Gist 里存的是 profile 备份。`;
	if (b.version !== .2) return `备份版本不受支持：version 是 ${JSON.stringify(b.version) ?? "缺失"}，本版只认 ${BACKUP_VERSION}。请把插件升级到写下这份备份的版本再恢复。`;
	if (!Array.isArray(b.files)) return "缺少 files 数组";
	if (b.files.length > 256) return `备份文件过多（>256）`;
	const paths = /* @__PURE__ */ new Set();
	let hasManifest = false;
	for (const f of b.files) {
		if (f === null || typeof f !== "object") return "files 含非对象项";
		const file = f;
		if (typeof file.path !== "string" || file.path === "") return "files 含无 path 项";
		if (isAbsolute(file.path) || file.path.split(/[\\/]/).includes("..")) return `不安全的备份路径: ${file.path}`;
		const normalized = file.path.replaceAll("\\", "/");
		if (normalized.split("/").some((part) => PROFILE_SKIP.has(part))) return `备份里含不该出现的路径 ${file.path}（node_modules、.dsh-market、.git、pnpm-lock.yaml 都不参与备份）。请用新版重新备份一份再恢复。`;
		if (PNPMFILE_RE.test(normalized)) return `备份里含可执行配置 ${file.path}：pnpmfile 会在安装依赖时自动运行，远程备份不允许携带它。请把它从 profile 移除后重新备份再恢复。`;
		if (paths.has(normalized)) return `重复的备份路径: ${file.path}`;
		paths.add(normalized);
		if (normalized === "package.json") {
			hasManifest = true;
			if (file.json === null || typeof file.json !== "object" || Array.isArray(file.json)) return "package.json 必须是 json 对象（不是行数组）";
			continue;
		}
		if (!Array.isArray(file.lines)) return `${file.path} 必须是行数组（只有 package.json 用 json）`;
		if (!file.lines.every((l) => typeof l === "string")) return `lines 含非字符串: ${file.path}`;
	}
	if (!hasManifest) return "备份里没有 package.json —— 恢复要靠它决定装哪些插件，请用能导出清单的版本重新备份。";
	let bytes = 0;
	try {
		bytes = Buffer.byteLength(JSON.stringify(value), "utf8");
	} catch {
		return "备份无法序列化，内容可能损坏";
	}
	if (bytes > 2097152) return `备份过大（${(bytes / 1024 / 1024).toFixed(1)} MB，上限 ${MAX_BACKUP_BYTES / 1024 / 1024} MB）：恢复会先把它整个读进内存，超过上限一律拒绝。`;
	return null;
}
//#endregion
//#region src/restore.ts
/**
* Restore: write a backup back into the active profile, merging package.json
* (union bundles, overlay deps) so existing plugins survive. Atomic per-file
* writes with a rollback handle the caller can invoke if the post-restore
* dependency install fails entirely (mirrors dshmarket's restored.rollback()).
*/
/**
* The text a file entry becomes on disk. Defined in backup.ts so the size
* accounting there and the bytes written here can never drift apart.
*/
function entryContent(file) {
	return entryText(file);
}
/**
* pnpm settings that authorize dependency install scripts. They are never
* taken from a backup: only the target profile's own values survive a merge.
*/
var PNPM_APPROVAL_KEYS = /* @__PURE__ */ new Set([
	"onlyBuiltDependencies",
	"allowBuilds",
	"hooks"
]);
/**
* Merge backup manifest into current: union bundles, overlay deps (current
* kept, backup wins conflicts).
*
* Three parts of the manifest are NOT merged from the backup, because they
* decide what code runs on this machine rather than what gets installed:
* top-level `scripts`, and `pnpm.onlyBuiltDependencies` / `pnpm.allowBuilds` /
* `pnpm.hooks`. The target profile's own values are kept, or the key is left
* out. Aligned with dshmarket's mergeRestoreManifest (21259c1).
*/
function mergeManifests(backupJson, current) {
	const asObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
	const backupDeps = asObj(backupJson.dependencies);
	const deps = { ...asObj(current.dependencies) };
	for (const [k, spec] of Object.entries(backupDeps)) if (typeof spec === "string") deps[k] = spec;
	const backupBundles = asObj(asObj(backupJson.dsh).profile).bundles;
	const currentBundles = asObj(asObj(current.dsh).profile).bundles;
	const bundleSet = /* @__PURE__ */ new Set();
	for (const b of Array.isArray(currentBundles) ? currentBundles : []) if (typeof b === "string") bundleSet.add(b);
	for (const b of Array.isArray(backupBundles) ? backupBundles : []) if (typeof b === "string") bundleSet.add(b);
	const merged = {
		...backupJson,
		...current,
		dependencies: deps
	};
	const curDsh = asObj(current.dsh);
	const curProfile = asObj(curDsh.profile);
	merged.dsh = {
		...asObj(backupJson.dsh),
		...curDsh,
		profile: {
			...asObj(asObj(backupJson.dsh).profile),
			...curProfile,
			bundles: [...bundleSet]
		}
	};
	if (Object.hasOwn(current, "scripts")) merged.scripts = current.scripts;
	else delete merged.scripts;
	const currentPnpm = current.pnpm !== null && typeof current.pnpm === "object" && !Array.isArray(current.pnpm) ? current.pnpm : void 0;
	const backupPnpm = backupJson.pnpm !== null && typeof backupJson.pnpm === "object" && !Array.isArray(backupJson.pnpm) ? backupJson.pnpm : void 0;
	if (backupPnpm !== void 0 || currentPnpm !== void 0) {
		const pnpmMerged = {};
		if (backupPnpm !== void 0) for (const [key, val] of Object.entries(backupPnpm)) {
			if (PNPM_APPROVAL_KEYS.has(key)) continue;
			pnpmMerged[key] = val;
		}
		if (currentPnpm !== void 0) for (const [key, val] of Object.entries(currentPnpm)) pnpmMerged[key] = val;
		if (Object.keys(pnpmMerged).length > 0) merged.pnpm = pnpmMerged;
		else delete merged.pnpm;
	}
	return merged;
}
/**
* Resolve a path the way the filesystem actually routes writes.
*
* `realpathSync` (the JavaScript implementation) does NOT resolve Windows
* junctions; `realpathSync.native` does. A junction is exactly the case where
* lstat misleads us, so the native resolution is the one that matters here.
*/
function realPath(p) {
	const native = realpathSync.native;
	return typeof native === "function" ? native(p) : realpathSync(p);
}
/**
* Create the parent directories of a restore target one segment at a time,
* refusing anything that is not a plain directory (aligned with dshmarket's
* `ensureSafeParent`).
*
* `mkdirSync(dir, { recursive: true })` follows symlinks, and that is the one
* escape the per-path `startsWith(root)` check cannot see: the backup only names
* a relative path (`dsh/plugins/x.json`), while the escape happens on the disk
* side — if `dsh` already exists as a link to somewhere else, a recursive mkdir
* walks through it and the file lands outside the profile.
*/
function ensureSafeParent(root, parent, filePath) {
	const rel = relative(root, parent);
	if (rel === "" || rel === ".") return;
	if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`不安全的备份路径: ${filePath}`);
	let realRoot;
	try {
		realRoot = realPath(root);
	} catch {
		realRoot = root;
	}
	let current = root;
	for (const part of rel.split(sep)) {
		if (part === "" || part === ".") continue;
		current = resolve(current, part);
		let stat;
		try {
			stat = lstatSync(current);
		} catch {
			mkdirSync(current);
			continue;
		}
		if (stat.isSymbolicLink()) throw new Error(`恢复目标的上层是符号链接，拒绝穿过它写入: ${filePath}`);
		if (!stat.isDirectory()) throw new Error(`恢复目标的上层不是目录: ${filePath}`);
		let real;
		try {
			real = realPath(current);
		} catch {
			throw new Error(`恢复目标的上层无法解析: ${filePath}`);
		}
		if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error(`恢复目标的上层指向 profile 之外（符号链接或联接点），拒绝写入: ${filePath}`);
	}
}
function restoreBackup(root, backup) {
	const previous = /* @__PURE__ */ new Map();
	let rolledBack = false;
	const rollback = () => {
		if (rolledBack) return;
		rolledBack = true;
		for (const [target, content] of previous) try {
			if (content === null) rmSync(target, { force: true });
			else writeFileSync(target, content);
		} catch {}
	};
	let mergedManifest = false;
	const skipped = [];
	const resolvedRoot = resolve(root);
	try {
		mkdirSync(resolvedRoot, { recursive: true });
		for (const file of backup.files) {
			const normalizedPath = file.path.split("\\").join("/");
			if (normalizedPath === ".plugin-manager/run.json") {
				skipped.push(normalizedPath);
				continue;
			}
			const target = resolve(resolvedRoot, file.path);
			if (target !== resolvedRoot && !target.startsWith(resolvedRoot + sep)) throw new Error(`不安全的备份路径: ${file.path}`);
			if (existsSync(target) && !lstatSync(target).isFile()) throw new Error(`目标不是普通文件: ${file.path}`);
			ensureSafeParent(resolvedRoot, dirname(target), file.path);
			previous.set(target, existsSync(target) ? readFileSync(target) : null);
			let content;
			if (file.json !== void 0 && /(^|\/)package\.json$/.test(file.path) && existsSync(target)) {
				const current = JSON.parse(readFileSync(target, "utf8"));
				content = JSON.stringify(mergeManifests(file.json, current), null, 2) + "\n";
				mergedManifest = true;
			} else content = entryContent(file);
			const temp = `${target}.gist-restore-${process.pid}`;
			writeFileSync(temp, content, "utf8");
			renameSync(temp, target);
		}
	} catch (e) {
		rollback();
		return {
			ok: false,
			error: e instanceof Error ? e.message : String(e)
		};
	}
	return {
		ok: true,
		restored: previous.size,
		mergedManifest,
		rollback,
		skipped
	};
}
//#endregion
//#region src/install.ts
/**
* Post-restore dependency install via pnpm, with live progress reporting.
*
* Two distinct failure modes are handled differently:
* - pnpm itself cannot run here (spawn EPERM / not found): we do NOT touch the
*   manifest — pruning deps we merely failed to *probe* would wrongly uninstall
*   plugins that are already present. Reported as installed:false instead.
* - pnpm runs but a specific package fails to install (404 / network): only
*   those packages are pruned, so the profile still boots without them.
* - A link:/file: dep names a path that does not exist here (a backup from
*   another machine, #205): pruned up front, because nothing can ever satisfy
*   it and any bundle naming it would then be unresolvable at boot.
*/
/** Spawn a command. Windows `.cmd` shims (pnpm) cannot start without a shell,
* so route through cmd.exe /d /s /c with an explicitly quoted command line. */
function spawnCmd(file, args, cwd, hooks) {
	return new Promise((resolvePromise) => {
		const quote = (a) => /[\s"&|<>^()%!]/.test(a) ? `"${a.replace(/"/g, "\"\"")}"` : a;
		const isWin = process.platform === "win32";
		const cmd = isWin ? process.env.ComSpec ?? "cmd.exe" : file;
		const argv = isWin ? [
			"/d",
			"/s",
			"/c",
			[file, ...args].map(quote).join(" ")
		] : args;
		let child;
		try {
			child = spawn(cmd, argv, {
				cwd,
				shell: false,
				windowsHide: true,
				env: {
					...process.env,
					CI: "true"
				}
			});
		} catch (e) {
			resolvePromise({
				exitCode: 1,
				stderr: "",
				spawnError: e instanceof Error ? e.message : String(e)
			});
			return;
		}
		let stderr = "";
		let pending = "";
		const feed = (chunk) => {
			const onLine = hooks?.onStderrLine;
			if (!onLine) return;
			pending += chunk;
			let breakAt = pending.indexOf("\n");
			while (breakAt >= 0) {
				const line = pending.slice(0, breakAt).replace(/\r$/, "");
				pending = pending.slice(breakAt + 1);
				if (line.trim() !== "") try {
					onLine(line);
				} catch {}
				breakAt = pending.indexOf("\n");
			}
			if (pending.length > 8192) pending = pending.slice(-2048);
		};
		child.stdout?.on("data", (c) => feed(c.toString("utf8")));
		child.stderr?.on("data", (c) => {
			const chunk = c.toString("utf8");
			stderr += chunk;
			feed(chunk);
		});
		child.on("error", (e) => resolvePromise({
			exitCode: 1,
			stderr,
			spawnError: e.message
		}));
		child.on("close", (code) => resolvePromise({
			exitCode: code ?? 1,
			stderr
		}));
	});
}
/** pnpm's `Progress:` reporter line, e.g.
*  `Progress: resolved 390, reused 17, downloaded 0, added 1, done`. */
var PROGRESS_LINE = /resolved (\d+), reused (\d+), downloaded \d+, added (\d+)/;
/** Last meaningful stderr lines, for showing why an install failed. */
function tailLines(stderr, limit = 12) {
	return stderr.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "" && !/^Progress:/.test(line) && !/^Packages:/.test(line)).slice(-limit);
}
/**
* Remove one dependency — and any bundle row naming it — from the manifest.
*
* Written atomically: this rewrites the file the boot loader parses, so a
* partial write would cost the user their whole plugin list, not just this
* entry.
*
* @returns true when the manifest now lacks the dependency, false when the
*          rewrite failed. The caller reports failures instead of assuming the
*          prune happened, because "reported as pruned but still installed" and
*          "actually pruned" look identical to the user otherwise.
*/
function pruneDependency(manifestFile, name) {
	try {
		const m = JSON.parse(readFileSync(manifestFile, "utf8"));
		if (m.dependencies) delete m.dependencies[name];
		if (Array.isArray(m.dsh?.profile?.bundles)) m.dsh.profile.bundles = m.dsh.profile.bundles.filter((b) => b !== name);
		writeFileAtomic(manifestFile, JSON.stringify(m, null, 2) + "\n");
		return true;
	} catch {
		return false;
	}
}
async function installRestoredDeps(root, onProgress, repin = []) {
	const manifestFile = join(root, "package.json");
	let manifest;
	try {
		manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
	} catch {
		return {
			ok: false,
			installed: false,
			summary: "无法读取恢复后的 package.json",
			installedNames: [],
			prunedNames: []
		};
	}
	const deps = Object.entries(manifest.dependencies ?? {});
	if (deps.length === 0) return {
		ok: true,
		installed: true,
		summary: "无依赖需要安装",
		installedNames: [],
		prunedNames: []
	};
	const deadLocal = [];
	for (const [name, spec] of deps) {
		if (typeof spec !== "string" || !/^(?:link|file):/i.test(spec)) continue;
		let target = spec.replace(/^(?:link|file):/i, "");
		try {
			target = decodeURIComponent(target);
		} catch {}
		const absolute = isAbsolute(target) ? target : join(root, target);
		if (!existsSync(absolute)) deadLocal.push(name);
	}
	const prunedDead = [];
	const failedPrune = [];
	for (const name of deadLocal) if (pruneDependency(manifestFile, name)) prunedDead.push(name);
	else failedPrune.push(name);
	if (failedPrune.length > 0) return {
		ok: false,
		installed: false,
		summary: `无法改写 profile 的 package.json，${failedPrune.length} 个指向本机不存在路径的本地依赖仍留在清单里：${failedPrune.join("、")}。请检查该文件是否可写后重试。`,
		installedNames: [],
		prunedNames: []
	};
	const repinSet = new Set(repin);
	const installedVersion = (name) => {
		try {
			const parsed = JSON.parse(readFileSync(join(root, "node_modules", ...name.split("/"), "package.json"), "utf8"));
			return typeof parsed.version === "string" ? parsed.version : null;
		} catch {
			return null;
		}
	};
	const missing = Object.entries(JSON.parse(readFileSync(manifestFile, "utf8")).dependencies ?? {}).filter(([name, spec]) => {
		if (typeof spec !== "string") return false;
		if (/^(?:link|file):/i.test(spec)) return false;
		if (!existsSync(join(root, "node_modules", name, "package.json"))) return true;
		return repinSet.has(name) && installedVersion(name) !== spec.trim();
	}).map(([name, spec]) => [name, spec]);
	onProgress?.({
		phase: "probe",
		missing: missing.map(([n]) => n)
	});
	if (missing.length === 0 && prunedDead.length === 0) return {
		ok: true,
		installed: true,
		summary: "依赖均已安装",
		installedNames: [],
		prunedNames: []
	};
	if (missing.length === 0) return {
		ok: true,
		installed: true,
		summary: `已剔除 ${prunedDead.length} 个指向本机不存在路径的本地依赖：${prunedDead.join("、")}`,
		installedNames: [],
		prunedNames: prunedDead
	};
	let lastCountEmit = 0;
	const counterFeed = (line) => {
		const match = PROGRESS_LINE.exec(line);
		if (!match) return;
		const now = Date.now();
		if (now - lastCountEmit < 200 && !/\bdone\b/.test(line)) return;
		lastCountEmit = now;
		onProgress?.({
			phase: "install-count",
			resolved: Number(match[1]),
			reused: Number(match[2]),
			added: Number(match[3])
		});
	};
	onProgress?.({ phase: "install-all" });
	const install = await spawnCmd("pnpm", [
		"install",
		"--no-frozen-lockfile",
		"--config.auto-install-peers=false",
		"--reporter=append-only"
	], root, { onStderrLine: counterFeed });
	if (install.exitCode === 0) return {
		ok: true,
		installed: true,
		summary: `依赖安装完成（新装 ${missing.length} 个）`,
		installedNames: missing.map(([n]) => n),
		prunedNames: []
	};
	if (install.spawnError) {
		const removedNote = prunedDead.length > 0 ? `另有 ${prunedDead.length} 个指向本机不存在路径的本地依赖已从 profile 移除：${prunedDead.join("、")}。` : "";
		const spawnDetail = prunedDead.map((name) => ({
			name,
			reason: "本地路径依赖，且此机器上该路径不存在"
		}));
		for (const [name] of missing) spawnDetail.push({
			name,
			reason: `此环境无法运行 pnpm（${install.spawnError}）`
		});
		return {
			ok: true,
			installed: false,
			summary: `恢复完成，但此环境无法自动安装依赖（${install.spawnError}）。${missing.length} 个插件需在重启后于插件市场确认/重装：${missing.map(([n]) => n).join("、")}。${removedNote}`,
			installedNames: [],
			prunedNames: [],
			pruneDetail: spawnDetail,
			stderrTail: tailLines(install.stderr)
		};
	}
	const failed = [];
	const stuck = [];
	const installedNames = [];
	const pruneDetail = [];
	let slowStderr = tailLines(install.stderr).join("\n");
	for (let i = 0; i < missing.length; i++) {
		const [name, spec] = missing[i];
		onProgress?.({
			phase: "install-one",
			name,
			index: i + 1,
			total: missing.length
		});
		const r = await spawnCmd("pnpm", [
			"add",
			/^(?:github|git\+|https?):/.test(spec) ? spec : `${name}@${spec}`,
			"--config.auto-install-peers=false",
			...repinSet.has(name) ? ["--save-exact"] : []
		], root, { onStderrLine: counterFeed });
		if (r.exitCode === 0 && existsSync(join(root, "node_modules", name, "package.json"))) {
			installedNames.push(name);
			onProgress?.({
				phase: "done-one",
				name,
				ok: true
			});
		} else if (r.spawnError) return {
			ok: true,
			installed: false,
			summary: `安装中断（${r.spawnError}）。请在重启后于插件市场确认依赖。`,
			installedNames,
			prunedNames: failed,
			pruneDetail,
			stderrTail: [...tailLines(r.stderr), ...tailLines(slowStderr)].slice(-12)
		};
		else {
			slowStderr = tailLines(r.stderr).join("\n");
			if (pruneDependency(manifestFile, name)) failed.push(name);
			else stuck.push(name);
			pruneDetail.push({
				name,
				reason: r.exitCode === 404 || /ERR_PNPM_NO_VERSION|not found/i.test(r.stderr) ? "registry 里找不到这个包（可能未发布或已下架）" : "安装失败（网络或版本不兼容）"
			});
			onProgress?.({
				phase: "done-one",
				name,
				ok: false
			});
		}
	}
	const stuckNote = stuck.length > 0 ? `；${stuck.length} 个依赖装不上且无法从 package.json 移除（文件可能不可写）：${stuck.join("、")}` : "";
	if (failed.length === 0 && stuck.length === 0) return {
		ok: true,
		installed: true,
		summary: `依赖安装完成（新装 ${installedNames.length} 个）`,
		installedNames,
		prunedNames: []
	};
	if (installedNames.length > 0) return {
		ok: true,
		installed: true,
		summary: `已装 ${installedNames.length} 个${failed.length > 0 ? `，剔除装不上的：${failed.join("、")}（可在插件市场重装）` : ""}${stuckNote}`,
		installedNames,
		prunedNames: failed,
		pruneDetail,
		stderrTail: failed.length > 0 ? tailLines(slowStderr) : []
	};
	return {
		ok: true,
		installed: false,
		summary: failed.length > 0 ? `依赖安装失败，已剔除装不上的：${failed.join("、")}。请在插件市场手动重装。${stuckNote}` : `依赖安装失败${stuckNote}。请在插件市场手动重装。`,
		installedNames,
		prunedNames: failed,
		pruneDetail,
		stderrTail: tailLines(slowStderr)
	};
}
//#endregion
//#region src/analyze.ts
/**
* Profile boot analysis: can the boot loader actually resolve every bundle the
* profile declares?
*
* Ported from dshmarket's analyzeProfile / buildBundleLayers (#339). The boot
* loader reads dsh.profile.bundles and dies on the FIRST name it cannot
* resolve - the whole profile, not just that plugin. A restore that leaves such
* a name behind therefore does not fail where the user can see it: it fails at
* the NEXT restart, as a Loader error with nothing tying it back to the restore
* that caused it. Checking here is what lets the restore report it instead.
*
* Resolution mirrors the boot exactly: the dsh installation anchor first
* (in-box bundles always come from the running dsh, never a profile-local
* copy), then Node's own module search from the profile directory (which
* covers community bundles and pnpm's workspace-root hoisting).
*/
/**
* The in-box bundles a profile template installs. They are supplied by the dsh
* INSTALLATION, not by the profile, so failing to find one says this process
* could not locate the installation - not that the profile is broken. Judging
* those fatal once turned a working composition into a fatal verdict (#369),
* so they are reported as unknown rather than missing.
*/
var INBOX_BUNDLES = /* @__PURE__ */ new Set([
	"@deepseek-ai/dsh-base",
	"@deepseek-ai/dsh-web-app",
	"@deepseek-ai/dsh-headless"
]);
var DSH_PACKAGE = "@deepseek-ai/dsh";
/** The host package's own manifest, or null when this directory is not it. */
function readDshManifest(directory) {
	try {
		const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
		if (manifest === null || typeof manifest !== "object" || manifest.name !== DSH_PACKAGE) return null;
		return {
			name: DSH_PACKAGE,
			version: typeof manifest.version === "string" ? manifest.version : void 0
		};
	} catch {
		return null;
	}
}
/**
* Locate the DSH host installation: walk up from the CLI entry first, then
* inspect Electron's resources directory (Desktop may keep node_modules outside
* the ASAR, expose them through ASAR's virtual filesystem, or disable ASAR).
*/
function findDshInstallDir(entry = process.argv[1]) {
	if (entry !== void 0) {
		let directory = resolve(dirname(entry));
		for (let depth = 0; depth < 10; depth += 1) {
			if (readDshManifest(directory) !== null) return directory;
			const parent = dirname(directory);
			if (parent === directory) break;
			directory = parent;
		}
	}
	const resourcesPath = process.resourcesPath;
	if (typeof resourcesPath !== "string" || resourcesPath === "") return null;
	for (const applicationRoot of [
		"app.asar.unpacked",
		"app.asar",
		"app"
	]) {
		const candidate = join(resourcesPath, applicationRoot, "node_modules", DSH_PACKAGE);
		if (readDshManifest(candidate) !== null) return candidate;
	}
	return null;
}
/**
* Resolve one package's directory the way the dsh boot does: probe Node's own
* node_modules search paths from the anchor. Node resolution walks upward, so
* this also finds pnpm's workspace-root hoisting
* (profiles/node_modules when the profile lives under profiles/<name>).
*/
function resolvePackageDir(anchorPackageJson, name, ignoredPackageDirectory) {
	let paths;
	try {
		paths = createRequire(resolve(anchorPackageJson)).resolve.paths(name) ?? [];
	} catch {
		return;
	}
	const ignored = ignoredPackageDirectory === void 0 ? null : resolve(ignoredPackageDirectory);
	for (const searchPath of paths) {
		const candidate = join(searchPath, name);
		if (ignored !== null) {
			const resolvedCandidate = resolve(candidate);
			if (process.platform === "win32" ? resolvedCandidate.toLowerCase() === ignored.toLowerCase() : resolvedCandidate === ignored) continue;
		}
		if (existsSync(join(candidate, "package.json"))) return candidate;
	}
	return null;
}
/**
* Parse a loader entry-list patch the way the boot does, so the check can never
* disagree with the loader about what is loadable.
*
* The dialect is js-yaml's JSON schema plus the `!!js` scalar tag the DSH
* include defines (an expression node the Loader evaluates at activation).
* Community patches really use it — `dsh-better-sidebar` and `@tt-a1i/archify-dsh`
* both carry `!!js` in the patch files shipped on this machine — so parsing with
* a plain YAML/JSON reader would call those healthy plugins malformed and then
* DELETE them. js-yaml is not a dependency of this plugin, so it is resolved
* from the running installation (it is a direct dependency of dsh-app-boot, the
* package doing the real parsing); when it cannot be resolved the parse verdict
* is UNKNOWN and skipped rather than guessed.
*
* @returns the parsed entry list, null when the file is genuinely malformed,
*          undefined when the check could not run.
*/
function parsePatchList(text, dshInstallDir) {
	let yaml;
	const anchors = [fileURLToPath(import.meta.url)];
	if (dshInstallDir !== null) anchors.push(join(dshInstallDir, "package.json"));
	anchors.push(join(process.cwd(), "package.json"));
	try {
		yaml = (() => {
			for (const anchor of anchors) try {
				return createRequire(anchor)("js-yaml");
			} catch {
				continue;
			}
			throw new Error("js-yaml is not resolvable");
		})();
	} catch {
		return;
	}
	try {
		const jsExpr = new yaml.Type("tag:yaml.org,2002:js", {
			kind: "scalar",
			resolve: (data) => typeof data === "string",
			construct: (data) => ({ __jsExpr: data })
		});
		const parsed = yaml.load(text, { schema: yaml.JSON_SCHEMA.extend(jsExpr) });
		if (!Array.isArray(parsed)) return null;
		for (const entry of parsed) if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return null;
		return parsed;
	} catch {
		return null;
	}
}
/** Analyze every declared bundle's resolvability, in manifest order. */
function analyzeBundles(profileDirectory, dshInstallDir = findDshInstallDir()) {
	let names = [];
	try {
		const declared = JSON.parse(readFileSync(join(profileDirectory, "package.json"), "utf8"))?.dsh?.profile?.bundles;
		if (Array.isArray(declared)) names = declared.filter((n) => typeof n === "string");
	} catch {
		return [];
	}
	return names.map((name) => {
		const ignoredProfilePackage = dshInstallDir === null && INBOX_BUNDLES.has(name) ? join(profileDirectory, "node_modules", name) : void 0;
		const anchors = [dshInstallDir === null ? null : join(dshInstallDir, "package.json"), join(profileDirectory, "package.json")];
		let probeFailed = false;
		for (const anchor of anchors) {
			if (anchor === null) continue;
			const directory = resolvePackageDir(anchor, name, ignoredProfilePackage);
			if (typeof directory === "string") return judgeResolvedBundle(name, directory, dshInstallDir);
			if (directory === void 0) probeFailed = true;
		}
		if (probeFailed) return {
			name,
			directory: null,
			error: null,
			unresolvedInbox: true
		};
		if (INBOX_BUNDLES.has(name)) return {
			name,
			directory: null,
			error: null,
			unresolvedInbox: true
		};
		return {
			name,
			directory: null,
			error: "bundle package is not installed - the profile will fail to boot",
			unresolvedInbox: false
		};
	});
}
/**
* Judge a bundle whose package directory DID resolve, exactly as the boot
* loader continues to judge it (dsh-app-boot's loadProfileDirectory).
*
* Resolving the directory is not the end of the loader's work: it then reads
* `dsh.bundle.patch` from the bundle manifest and parses that file, throwing on
* every failure. A bundle that resolves but declares no patch — or declares one
* that is missing, unreadable, or not a valid entry list — still fails the
* whole profile, so stopping at "the directory exists" would let exactly the
* failure this pre-check exists to catch pass through, and the user would meet
* it as a recovery-mode boot after the next restart.
*
* The patch is only PARSED, never applied: this asks whether the profile can
* boot, not what it composes to. A parse this process cannot run (js-yaml
* unresolvable) is UNKNOWN and never fatal.
*/
function judgeResolvedBundle(name, directory, dshInstallDir) {
	const resolved = {
		name,
		directory,
		error: null,
		unresolvedInbox: false
	};
	let declared;
	try {
		declared = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"))?.dsh?.bundle?.patch;
	} catch {
		return {
			...resolved,
			error: null,
			unresolvedInbox: true
		};
	}
	const declaredList = typeof declared === "string" ? [declared] : Array.isArray(declared) ? declared.filter((item) => typeof item === "string") : [];
	if (declaredList.length === 0 || declaredList.some((rel) => rel === "")) return {
		...resolved,
		error: "bundle declares no dsh.bundle.patch - the profile will fail to boot"
	};
	const texts = [];
	for (const relative of declaredList) try {
		texts.push(readFileSync(join(directory, relative), "utf8"));
	} catch {
		return {
			...resolved,
			error: `declared patch ${relative} is missing - the profile will fail to boot`
		};
	}
	for (let i = 0; i < texts.length; i += 1) {
		const parsed = parsePatchList(texts[i], dshInstallDir);
		if (parsed === void 0) return {
			...resolved,
			error: null,
			unresolvedInbox: true
		};
		if (parsed === null) return {
			...resolved,
			error: `patch ${declaredList[i]} is not a valid loader entry list - the profile will fail to boot`
		};
	}
	return resolved;
}
/**
* Declared bundles that will not resolve at boot (#339). Bundles whose fate is
* merely UNKNOWN are excluded, because an unknown is not evidence of a broken
* profile:
* - an in-box bundle this process could not locate is supplied by the dsh
*   installation, so failing to find it is a gap in what this process sees;
* - a bundle whose resolution probe failed (unreadable anchor) was never
*   actually looked for;
* - a bundle whose patch could not be parsed because this process lacks the
*   loader's YAML dialect.
* All would otherwise delete a working bundle over a limitation of the check.
*
* Selected by `error`, not by `directory === null`: a bundle that resolves but
* whose patch is missing or malformed fails the boot just as surely, and is
* exactly what the pre-check is for.
*/
function orphanBundles(profileDirectory, dshInstallDir = findDshInstallDir()) {
	try {
		return analyzeBundles(profileDirectory, dshInstallDir).filter((layer) => layer.error !== null && !layer.unresolvedInbox).map((layer) => layer.name);
	} catch {
		return [];
	}
}
/**
* Drop the named bundles from the profile manifest, returning the names that
* were actually present. Best effort: an unreadable or unwritable manifest is
* left exactly as it was.
*
* Removing rather than only reporting is deliberate. The boot loader dies on
* the first unresolvable name, so leaving one in place means the very next
* restart lands in recovery mode - a state the user cannot climb out of from
* inside the plugin that caused it. The plugin is unloadable either way;
* dropping the row is what lets the rest of the profile boot.
*/
function removeBundles(profileDirectory, names) {
	if (names.length === 0) return [];
	const manifestFile = join(profileDirectory, "package.json");
	try {
		const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
		const bundles = manifest?.dsh?.profile?.bundles;
		if (!Array.isArray(bundles)) return [];
		const drop = new Set(names);
		const removed = bundles.filter((n) => typeof n === "string" && drop.has(n));
		if (removed.length === 0) return [];
		manifest.dsh.profile.bundles = bundles.filter((n) => typeof n !== "string" || !drop.has(n));
		writeFileAtomic(manifestFile, JSON.stringify(manifest, null, 2) + "\n");
		return removed;
	} catch {
		return [];
	}
}
//#endregion
//#region src/plugin-disable.ts
/**
* Install-but-disable for "note" plugins after a restore.
*
* The version advisor cannot vouch for note rows (registry 404, offline,
* missing engines, a spec that is not a registry version). The safest
* outcome is still to INSTALL them — the backup asked for them — but leave
* them switched off until the user turns them on in the official plugin
* page, exactly like dsh-plugin-manager's own enable toggle does.
*
* The row id is not in the backup; it lives in the installed package's
* dsh.bundle.patch. So this runs AFTER installRestoredDeps, reads the
* patch the same way dsh-plugin-manager's declaredRows does, and writes the
* same shape of pure switch row its writePluginEnabled writes:
*
*   - id: <row-id>
*     disabled: true
*
* Known limits, deliberately reported rather than worked around:
* - a later plugin update can change the row id, which turns the switch row
*   into an orphan the host only warns about (the new version is enabled);
* - home patches and launch overlays outrank the profile layer, so a layer
*   that sets disabled:false for the same id wins;
* - management bundles are never touched.
*/
/** The conservative default: install, but leave it off. */
var DEFAULT_NOTE_POLICY = "disable";
function isNotePolicy(value) {
	return value === "skip" || value === "disable" || value === "enable";
}
/** dsh-plugin-manager's PROTECTED_PLUGINS: disabling one would break the UI that must fix it. */
var PROTECTED_PLUGINS = /* @__PURE__ */ new Set([
	"@deepseek-ai/dsh-plugin-manager",
	"@deepseek-ai/cordis-plugin-loader",
	"@deepseek-ai/cordis-plugin-include",
	"@deepseek-ai/dsh-api-gateway",
	"@deepseek-ai/dsh-host-webserver",
	"@deepseek-ai/dsh-client-modules",
	"@deepseek-ai/dsh-client-ui-plugin-manager",
	"@deepseek-ai/dsh-host-plugin-inventory",
	"@deepseek-ai/dsh-typert-registry",
	"@deepseek-ai/dsh-api-remotes",
	"@deepseek-ai/dsh-api-remote-access",
	"@deepseek-ai/cordis-plugin-timer",
	"@deepseek-ai/dsh-client-connection",
	"@deepseek-ai/dsh-host-frontend-static",
	"@deepseek-ai/dsh-tools",
	"@deepseek-ai/dsh-hmr"
]);
function loadYaml(opts) {
	if (opts.yaml) return opts.yaml;
	const profileDir = opts.profileDir ?? profileRoot();
	const anchors = [...opts.yamlAnchors ?? [], join(profileDir, "package.json")];
	const dshInstallDir = findDshInstallDir();
	if (dshInstallDir !== null) anchors.push(join(dshInstallDir, "package.json"));
	anchors.push(fileURLToPath(import.meta.url));
	anchors.push(join(process.cwd(), "package.json"));
	for (const anchor of anchors) try {
		return createRequire(resolve(anchor))("yaml");
	} catch {
		continue;
	}
	return null;
}
/**
* The `!!js` scalar the include dialect defines: keep the source literal.
* This read-only parse wraps the literal in an object so a `!!js` value is
* never mistaken for a plain boolean or string. writeDisabledRows below uses
* the raw-string resolver instead (same as the host's writePluginEnabled),
* because that document is serialized back and the `!!js` tag must survive.
*/
function parseEntryYaml(yaml, text) {
	let document;
	try {
		document = yaml.parseDocument(text, {
			schema: "core",
			customTags: [{
				tag: "tag:yaml.org,2002:js",
				resolve: (source) => ({ __jsExpr: source })
			}]
		});
	} catch (error) {
		return { error: String(error) };
	}
	const error = document.errors[0] ?? document.warnings[0];
	if (error !== void 0) return {
		value: void 0,
		error: String(error)
	};
	return {
		value: document.contents === null ? void 0 : yamlToJs(document),
		error: null
	};
}
function yamlToJs(document) {
	const withJs = document;
	if (typeof withJs.toJS === "function") return withJs.toJS();
	return document.contents;
}
/** First line of an error, capped: yaml errors quote the offending source line. */
function firstLine(text) {
	const line = text.split(/\r?\n/, 1)[0] ?? "";
	return line.length > 160 ? `${line.slice(0, 160)}\u2026` : line;
}
/** applyPatches over an empty root, the subset the include dialect uses here. */
function composeInserts(patches) {
	const data = [];
	const entries = /* @__PURE__ */ new Map();
	const mount = (list) => {
		for (const options of list) {
			if (options.id) entries.set(options.id, options);
			if (options.group === true && Array.isArray(options.config)) mount(options.config);
		}
	};
	for (const patch of patches) {
		if (patch.insert === void 0) continue;
		const clone = structuredClone(patch.insert);
		data.push(...clone);
		mount(clone);
	}
	const flatten = (rows) => rows.flatMap((row) => [row, ...row.group === true && Array.isArray(row.config) ? flatten(row.config) : []]);
	return flatten(data);
}
/** Row ids an installed bundle's patch inserts, mirroring declaredRows. */
function bundleRowIds(packageDir, opts = {}) {
	const yaml = loadYaml(opts);
	if (yaml === null) return {
		ids: [],
		error: "yaml module not resolvable"
	};
	let manifest;
	try {
		manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
	} catch (error) {
		return {
			ids: [],
			error: `unreadable manifest: ${String(error)}`
		};
	}
	const declared = manifest?.dsh?.bundle?.patch;
	const declaredList = typeof declared === "string" ? [declared] : Array.isArray(declared) && declared.every((item) => typeof item === "string") ? declared : [];
	if (declaredList.length === 0) return {
		ids: [],
		error: "no dsh.bundle.patch declaration"
	};
	const patches = [];
	const packageRoot = resolve(packageDir);
	for (const relative of declaredList) {
		const target = resolve(packageRoot, relative);
		if (isAbsolute(relative) || target !== packageRoot && !target.startsWith(packageRoot + sep)) return {
			ids: [],
			error: `patch ${relative} is outside the package`
		};
		let text;
		try {
			text = readFileSync(target, "utf8");
		} catch (error) {
			return {
				ids: [],
				error: `patch ${relative} unreadable: ${String(error)}`
			};
		}
		const parsed = parseEntryYaml(yaml, text);
		if (parsed.error !== null) return {
			ids: [],
			error: `patch ${relative}: ${firstLine(parsed.error)}`
		};
		if (!Array.isArray(parsed.value)) return {
			ids: [],
			error: `patch ${relative} is not a top-level array`
		};
		if (parsed.value.some((item) => item === null || typeof item !== "object" || Array.isArray(item))) return {
			ids: [],
			error: `patch ${relative} entry is not a mapping`
		};
		patches.push(...parsed.value);
	}
	return {
		ids: composeInserts(patches.filter((patch) => patch.insert !== void 0)).filter((row) => typeof row.id === "string" && typeof row.name === "string" && row.group !== true).map((row) => ({
			rowId: row.id,
			moduleName: row.name
		})),
		error: null
	};
}
/** The profile's user patch layer, official name. */
function patchPath(profileDir) {
	return join(profileDir, "cordis.patch.yml");
}
/**
* Write disabled:true switch rows for the given ids, preserving comments and
* every other key. Official writePluginEnabled may DELETE a pure switch row
* whose value is implied by the bundle layers; keeping the row and setting the
* literal value is composition-equivalent for the loader and safer to write.
*/
function writeDisabledRows(yaml, profileDir, rows) {
	const filename = patchPath(profileDir);
	let text;
	try {
		text = readFileSync(filename, "utf8");
	} catch (error) {
		if (error.code !== "ENOENT") return { error: String(error) };
		text = "[]\n";
	}
	let document;
	try {
		document = yaml.parseDocument(text, { customTags: [{
			tag: "tag:yaml.org,2002:js",
			resolve: (value) => value
		}] });
	} catch (error) {
		return { error: String(error) };
	}
	if (document.errors.length > 0) return { error: String(document.errors[0]) };
	if (!yaml.isSeq(document.contents)) return { error: "profile patch must be a YAML sequence" };
	const items = document.contents.items;
	const findLast = (id, moduleName) => {
		for (let index = items.length - 1; index >= 0; index -= 1) {
			const rawItem = items[index];
			if (!yaml.isMap(rawItem)) continue;
			if (rawItem.has("insert")) continue;
			if (document.getIn([index, "id"]) !== id) continue;
			const expectedName = document.getIn([index, "name"]);
			if (typeof expectedName === "string" && expectedName !== "" && expectedName !== moduleName) continue;
			return index;
		}
		return -1;
	};
	for (const row of rows) {
		const index = findLast(row.rowId, row.moduleName);
		if (index < 0) {
			document.add({
				id: row.rowId,
				disabled: true
			});
			continue;
		}
		if (document.getIn([index, "disabled"]) !== true) document.setIn([index, "disabled"], true);
	}
	const output = String(document);
	const check = yaml.parseDocument(output, { customTags: [{
		tag: "tag:yaml.org,2002:js",
		resolve: (value) => value
	}] });
	if (check.errors.length > 0 || !yaml.isSeq(check.contents)) return { error: "written patch failed validation" };
	if (!check.contents.items.every((item) => yaml.isMap(item))) return { error: "written patch failed validation: a row is not a mapping" };
	writeFileAtomic(filename, output);
	return { error: null };
}
/**
* Disable the named note plugins in the restored profile. Every name resolves
* independently; one failure never blocks the others. A package whose row id
* cannot be determined falls back to removing its bundle row (the dependency
* stays installed, and the boot loader is spared a row it cannot compose).
*/
function disableNotePlugins(names, opts = {}) {
	const profileDir = opts.profileDir ?? profileRoot();
	const yaml = loadYaml(opts);
	return names.map((name) => {
		const outcome = {
			name,
			disabledIds: [],
			removedBundle: false
		};
		if (yaml === null) {
			outcome.removedBundle = removeBundles(profileDir, [name]).length > 0;
			outcome.reason = "找不到可用的 yaml 模块，没法写禁用开关";
			return outcome;
		}
		const dshInstallDir = findDshInstallDir();
		const anchors = [...dshInstallDir !== null ? [join(dshInstallDir, "package.json")] : [], join(profileDir, "package.json")];
		let manifestDir = void 0;
		for (const anchor of anchors) {
			const directory = resolvePackageDir(anchor, name);
			if (typeof directory === "string") {
				manifestDir = directory;
				break;
			}
			if (directory === void 0) manifestDir = void 0;
		}
		if (manifestDir == null) {
			outcome.removedBundle = removeBundles(profileDir, [name]).length > 0;
			outcome.reason = "安装后找不到包目录，已改为不随启动加载";
			return outcome;
		}
		const rows = bundleRowIds(manifestDir, opts);
		if (rows.error !== null) {
			outcome.removedBundle = removeBundles(profileDir, [name]).length > 0;
			outcome.reason = `读不出插件的启用行（${rows.error}），已改为不随启动加载`;
			return outcome;
		}
		if (rows.ids.length === 0) {
			outcome.removedBundle = removeBundles(profileDir, [name]).length > 0;
			outcome.reason = "包里没有声明可禁用的插件行，已改为不随启动加载";
			return outcome;
		}
		if (rows.ids.some((row) => PROTECTED_PLUGINS.has(row.moduleName))) {
			outcome.reason = "这个包包含管理 DSH 本体的插件，保持不动";
			return outcome;
		}
		const written = writeDisabledRows(yaml, profileDir, rows.ids);
		if (written.error !== null) {
			outcome.removedBundle = removeBundles(profileDir, [name]).length > 0;
			outcome.reason = `写禁用开关失败（${written.error}），已改为不随启动加载`;
			return outcome;
		}
		outcome.disabledIds = rows.ids.map((row) => row.rowId);
		return outcome;
	});
}
//#endregion
//#region src/semver.ts
var SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
/**
* Parsed versions are immutable and repeat heavily inside one planning run
* (every published manifest is checked against the same host version, every
* comparator against the same published version). Memoise them in a bounded
* cache so the regex runs once per distinct string instead of once per use.
*/
var PARSE_CACHE_LIMIT = 8192;
var parseCache = /* @__PURE__ */ new Map();
function parseSemver(value) {
	const cached = parseCache.get(value);
	if (cached !== void 0) return cached;
	const m = SEMVER_RE.exec(value.trim());
	const parsed = m === null ? null : {
		major: Number(m[1]),
		minor: Number(m[2]),
		patch: Number(m[3]),
		pre: m[4] === void 0 ? [] : m[4].split(".")
	};
	if (parseCache.size >= PARSE_CACHE_LIMIT) parseCache.clear();
	parseCache.set(value, parsed);
	return parsed;
}
/**
* Rewrite a comparator whose target is a PARTIAL version into the full
* comparators node-semver desugars it to. Anything else comes back as is.
*
* The `@deepseek-ai/dsh-*` peers of a whole family of connector plugins are
* written this way (`>=0.1.5 <0.3`, `>=0.1.7-rc <2`, `>=0.2.0-rc.0 <0.3`).
* Read as unknown, they left the activation gate standing aside: measured
* against the host's own evaluator over 699 live catalog manifests, those
* were the last 7 of 2796 (package, runtime) pairs where the host refuses a
* plugin and the market still promised a restart would apply it.
*
* Zero-filling the target is right for `>=` and wrong for the rest. A partial
* names a whole release line, so node-semver (`replaceXRange`, `replaceTilde`,
* `replaceCaret`) moves the bound to the edge of that line:
*
*   `<0.3`  → `<0.3.0-0`            `<=0.3` → `<0.4.0-0`
*   `>0.3`  → `>=0.4.0`             `>1`    → `>=2.0.0`
*   `~1`    → `>=1.0.0 <2.0.0-0`    `^0`    → `>=0.0.0 <1.0.0-0`
*   `^0.0`  → `>=0.0.0 <0.1.0-0`
*
* Comparing against the raw partial string instead ordered `9.1.0` above
* `10` and `0.10.0` below `0.3`, character by character.
*
* A BARE partial (`1.2`) has no operator and is an x-range in semver
* (`>=1.2.0 <1.3.0`), so it stays as is and parses as unknown below rather
* than being mistaken for the exact version `1.2.0`.
*/
function expandPartialComparator(part, includePrerelease) {
	const m = /^(\^|~|>=|<=|>|<)(\d+)(?:\.(\d+))?$/u.exec(part.trim());
	if (m === null) return [part];
	const op = m[1];
	const major = Number(m[2]);
	const minor = m[3] === void 0 ? null : Number(m[3]);
	const z = includePrerelease ? "-0" : "";
	const floor = `${String(major)}.${String(minor ?? 0)}.0`;
	const nextLine = minor === null ? `${String(major + 1)}.0.0` : `${String(major)}.${String(minor + 1)}.0`;
	switch (op) {
		case ">=": return [`>=${floor}${z}`];
		case ">": return [`>=${nextLine}${z}`];
		case "<": return [`<${exclusiveUpperBound(floor)}`];
		case "<=": return [`<${exclusiveUpperBound(nextLine)}`];
		case "~": return [`>=${floor}${z}`, `<${exclusiveUpperBound(nextLine)}`];
		default: {
			const ceiling = major > 0 || minor === null ? `${String(major + 1)}.0.0` : `0.${String(minor + 1)}.0`;
			return [`>=${floor}${z}`, `<${exclusiveUpperBound(ceiling)}`];
		}
	}
}
function comparePre(a, b) {
	const len = Math.max(a.length, b.length);
	for (let i = 0; i < len; i += 1) {
		const x = a[i];
		const y = b[i];
		if (x === void 0) return y === void 0 ? 0 : -1;
		if (y === void 0) return 1;
		if (x === y) continue;
		const xn = /^\d+$/.test(x);
		const yn = /^\d+$/.test(y);
		if (xn && yn) return Number(x) - Number(y) || 0;
		if (xn) return -1;
		if (yn) return 1;
		return x < y ? -1 : 1;
	}
	return 0;
}
/** Compare two semver strings: negative | zero | positive (prerelease < release of same base). */
/** Whether a string is a well-formed semver `compareSemver` can order. */
function isSemver(value) {
	return parseSemver(value) !== null;
}
function compareSemver(a, b) {
	const av = parseSemver(a);
	const bv = parseSemver(b);
	if (av === null || bv === null) return a < b ? -1 : a > b ? 1 : 0;
	return compareParsed(av, bv);
}
/** Order two already-parsed versions; negative when a < b. */
function compareParsed(av, bv) {
	if (av.major !== bv.major) return av.major - bv.major || 0;
	if (av.minor !== bv.minor) return av.minor - bv.minor || 0;
	if (av.patch !== bv.patch) return av.patch - bv.patch || 0;
	if (av.pre.length === 0 && bv.pre.length === 0) return 0;
	if (av.pre.length === 0) return 1;
	if (bv.pre.length === 0) return -1;
	return comparePre(av.pre, bv.pre);
}
function gte(a, b) {
	return compareParsed(a, b) >= 0;
}
/** String form of a parsed Semver (the boundary objects carry no prerelease). */
function semverStr(v) {
	return `${v.major}.${v.minor}.${v.patch}${v.pre.length > 0 ? `-${v.pre.join(".")}` : ""}`;
}
/**
* The exclusive ceiling `^` / `~` compares against, in node-semver's own
* notation: `0.2.0` becomes `0.2.0-0`, never the bare release.
*
* `^0.1.1-rc.2` and `~0.1.7` both expand to a ceiling of `0.2.0`, and npm's
* ceiling is exclusive. Comparing against the bare release made the test
* `0.2.0 > 0.2.0-rc.2` true — the ceiling outranks the prerelease of its own
* base version — so `0.2.0-rc.2` slipped under every `^0.1.x` range. That is
* the host line every plugin on the 0.1 release train declares, judged by the
* 0.2 host it is being installed onto: the market answered "compatible" for
* releases the dsh gate (node-semver, `evaluatePluginCompatibility`) refuses.
*
* node-semver writes the ceiling as `<0.2.0-0`, which sorts below every
* prerelease of `0.2.0` and still excludes the release itself. `compatibility.
* ts` has always built its bounds this way (`nextBound`); this is the
* comparator catching up with it.
*/
function exclusiveUpperBound(release) {
	return `${release}-0`;
}
var VERDICT_CACHE_LIMIT = 16384;
var verdictCache$1 = /* @__PURE__ */ new Map();
var workspaceSemver = /workspace:([\^~*]|>=|>|<=|<)?((\d+|[xX*])(\.(\d+|[xX*])){0,2})?/;
/**
* Minimal range matcher for the peer-range check: `*`, exact (with or without =),
* ^, ~, >=, >, <=, <, whitespace-separated pairs, and `||` alternatives. Anything else
* returns null (unknown — reported, not asserted).
*
* Prerelease handling follows npm's semver rule, evaluated at the comparator
* SET level (one `||` alternative is one set): a version carrying a
* prerelease tag only satisfies a set when at least one comparator in that
* set shares the version's [major, minor, patch] tuple AND carries a
* prerelease of its own; then every comparator is checked normally. So
* `^0.1.0` never matches `0.2.0-rc.1` (nor `0.1.0-rc.5`), while
* `>=1.2.3-rc.1 <2.0.0` does match `1.2.3-rc.2` (issue #98 analysis).
* Discovery can opt into npm's `includePrerelease` behaviour because every
* published DSH host line is itself prerelease; diagnostics retain the npm
* default unless a caller explicitly asks for that wider admission.
*
* `includePrerelease` widens ADMISSION only — which prereleases may be
* considered at all. It does not move a `^` / `~` ceiling, so a cross-minor
* host line stays outside a range that declared the previous minor, exactly
* as node-semver decides it (see {@link exclusiveUpperBound}).
*/
function satisfiesRange(version, range, options = {}) {
	const cacheKey = `${options.includePrerelease === true ? "1" : "0"}\u0000${version}\u0000${range}`;
	const cached = verdictCache$1.get(cacheKey);
	if (cached !== void 0) return cached;
	const answer = evaluateRange(version, range, options);
	if (verdictCache$1.size >= VERDICT_CACHE_LIMIT) verdictCache$1.clear();
	verdictCache$1.set(cacheKey, answer);
	return answer;
}
function evaluateRange(version, range, options) {
	const v = parseSemver(version);
	if (v === null) return null;
	const versionHasPre = v.pre.length > 0;
	let normalizedRange = range;
	if (range.includes("workspace:")) {
		const match = workspaceSemver.exec(range);
		if (match === null) normalizedRange = range.replace("workspace:", "");
		else if (match[2] !== void 0) normalizedRange = range.replace("workspace:", "");
		else {
			const operator = match[1] === "*" ? "" : match[1] ?? "";
			normalizedRange = range.replace(workspaceSemver, `${operator}${semverStr(v)}`);
		}
	}
	/** Evaluate one comparator against the already-parsed version. */
	const single = (op, tv) => {
		const major = tv.major;
		const minor = tv.minor;
		const patch = tv.patch;
		switch (op) {
			case "": return compareParsed(v, tv) === 0;
			case ">=": return gte(v, tv);
			case "<=": return gte(tv, v);
			case ">": return compareParsed(v, tv) > 0;
			case "<": return compareParsed(v, tv) < 0;
			case "^": {
				const bound = major > 0 ? `${major + 1}.0.0` : minor > 0 ? `0.${minor + 1}.0` : `0.0.${patch + 1}`;
				return gte(v, tv) && compareSemver(exclusiveUpperBound(bound), version) > 0;
			}
			case "~": return gte(v, tv) && compareSemver(exclusiveUpperBound(`${major}.${minor + 1}.0`), version) > 0;
			default: return null;
		}
	};
	/** Parse one comparator part into op + parsed target; null when unknown. */
	const comparator = (part) => {
		const p = part.trim();
		if (p === "" || p === "*" || p === "x" || p === "X") return {
			op: "",
			target: "",
			tv: v
		};
		const m = /^(\^|~|>=|<=|>|<|=)?(.*)$/.exec(p);
		if (m === null) return null;
		const op = m[1] === "=" ? "" : m[1] ?? "";
		const target = (m[2] ?? "").trim();
		const tv = parseSemver(target);
		if (tv === null) return null;
		return {
			op,
			target,
			tv
		};
	};
	/** Evaluate ONE comparator set (a `||` alternative) as a conjunction. */
	const evaluateSet = (set) => {
		const includePre = options.includePrerelease === true;
		const parsed = [];
		for (const raw of set.trim().split(/\s+/)) {
			if (raw === "") continue;
			for (const part of expandPartialComparator(raw, includePre)) {
				const c = comparator(part);
				if (c === null) return null;
				parsed.push(c);
			}
		}
		if (parsed.length === 0) return true;
		if (versionHasPre && !includePre) {
			if (!admitsPrerelease(parsed, v)) return false;
		}
		for (const part of parsed) if (single(part.op, part.tv) !== true) return false;
		return true;
	};
	if (normalizedRange.includes("||")) {
		const outcomes = normalizedRange.split("||").map((part) => evaluateSet(part));
		if (outcomes.some((out) => out === true)) return true;
		if (outcomes.some((out) => out === null)) return null;
		return false;
	}
	return evaluateSet(normalizedRange);
}
/** Set-level prerelease admission gate (npm rule). */
function admitsPrerelease(parsed, v) {
	for (const part of parsed) {
		const tv = part.tv;
		if (part.target !== "" && tv.pre.length > 0 && v.major === tv.major && v.minor === tv.minor && v.patch === tv.patch) return true;
	}
	return false;
}
//#endregion
//#region src/advisor.ts
/**
* Version advisor — one set of rules shared by backup and restore.
*
* The question it answers for every plugin: "does this exact version declare
* that it works on the DSH that is running right now?"
*
*   - backup:  what gets written into the backup copy of package.json. A plugin
*              whose installed version fits is pinned to that exact version; one
*              that does not is recorded at the newest published version that
*              explicitly fits, or left out of the backup when none does. The
*              local installation is never touched.
*   - restore: which version to install for the running DSH. The original
*              version is kept when it fits; otherwise the newest explicitly
*              compatible published version is chosen; otherwise the plugin is
*              skipped. A plugin that never declared a range is passed through
*              untouched (DSH still checks it at boot).
*
* Rules are deliberately conservative:
*   - only an explicit, evaluated `compatible` is ever offered as a substitute;
*   - "unknown" (no declaration, unparsable range, unreachable registry) never
*     by itself causes a plugin to be dropped or swapped;
*   - a lookup that cannot reach the registry leaves that plugin untouched and
*     marks the advice offline; other plugins whose lookup succeeded may still
*     carry a suggestion. Restore applies nothing unless the whole advice is
*     `ok`; backup may apply its partial advice, and the card says so.
*   - a 404 is an answer, not an outage: the registry says the package is not
*     published there (or is private). That plugin is skipped on backup and
*     noted on restore, without turning the rest of the advice offline.
*
* Semver judgement uses ./semver.ts, copied from dsh-market/src/check.ts so the
* advisor and the market agree on ranges, prereleases and caret/tilde ceilings.
*/
var DEFAULT_REGISTRY = "https://registry.npmjs.org";
/**
* Sentinel returned by a fetcher when the registry definitively answered 404
* for a package. `null` means no usable answer (network error, timeout, 5xx,
* rate limit) and is treated as offline.
*/
var PACKUMENT_NOT_FOUND = Symbol("gist-autosync.packument-not-found");
function asRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function isRecord(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** The running DSH version, read from the installed host package. */
function detectHostVersion() {
	try {
		const dir = findDshInstallDir();
		if (!dir) return null;
		const manifest = JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8"));
		return typeof manifest.version === "string" && isSemver(manifest.version) ? manifest.version : null;
	} catch {
		return null;
	}
}
/** Pull the compatibility-relevant facts out of a plugin manifest. */
function manifestFacts(value) {
	const facts = factsOf(value);
	return {
		version: facts.version,
		enginesDsh: facts.enginesDsh,
		peerDependencies: { ...facts.peerDependencies },
		dependencies: { ...facts.dependencies }
	};
}
function factsOf(value) {
	if (isRecord(value)) {
		const cached = factsCache.get(value);
		if (cached !== void 0) return cached;
	}
	const root = asRecord(value);
	const engines = asRecord(root.engines);
	const dshEngines = asRecord(asRecord(root.dsh).engines);
	const pickEngines = (v) => typeof v === "string" && v.trim() !== "" ? v.trim() : null;
	const enginesDsh = pickEngines(engines.dsh) ?? pickEngines(dshEngines.dsh);
	const pick = (key) => {
		const out = {};
		for (const [name, range] of Object.entries(asRecord(root[key]))) if (name.startsWith("@deepseek-ai/") && typeof range === "string" && range.trim() !== "") out[name] = range.trim();
		return out;
	};
	const facts = {
		version: typeof root.version === "string" ? root.version : null,
		enginesDsh,
		peerDependencies: pick("peerDependencies"),
		dependencies: pick("dependencies")
	};
	if (isRecord(value)) factsCache.set(value, facts);
	return facts;
}
/** Facts derived from one manifest object (pure; manifests are not mutated by planning). */
var factsCache = /* @__PURE__ */ new WeakMap();
var HOST_PACKAGE = /^@deepseek-ai\/dsh(?:-|$)/u;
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
function hostCompatibility(manifest, hostVersion) {
	const cacheKey = hostVersion === null ? "\0null" : hostVersion;
	const cached = (isRecord(manifest) ? verdictCache.get(manifest) : void 0)?.get(cacheKey);
	if (cached !== void 0) return { ...cached };
	const facts = factsOf(manifest);
	if (hostVersion === null || !isSemver(hostVersion)) return rememberVerdict(manifest, cacheKey, {
		status: "unknown",
		requirement: facts.enginesDsh,
		undeclared: facts.enginesDsh === null
	});
	if (facts.enginesDsh !== null) {
		const r = satisfiesRange(hostVersion, facts.enginesDsh, { includePrerelease: true });
		if (r === true) return rememberVerdict(manifest, cacheKey, {
			status: "compatible",
			requirement: facts.enginesDsh,
			undeclared: false
		});
		if (r === false) return rememberVerdict(manifest, cacheKey, {
			status: "incompatible",
			requirement: facts.enginesDsh,
			undeclared: false
		});
		return rememberVerdict(manifest, cacheKey, {
			status: "unknown",
			requirement: facts.enginesDsh,
			undeclared: false
		});
	}
	const declarations = [];
	for (const [name, range] of Object.entries(facts.peerDependencies)) if (HOST_PACKAGE.test(name)) declarations.push({
		range,
		kind: "peer"
	});
	for (const [name, range] of Object.entries(facts.dependencies)) if (HOST_PACKAGE.test(name)) declarations.push({
		range,
		kind: "dep"
	});
	if (declarations.length === 0) return rememberVerdict(manifest, cacheKey, {
		status: "unknown",
		requirement: null,
		undeclared: true
	});
	let unknown = false;
	for (const d of declarations) {
		const r = satisfiesRange(hostVersion, d.range, { includePrerelease: true });
		if (r === false) return rememberVerdict(manifest, cacheKey, {
			status: "incompatible",
			requirement: d.range,
			undeclared: false
		});
		if (r === null) unknown = true;
	}
	if (unknown) return rememberVerdict(manifest, cacheKey, {
		status: "unknown",
		requirement: declarations[0].range,
		undeclared: false
	});
	return rememberVerdict(manifest, cacheKey, {
		status: "compatible",
		requirement: declarations[0].range,
		undeclared: false
	});
}
/**
* Compatibility verdicts are a pure function of (manifest object, host
* version). A packument manifest is judged by resolveSpec's caller and again
* by the substitute search, so remember the verdict per manifest object.
*/
var verdictCache = /* @__PURE__ */ new WeakMap();
function rememberVerdict(manifest, key, verdict) {
	if (isRecord(manifest)) {
		let memo = verdictCache.get(manifest);
		if (memo === void 0) {
			memo = /* @__PURE__ */ new Map();
			verdictCache.set(manifest, memo);
		}
		if (memo.size < 32) memo.set(key, verdict);
	}
	return verdict;
}
/** Fetch a full npm packument (the full document, because custom `dsh` fields are only there). */
async function fetchPackument(name, registry) {
	try {
		const base = registry.replace(/\/+$/u, "");
		const res = await fetch(`${base}/${encodeURIComponent(name)}`, {
			headers: { accept: "application/json" },
			signal: AbortSignal.timeout(12e3)
		});
		if (res.status === 404) return PACKUMENT_NOT_FOUND;
		if (!res.ok) return null;
		const data = await res.json();
		return isRecord(data) ? data : null;
	} catch {
		return null;
	}
}
/** Default fetcher: npm registry over HTTPS, one request per package per run. */
function createNpmFetcher(registry = DEFAULT_REGISTRY) {
	const cache = /* @__PURE__ */ new Map();
	return (name) => {
		let hit = cache.get(name);
		if (!hit) {
			hit = fetchPackument(name, registry);
			cache.set(name, hit);
		}
		return hit;
	};
}
/** Published versions, newest first (prereleases included; only well-formed semver). */
function publishedVersions(packument) {
	return sortedPublished(packument).slice();
}
/**
* One packument is consulted repeatedly within a run (resolveSpec, then the
* substitute search). Sort it once per packument object; the memo is dropped
* when `versions` is replaced or its key count changes.
*/
var publishedMemo = /* @__PURE__ */ new WeakMap();
function sortedPublished(packument) {
	const versionMap = asRecord(asRecord(packument).versions);
	const count = Object.keys(versionMap).length;
	const memo = isRecord(packument) ? publishedMemo.get(packument) : void 0;
	if (memo !== void 0 && memo.source === versionMap && memo.count === count) return memo.list;
	const out = [];
	for (const [version, manifest] of Object.entries(versionMap)) {
		if (!isSemver(version) || !isRecord(manifest)) continue;
		out.push({
			version,
			manifest
		});
	}
	out.sort((a, b) => compareSemver(b.version, a.version));
	if (isRecord(packument)) publishedMemo.set(packument, {
		source: versionMap,
		count,
		list: out
	});
	return out;
}
var NON_REGISTRY_SPEC = /^(?:workspace:|file:|link:|portal:|git\+|git:|github:|https?:|npm:|catalog:)/iu;
/**
* A dependency spec that names a version range or dist-tag of the registry
* package with the same name. Aliases (`npm:`), git/github shorthand, URLs,
* local paths and absolute paths do not: replacing one of those with a bare
* version would change where the package comes from on restore.
* Registry specs (semver ranges, tags) never contain a path separator or `:`.
*/
function isPlainRegistrySpec(spec) {
	const s = spec.trim();
	return s !== "" && !/[:/\\]/.test(s) && !NON_REGISTRY_SPEC.test(s);
}
/**
* The version a dependency spec resolves to in the published registry, or null
* when it cannot be resolved (dist-tag missing, unsupported protocol, no match).
*/
function resolveSpec(packument, spec) {
	const s = spec.trim();
	if (s === "" || NON_REGISTRY_SPEC.test(s)) return null;
	const doc = asRecord(packument);
	const versions = asRecord(doc.versions);
	const tags = asRecord(doc["dist-tags"]);
	if (typeof tags[s] === "string" && isSemver(tags[s]) && Object.hasOwn(versions, tags[s])) return tags[s];
	if (isSemver(s)) return Object.hasOwn(versions, s) ? s : null;
	for (const { version } of sortedPublished(doc)) if (satisfiesRange(version, s) === true) return version;
	return null;
}
/** The newest published version whose manifest explicitly declares compatibility with hostVersion. */
function newestCompatible(packument, hostVersion) {
	for (const { version, manifest } of sortedPublished(packument)) if (hostCompatibility(manifest, hostVersion).status === "compatible") return version;
	return null;
}
function readInstalledManifest(profileDirectory, name) {
	try {
		const file = resolve(profileDirectory, "node_modules", ...name.split("/"), "package.json");
		if (!existsSync(file)) return null;
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}
function countActions(items) {
	const counts = {
		keep: 0,
		switch: 0,
		skip: 0,
		note: 0
	};
	for (const item of items) counts[item.action] += 1;
	return counts;
}
/**
* Advise what the backup copy of package.json should record. Pure with respect
* to the local profile: it reads installed manifests, never writes anything.
*/
async function planBackup(files, plugins, opts = {}) {
	const hostVersion = opts.hostVersion !== void 0 ? opts.hostVersion : detectHostVersion();
	const mode = "backup";
	const finish = (status, items, headline, sub) => ({
		mode,
		status,
		hostVersion: hostVersion ?? null,
		items,
		counts: countActions(items),
		headline,
		sub
	});
	if (plugins.length === 0) return finish("no_plugins", [], "还没有要备份的插件。", "备份照常进行，只带走配置文件。");
	if (hostVersion === null || !isSemver(hostVersion)) return finish("no_host", plugins.map((p) => p.version === "" ? {
		name: p.name,
		action: "keep",
		host: true,
		from: "随 DSH 提供",
		title: "跟着 DSH 走",
		reason: "这个插件由 DSH 本体提供，备份里不用记版本。"
	} : {
		name: p.name,
		action: "note",
		from: p.version,
		title: "没认出 DSH 版本",
		reason: "没法判断插件配不配这台 DSH，备份里保留原来的版本范围。"
	}), "认不出当前的 DSH 版本。", "没法判断插件适不适合，备份会照原样记下，本机安装不动。");
	const profileDirectory = opts.profileDir ?? profileRoot();
	const registry = opts.registry ?? "https://registry.npmjs.org";
	const fetcher = opts.fetcher ?? createNpmFetcher(registry);
	const items = [];
	let offline = false;
	let failedLookups = 0;
	for (const plugin of plugins) {
		if (plugin.version === "") {
			items.push({
				name: plugin.name,
				action: "keep",
				host: true,
				from: "随 DSH 提供",
				title: "跟着 DSH 走",
				reason: "这个插件由 DSH 本体提供，备份里不用记版本。"
			});
			continue;
		}
		const installed = readInstalledManifest(profileDirectory, plugin.name);
		if (installed === null) {
			items.push({
				name: plugin.name,
				action: "note",
				from: plugin.version,
				title: "没核对上",
				reason: "没读到本机安装的版本信息，备份里保留原来的版本范围。"
			});
			continue;
		}
		const installedVersion = factsOf(installed).version ?? plugin.version;
		const verdict = hostCompatibility(installed, hostVersion);
		if (verdict.status === "compatible") {
			if (!isPlainRegistrySpec(plugin.version)) {
				items.push({
					name: plugin.name,
					action: "note",
					from: installedVersion,
					title: "不是仓库版本号",
					reason: `本机装的 ${installedVersion} 适配 DSH ${hostVersion}，但依赖写的是「${plugin.version}」，不是仓库版本号；备份照原样保留，不改成确切版本。`
				});
				continue;
			}
			items.push({
				name: plugin.name,
				action: "keep",
				from: installedVersion,
				to: installedVersion,
				title: "已适配",
				reason: `${installedVersion} 适配 DSH ${hostVersion}，备份里记下这个版本。`
			});
			continue;
		}
		if (verdict.status === "unknown") {
			items.push({
				name: plugin.name,
				action: "note",
				from: installedVersion,
				title: "没说明适配范围",
				reason: "插件没写支持哪些 DSH 版本，备份里照原样记下，本机安装不动。"
			});
			continue;
		}
		const packument = await fetcher(plugin.name);
		if (packument === PACKUMENT_NOT_FOUND) {
			items.push({
				name: plugin.name,
				action: "skip",
				from: installedVersion,
				title: "仓库里找不到",
				reason: `本机的 ${installedVersion} 不适配 DSH ${hostVersion}；插件仓库里也查不到它（可能没公开或还没发布），这份备份先不带它。`
			});
			continue;
		}
		if (packument === null) {
			offline = true;
			failedLookups += 1;
			items.push({
				name: plugin.name,
				action: "note",
				from: installedVersion,
				title: "没核对上",
				reason: "连不上插件仓库，没找到能替代的版本，备份里保留原来的版本范围。"
			});
			continue;
		}
		const better = newestCompatible(packument, hostVersion);
		if (better !== null) items.push({
			name: plugin.name,
			action: "switch",
			from: installedVersion,
			to: better,
			title: "备份换记旧版本",
			reason: `本机的 ${installedVersion} 不适配 DSH ${hostVersion}；备份里改记 ${better}，它声明支持这台 DSH。本机安装不动。`
		});
		else items.push({
			name: plugin.name,
			action: "skip",
			from: installedVersion,
			title: "先不放进备份",
			reason: `本机的 ${installedVersion} 不适配 DSH ${hostVersion}，已发布的版本里也没有声明支持的，这份备份先不带它。`
		});
	}
	const counts = countActions(items);
	const total = items.length;
	const hostProvided = items.filter((item) => item.action === "keep" && item.host).length;
	const versionedKeep = counts.keep - hostProvided;
	if (offline) {
		const offlineSub = hostProvided > 0 && versionedKeep === 0 && counts.switch === 0 ? `随 DSH 提供的 ${hostProvided} 个照常备份；没核对上的照原样记下。本机安装一个都不动。` : "它们照原样记进备份；其余插件按建议处理。本机安装一个都不动。";
		return finish("offline", items, `有 ${failedLookups} 个插件没能核对，连不上插件仓库。`, offlineSub);
	}
	const carried = versionedKeep + counts.switch + counts.note;
	const onlyBackupChanges = "只改备份里记的版本。这台电脑上已经装好的插件，一个都不会动。";
	if (counts.switch > 0 || counts.skip > 0) {
		const parts = [];
		if (counts.switch > 0) parts.push(`${counts.switch} 个改记成适配 DSH ${hostVersion} 的旧版本`);
		if (counts.skip > 0) parts.push(`${counts.skip} 个这份备份先不带`);
		if (counts.note > 0) parts.push(`${counts.note} 个没法核对、照原样记下`);
		if (carried === 0) {
			if (hostProvided > 0) return finish("ok", items, `随 DSH 提供的 ${hostProvided} 个照常备份；另外 ${counts.skip} 个版本不适配，这份备份先不带。`, onlyBackupChanges);
			return finish("ok", items, `这 ${total} 个插件，这份备份都先不带。`, "等有了适配这台 DSH 的版本再备份；本机安装不动。");
		}
		return finish("ok", items, hostProvided > 0 ? `这份备份会记下 ${carried} 个插件，另有 ${hostProvided} 个随 DSH 提供；其中 ${parts.join("，")}。` : `这份备份会记下 ${carried} 个插件，其中 ${parts.join("，")}。`, onlyBackupChanges);
	}
	if (counts.note > 0) {
		if (versionedKeep === 0 && hostProvided === 0) return finish("ok", items, `这 ${counts.note} 个插件都没法替你核对。`, "备份会照原样记下它们的版本范围，本机安装不动。");
		if (versionedKeep === 0) return finish("ok", items, `随 DSH 提供的 ${hostProvided} 个不用记版本，另外 ${counts.note} 个插件没法核对。`, "没法核对的照原样记下版本范围。本机安装都不动。");
		return finish("ok", items, `${versionedKeep} 个插件确认适配 DSH ${hostVersion}${hostProvided > 0 ? `，${hostProvided} 个随 DSH 提供` : ""}，另外 ${counts.note} 个没法核对。`, `确认适配的记下现在的版本；${hostProvided > 0 ? "随 DSH 提供的不记版本；" : ""}没法核对的照原样记下。本机安装都不动。`);
	}
	if (versionedKeep === 0) return finish("ok", items, `这 ${hostProvided} 个插件都随 DSH 提供。`, "备份不用单独记它们的版本。这台电脑上已经装好的插件，一个都不会动。");
	const allFitsSub = hostProvided > 0 ? `备份会记下 ${versionedKeep} 个需要单独装的插件现在的版本；随 DSH 提供的 ${hostProvided} 个不用记。本机安装不动。` : "备份会记下它们现在的版本，换台机器也能照着装。本机安装不动。";
	return finish("ok", items, `这 ${total} 个插件都适配 DSH ${hostVersion}。`, allFitsSub);
}
/** Parse the backup's package.json and produce a restore recommendation. */
async function planRestore(backup, plugins, opts = {}) {
	const hostVersion = opts.hostVersion !== void 0 ? opts.hostVersion : detectHostVersion();
	const mode = "restore";
	const notePolicy = opts.notePolicy;
	const finish = (status, items, headline, sub) => ({
		mode,
		status,
		hostVersion: hostVersion ?? null,
		items,
		counts: countActions(items),
		headline,
		sub,
		...notePolicy !== void 0 ? { notePolicy } : {}
	});
	if (plugins.length === 0) return finish("no_plugins", [], "这份备份里没有记录插件版本。", "只恢复配置文件，不动这台电脑上的插件。");
	if (hostVersion === null || !isSemver(hostVersion)) return finish("no_host", plugins.map((p) => p.version === "" ? {
		name: p.name,
		action: "keep",
		host: true,
		from: "随 DSH 提供",
		title: "跟着 DSH 走",
		reason: "这个插件由 DSH 本体提供，不用另装。"
	} : {
		name: p.name,
		action: "note",
		from: p.version,
		title: "没认出 DSH 版本",
		reason: "没法判断插件配不配这台 DSH，照备份原样恢复。"
	}), "认不出这台 DSH 的版本。", "没法判断哪个插件版本合适，可以照原样恢复；合不合适，要等启动后才知道。");
	const registry = opts.registry ?? "https://registry.npmjs.org";
	const fetcher = opts.fetcher ?? createNpmFetcher(registry);
	const items = [];
	let offline = false;
	for (const plugin of plugins) {
		if (plugin.version === "") {
			items.push({
				name: plugin.name,
				action: "keep",
				host: true,
				from: "随 DSH 提供",
				title: "跟着 DSH 走",
				reason: "这个插件由 DSH 本体提供，不用另装。"
			});
			continue;
		}
		const packument = await fetcher(plugin.name);
		if (packument === PACKUMENT_NOT_FOUND) {
			items.push({
				name: plugin.name,
				action: "note",
				from: plugin.version,
				title: "仓库里找不到",
				reason: "插件仓库里查不到这个插件（可能没公开或还没发布）；照备份原样尝试安装。"
			});
			continue;
		}
		if (packument === null) {
			offline = true;
			items.push({
				name: plugin.name,
				action: "note",
				from: plugin.version,
				title: "没核对上",
				reason: "连不上插件仓库，没核对它配不配这台 DSH；照备份原样恢复。"
			});
			continue;
		}
		const resolved = resolveSpec(packument, plugin.version);
		if (resolved === null) {
			const unsupported = NON_REGISTRY_SPEC.test(plugin.version.trim());
			items.push({
				name: plugin.name,
				action: "note",
				from: plugin.version,
				title: unsupported ? "不是仓库版本号" : "找不到这个版本",
				reason: unsupported ? "这不是插件仓库的版本号，没法替你核对；照备份原样尝试安装。" : "仓库里没有符合备份范围的版本；照备份原样尝试安装。"
			});
			continue;
		}
		const verdict = hostCompatibility(asRecord(asRecord(asRecord(packument).versions)[resolved]), hostVersion);
		if (verdict.status === "compatible") items.push({
			name: plugin.name,
			action: "keep",
			from: resolved,
			title: "原样恢复",
			reason: `${resolved} 声明支持 DSH ${hostVersion}，保持不动。`
		});
		else if (verdict.status === "unknown") items.push({
			name: plugin.name,
			action: "note",
			from: resolved,
			title: "没说明适配范围",
			reason: "原版本没声明支持哪些 DSH 版本，照原样恢复；合不合适，要等启动后才知道。"
		});
		else {
			const better = newestCompatible(packument, hostVersion);
			if (better !== null) items.push({
				name: plugin.name,
				action: "switch",
				from: resolved,
				to: better,
				title: "换成旧版本",
				reason: `${resolved} 不适配 DSH ${hostVersion}；${better} 是声明支持它的最新版本。`
			});
			else items.push({
				name: plugin.name,
				action: "skip",
				from: resolved,
				title: "先跳过",
				reason: `${resolved} 不适配 DSH ${hostVersion}，已发布的版本里也没有声明支持的，先不装。`
			});
		}
	}
	if (offline) return finish("offline", items.map((i) => {
		if (i.action === "keep" || i.title === "仓库里找不到") return i;
		return {
			name: i.name,
			action: "note",
			from: i.from,
			title: "未核对",
			reason: "仓库没连上，这次没法确认它配不配这台 DSH；照备份原样恢复，合不合适要等启动后才知道。"
		};
	}), "现在连不上插件仓库，没法告诉你哪个版本适合这台 DSH。", "可以照原样恢复。没核对过的插件可能不适配这台 DSH，恢复后请留意启动情况；也可以等联网后再来。");
	const counts = countActions(items);
	const hostProvided = items.filter((item) => item.action === "keep" && item.host).length;
	const versionedKeep = counts.keep - hostProvided;
	const restorable = versionedKeep + counts.switch;
	if (versionedKeep + counts.switch + counts.skip + counts.note === 0) return finish("ok", items, `这 ${hostProvided} 个插件都随 DSH 提供。`, `这台电脑是 DSH ${hostVersion}。备份不用另装插件，只恢复配置文件。`);
	if (counts.keep + counts.switch + counts.skip === 0) {
		if (hostProvided > 0) return finish("ok", items, `随 DSH 提供的 ${hostProvided} 个不用另装，另外 ${counts.note} 个没法核对。`, `这台电脑是 DSH ${hostVersion}。随 DSH 带的跟着它走；没法核对的照原样尝试，合不合适要等启动后才知道。`);
		return finish("ok", items, "备份里的插件版本没法核对。", "可以照备份原样恢复；合不合适，要等启动后才知道。");
	}
	if (restorable === 0 && counts.skip > 0 && counts.note === 0) return finish("ok", items, `这份备份里的 ${counts.skip} 个插件，都还不支持这台 DSH（${hostVersion}）。`, "可以等插件更新后再试，或者升级 DSH。现在先不恢复这些插件。");
	const parts = [];
	if (restorable > 0) parts.push(`${restorable} 个插件能恢复`);
	if (counts.switch > 0) parts.push(`${counts.switch} 个会换成适配这台 DSH 的旧版本`);
	if (counts.skip > 0) parts.push(`${counts.skip} 个先跳过`);
	if (counts.note > 0) parts.push(`${counts.note} 个没法核对、照原样尝试`);
	const sub = counts.switch > 0 || counts.skip > 0 ? `这台电脑是 DSH ${hostVersion}。备份里记的原版本不会被改动；只按建议换版本或先跳过，不会在恢复前给已装插件做快照。` : counts.note > 0 ? `这台电脑是 DSH ${hostVersion}。确认适配的保持原版本；没法核对的照原样尝试。` : `这台电脑是 DSH ${hostVersion}，这些插件都不用换版本。`;
	return finish("ok", items, `${parts.join("，")}。`, sub);
}
/** Transform the backup copy's package.json. The input entries are never mutated. */
function applyBackupAdvice(files, advice) {
	return files.map((file) => {
		if (file.path !== "package.json" || !isRecord(file.json)) return file;
		const json = structuredClone(file.json);
		const deps = isRecord(json.dependencies) ? { ...json.dependencies } : void 0;
		const dsh = isRecord(json.dsh) ? { ...json.dsh } : void 0;
		const profile = dsh && isRecord(dsh.profile) ? { ...dsh.profile } : void 0;
		let bundles = profile && Array.isArray(profile.bundles) ? profile.bundles.filter((b) => typeof b === "string") : void 0;
		for (const item of advice.items) if (item.action === "skip") {
			if (deps) delete deps[item.name];
			if (bundles) bundles = bundles.filter((b) => b !== item.name);
		} else if ((item.action === "keep" || item.action === "switch") && item.to !== void 0) {
			if (deps && Object.hasOwn(deps, item.name)) deps[item.name] = item.to;
		}
		if (deps) json.dependencies = deps;
		if (dsh && profile && bundles) {
			profile.bundles = bundles;
			dsh.profile = profile;
			json.dsh = dsh;
		}
		return {
			...file,
			json
		};
	});
}
/**
* Transform the backup being restored: pin switched versions, drop skipped
* plugins. With notePolicy 'skip' the note rows are dropped the same way a
* skip row is; the other policies keep them — 'disable' turns them off after
* install instead of mangling the manifest.
*/
function applyRestoreAdvice(files, advice, notePolicy) {
	return files.map((file) => {
		if (file.path !== "package.json" || !isRecord(file.json)) return file;
		const json = structuredClone(file.json);
		const deps = isRecord(json.dependencies) ? { ...json.dependencies } : void 0;
		const dsh = isRecord(json.dsh) ? { ...json.dsh } : void 0;
		const profile = dsh && isRecord(dsh.profile) ? { ...dsh.profile } : void 0;
		let bundles = profile && Array.isArray(profile.bundles) ? profile.bundles.filter((b) => typeof b === "string") : void 0;
		for (const item of advice.items) if (item.action === "switch" && item.to !== void 0) {
			if (deps && Object.hasOwn(deps, item.name)) deps[item.name] = item.to;
		} else if (item.action === "skip" || item.action === "note" && notePolicy === "skip") {
			if (deps) delete deps[item.name];
			if (bundles) bundles = bundles.filter((b) => b !== item.name);
		}
		if (deps) json.dependencies = deps;
		if (dsh && profile && bundles) {
			profile.bundles = bundles;
			dsh.profile = profile;
			json.dsh = dsh;
		}
		return {
			...file,
			json
		};
	});
}
//#endregion
//#region src/plans.ts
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
var STALE_ERROR = "情况有变化，这张建议已经失效。正在按现在的情况重新核对，请再看一眼。";
var PlanStore = class {
	plans = /* @__PURE__ */ new Map();
	ttlMs;
	maxEntries;
	now;
	newId;
	constructor(opts = {}) {
		this.ttlMs = opts.ttlMs ?? 3e5;
		this.maxEntries = Math.max(1, opts.maxEntries ?? 16);
		this.now = opts.now ?? (() => Date.now());
		this.newId = opts.newId ?? (() => randomUUID());
	}
	prune() {
		const now = this.now();
		for (const [id, plan] of this.plans) if (plan.expiresAt <= now) this.plans.delete(id);
	}
	/** Remember one plan and return its opaque id. */
	put(input) {
		this.prune();
		while (this.plans.size >= this.maxEntries) {
			const oldest = this.plans.keys().next().value;
			if (oldest === void 0) break;
			this.plans.delete(oldest);
		}
		const createdAt = this.now();
		const plan = {
			id: this.newId(),
			mode: input.mode,
			advice: input.advice,
			fingerprint: input.fingerprint,
			...input.gistId !== void 0 ? { gistId: input.gistId } : {},
			createdAt,
			expiresAt: createdAt + this.ttlMs
		};
		this.plans.set(plan.id, plan);
		return {
			planId: plan.id,
			expiresAt: plan.expiresAt
		};
	}
	/**
	* Consume a plan. It must exist, not be expired, be for the same operation,
	* and match the inputs the operation is about to act on. Any mismatch is a
	* stale plan: nothing may be applied, and the caller re-plans.
	*/
	take(planId, mode, fingerprint) {
		this.prune();
		const plan = this.plans.get(planId);
		if (!plan || plan.mode !== mode) return {
			ok: false,
			code: "plan_stale",
			error: STALE_ERROR
		};
		if (plan.fingerprint !== fingerprint) {
			this.plans.delete(planId);
			return {
				ok: false,
				code: "plan_stale",
				error: STALE_ERROR
			};
		}
		this.plans.delete(planId);
		return {
			ok: true,
			plan
		};
	}
	get size() {
		this.prune();
		return this.plans.size;
	}
};
function sha256(text) {
	return createHash("sha256").update(text, "utf8").digest("hex");
}
/** Fingerprint of everything a backup advice depends on: host version + profile manifest. */
function backupPlanFingerprint(files, hostVersion) {
	const manifest = files.find((file) => file.path === "package.json");
	return sha256(JSON.stringify({
		mode: "backup",
		hostVersion: hostVersion ?? null,
		manifest: manifest?.json ?? null
	}));
}
/**
* Fingerprint of everything a restore advice depends on: host version, the
* exact Gist content shown, and the note policy the card was displaying —
* the user consented to that three-way choice, not just the item list.
*/
function restorePlanFingerprint(content, hostVersion, notePolicy = "disable") {
	return sha256(JSON.stringify({
		mode: "restore",
		hostVersion: hostVersion ?? null,
		notePolicy,
		content
	}));
}
//#endregion
//#region src/missing.ts
/**
* The missing-plugins list: what a restore did not bring onto this machine,
* persisted across restarts, and the one-click install-back (installMissing).
*
* Two sources feed the list:
* - `stripped` from the backup envelope: machine-local deps (link:/file:) the
*   backup half removed on the SOURCE machine (#205) — they never even tried
*   to install here.
* - install-time pruneDetail: deps the restore attempted but pnpm could not
*   install (404 / network / no compatible version), pruned so the rest of the
*   profile still boots.
*
* installMissing then retries each entry: look the package up in the registry,
* pre-check host compatibility (same advisor the restore uses), install the
* latest when it fits, else the newest explicitly compatible version. A
* package that is simply not on npm stays on the list with the reason shown.
*/
var MISSING_FILE = "missing.json";
function missingFilePath() {
	return join(configDirPath(), MISSING_FILE);
}
/** Read the persisted list; a missing or corrupt file reads as empty. */
function readMissing() {
	try {
		const parsed = JSON.parse(readFileSync(missingFilePath(), "utf8"));
		if (!Array.isArray(parsed)) return [];
		return parsed.filter((e) => {
			if (e === null || typeof e !== "object") return false;
			const r = e;
			return typeof r.name === "string" && typeof r.reason === "string";
		});
	} catch {
		return [];
	}
}
function writeMissing(entries) {
	writeFileAtomic(missingFilePath(), JSON.stringify(entries, null, 2) + "\n");
}
/** Merge new entries into the list (dedupe by name; a repeat refreshes reason). */
function mergeMissing(entries) {
	const current = readMissing();
	const byName = new Map(current.map((e) => [e.name, e]));
	for (const e of entries) {
		const hit = byName.get(e.name);
		if (hit) {
			hit.reason = e.reason;
			hit.spec = e.spec ?? hit.spec;
		} else byName.set(e.name, e);
	}
	const merged = [...byName.values()];
	writeMissing(merged);
	return merged;
}
/** Remove entries by name (installed successfully — they came back). */
function clearMissing(names) {
	const drop = new Set(names);
	const kept = readMissing().filter((e) => !drop.has(e.name));
	writeMissing(kept);
	return kept;
}
/** Collect missing entries from a restore's inputs, for doRestore to persist. */
function missingFromRestore(stripped, pruneDetail) {
	const now = (/* @__PURE__ */ new Date()).toISOString();
	const entries = [];
	const seen = /* @__PURE__ */ new Set();
	for (const s of stripped ?? []) {
		if (seen.has(s.name)) continue;
		seen.add(s.name);
		entries.push({
			name: s.name,
			spec: s.spec,
			reason: s.reason,
			since: now
		});
	}
	for (const p of pruneDetail ?? []) {
		if (seen.has(p.name)) continue;
		seen.add(p.name);
		entries.push({
			name: p.name,
			reason: p.reason,
			since: now
		});
	}
	return entries;
}
/**
* Retry every entry on the missing list (or the given subset). Each entry is
* independent: one failure never blocks the others, and the manifest is
* snapshotted before the run and restored on a hard error, so a crash leaves
* the profile exactly as it was.
*/
async function doInstallMissing(names, adviceOptions) {
	let list = readMissing();
	if (names && names.length > 0) {
		const want = new Set(names);
		list = list.filter((e) => want.has(e.name));
	}
	if (list.length === 0) return {
		ok: true,
		results: [],
		missing: [],
		summary: "没有待装回的插件。"
	};
	const root = profileRoot();
	const manifestFile = join(root, "package.json");
	let manifestSnapshot = null;
	try {
		manifestSnapshot = readFileSync(manifestFile, "utf8");
	} catch {
		return {
			ok: false,
			results: [],
			missing: list,
			summary: `无法读取 profile 的 package.json（${manifestFile}），装回未执行。`
		};
	}
	const fetcher = adviceOptions?.fetcher ?? createNpmFetcher(adviceOptions?.registry);
	const hostVersion = adviceOptions?.hostVersion !== void 0 ? adviceOptions.hostVersion : detectHostVersion();
	const results = [];
	const done = /* @__PURE__ */ new Set();
	const inManifest = (name) => {
		try {
			return typeof JSON.parse(readFileSync(manifestFile, "utf8")).dependencies?.[name] === "string";
		} catch {
			return false;
		}
	};
	try {
		for (const entry of list) {
			const packument = await fetcher(entry.name);
			if (packument === PACKUMENT_NOT_FOUND) {
				results.push({
					name: entry.name,
					installed: false,
					reason: "未发布：registry 里没有这个包（只能手动发版或拷贝源码）"
				});
				continue;
			}
			if (packument === null) {
				results.push({
					name: entry.name,
					installed: false,
					reason: "registry 暂时访问不到（网络问题），稍后可重试"
				});
				continue;
			}
			const latest = packument["dist-tags"]?.latest;
			let pick = null;
			let pickedWhy = "";
			if (latest) {
				const versions = packument["versions"];
				if ((versions ? hostCompatibility(versions[latest], hostVersion) : { status: "unknown" }).status === "compatible") {
					pick = latest;
					pickedWhy = "";
				}
			}
			if (pick === null) {
				if (hostVersion === null) {
					results.push({
						name: entry.name,
						installed: false,
						reason: "无法检测本机 DSH 版本，未敢自动装回"
					});
					continue;
				}
				pick = newestCompatible(packument, hostVersion);
				if (pick === null) {
					results.push({
						name: entry.name,
						installed: false,
						reason: "没有与本机 DSH 版本兼容的发布版"
					});
					continue;
				}
				pickedWhy = `最新版不适配本机 DSH，已选最新兼容版 ${pick}`;
			}
			const resolved = resolveSpec(packument, pick) ?? pick;
			const r = await spawnCmd("pnpm", [
				"add",
				`${entry.name}@${resolved}`,
				"--config.auto-install-peers=false",
				"--save-exact"
			], root);
			if (r.exitCode === 0 && inManifest(entry.name)) {
				done.add(entry.name);
				results.push({
					name: entry.name,
					installed: true,
					version: resolved,
					...pickedWhy ? { reason: pickedWhy } : {}
				});
			} else {
				const reason = /ERR_PNPM_NO_VERSION|404|not found/i.test(r.stderr) ? "registry 里找不到这个包（可能未发布或已下架）" : `pnpm 安装失败（${r.spawnError ?? "退出码 " + r.exitCode}）`;
				results.push({
					name: entry.name,
					installed: false,
					reason
				});
			}
		}
	} catch (e) {
		try {
			writeFileAtomic(manifestFile, manifestSnapshot);
		} catch {}
		return {
			ok: false,
			results,
			missing: list,
			summary: `装回中断（${e instanceof Error ? e.message : String(e)}），package.json 已恢复原状。`
		};
	}
	const kept = clearMissing([...done]);
	for (const r of results) if (!r.installed) r.reason = r.reason ?? "未装回";
	const okCount = done.size;
	const failCount = list.length - okCount;
	return {
		ok: true,
		results,
		missing: kept,
		summary: okCount > 0 && failCount === 0 ? `已装回 ${okCount} 个插件。重启 DSH 后生效。` : okCount > 0 ? `已装回 ${okCount} 个，仍有 ${failCount} 个装不上（见下方原因）。` : "这次没有装回任何插件（见下方原因）。"
	};
}
//#endregion
//#region src/operations.ts
/**
* High-level operations the RPC handler exposes: test connection, backup now,
* restore from a gist. These compose the config / gist / backup / restore /
* install modules and own the cross-cutting concerns (token resolution,
* gistId persistence, upload records, install-failure rollback).
*/
function adviceItemToPlugin(item) {
	const category = item.action === "keep" && item.host === true ? "host" : item.action;
	const out = {
		name: item.name,
		category,
		status: category === "host" ? "present" : category === "skip" ? "skipped" : "pending"
	};
	if (typeof item.from === "string" && item.from !== "") out.from = item.from;
	if (typeof item.to === "string" && item.to !== "") out.to = item.to;
	if (typeof item.title === "string" && item.title !== "") out.title = item.title;
	if (typeof item.reason === "string" && item.reason !== "") out.reason = item.reason;
	return out;
}
/**
* Advice the user is currently looking at. Accepting a plan executes exactly
* this advice; see src/plans.ts. Process-local by design: a restarted host has
* no card on screen to honour.
*/
var pendingPlans = new PlanStore();
function hostForPlan(adviceOptions) {
	return adviceOptions?.hostVersion !== void 0 ? adviceOptions.hostVersion : detectHostVersion();
}
/**
* Read-only backup advice plus a plan id the UI can accept later. Nothing is
* uploaded or modified here.
*/
async function planBackupNow(adviceOptions) {
	try {
		const collected = collectProfileBackup();
		const advice = await planBackup(collected.files, backupPlugins(collected.files), adviceOptions);
		const stored = pendingPlans.put({
			mode: "backup",
			advice,
			fingerprint: backupPlanFingerprint(collected.files, advice.hostVersion)
		});
		return {
			ok: true,
			advice,
			planId: stored.planId,
			expiresAt: stored.expiresAt
		};
	} catch (error) {
		return err("other", error instanceof Error ? error.message : String(error));
	}
}
/** Dependencies of the profile's manifest as it currently stands on disk. */
function readManifestDeps(profileDirectory) {
	try {
		return JSON.parse(readFileSync(resolve(profileDirectory, "package.json"), "utf8"))?.dependencies;
	} catch {
		return;
	}
}
async function doTest(cfg, host) {
	const resolved = resolveToken(cfg);
	if (!resolved) return err("no_token", "未配置 Gist token（请在下方填写，或设置环境变量 DSH_GITHUB_TOKEN）");
	const token = resolved.token;
	const r = await verifyToken(token, host);
	if (!r.ok) return r;
	if (cfg.gistId.trim() !== "") {
		let gid;
		try {
			gid = parseGistId(cfg.gistId);
		} catch (e) {
			return err("invalid_gist", e instanceof Error ? e.message : String(e));
		}
		const get = await gistHttp(token, "GET", `/gists/${gid}`, void 0, host);
		if (get.netError) return failNet(get);
		if (get.status !== 200) return classify(get.status, get.body);
	}
	return {
		ok: true,
		message: `连接正常（token 来源：${resolved.source === "env" ? "环境变量" : "已保存配置"}）`
	};
}
/**
* gistOverride: when provided (including the empty string), it is the source of
* truth for which gist to update — the UI field value, so "clear the field and
* back up" really creates a fresh gist. undefined = use cfg.gistId (scheduled
* backups, which have no UI context).
*/
async function doBackup(cfg, host, gistOverride, source = "manual", compat = false, adviceOptions, planId) {
	const resolved = resolveToken(cfg);
	if (!resolved) return err("no_token", "未配置 Gist token（请在下方填写，或设置环境变量 DSH_GITHUB_TOKEN）");
	let gid;
	try {
		gid = parseGistId(gistOverride !== void 0 ? gistOverride : cfg.gistId);
	} catch (e) {
		return err("invalid_gist", e instanceof Error ? e.message : String(e));
	}
	const token = resolved.token;
	let files;
	let containsSecrets = false;
	let strippedDeps = [];
	let strippedBundles = [];
	try {
		const collected = collectProfileBackup();
		files = collected.files;
		containsSecrets = collected.containsSecrets;
		strippedDeps = collected.strippedDeps;
		strippedBundles = collected.strippedBundles;
	} catch (e) {
		return err("other", e instanceof Error ? e.message : String(e));
	}
	let advice = null;
	if (compat) {
		if (typeof planId === "string" && planId !== "") {
			const taken = pendingPlans.take(planId, "backup", backupPlanFingerprint(files, hostForPlan(adviceOptions)));
			if (!taken.ok) return err(taken.code, taken.error);
			advice = taken.plan.advice;
			if (advice.status === "ok" || advice.status === "offline") files = applyBackupAdvice(files, advice);
		} else try {
			advice = await planBackup(files, backupPlugins(files), adviceOptions);
			if (advice.status === "ok" || advice.status === "offline") files = applyBackupAdvice(files, advice);
		} catch {
			advice = null;
		}
	}
	const strippedRecord = strippedDeps.map((d) => ({
		name: d.name,
		spec: d.spec,
		reason: "本地路径依赖（link:/file: 指向绝对路径），换机器后路径不存在",
		...strippedBundles.includes(d.name) ? { bundles: [d.name] } : {}
	}));
	const content = serializeBackup(buildBackupEnvelope(files, strippedRecord));
	const bytes = Buffer.byteLength(content);
	if (bytes > 1048576) {
		const detail = `；占用最大的是 ${largestBackupEntries(files).map((e) => `${e.path}（${(e.bytes / 1024).toFixed(1)}KB）`).join("、")}`;
		return err("too_large", `备份 ${(bytes / 1024).toFixed(0)}KB 超过 GitHub Gist 单文件 1MB 上限${detail}。GitHub 读取时会截断超过 1MB 的文件，恢复端只能拿到半份 JSON，所以这里不会上传。`);
	}
	const isNew = gid === "";
	const ref = isNew ? await createGist(token, content, host) : await updateGist(token, gid, content, host);
	if (!ref.ok) return ref;
	const newGistId = String(ref.gistId || gid);
	const gistUrl = String(ref.gistUrl || `https://gist.github.com/${newGistId}`);
	const record = {
		gistId: newGistId,
		deviceName: cfg.deviceName.trim() || deviceName(),
		uploadedAt: (/* @__PURE__ */ new Date()).toISOString(),
		status: isNew ? "new" : "update",
		bytes,
		source
	};
	writeBackupConfig({
		...cfg,
		gistId: newGistId
	});
	const stripNote = strippedDeps.length > 0 ? `；已排除 ${strippedDeps.length} 个指向本机路径的本地依赖（换机器后路径不存在，同步过去也无法安装）：${strippedDeps.map((d) => `${d.name}（${d.spec}）`).join("、")}${strippedBundles.length > 0 ? `，并同时移除了对应的 bundle 记录：${strippedBundles.join("、")}` : ""}` : "";
	const adviceNote = advice === null ? "" : `；${advice.headline}`;
	return {
		ok: true,
		gistId: newGistId,
		gistUrl,
		bytes,
		isNew,
		record,
		containsSecrets,
		strippedDeps,
		strippedBundles,
		advice,
		message: stripNote === "" && adviceNote === "" ? void 0 : `备份完成${stripNote}${adviceNote}`
	};
}
async function doRestore(cfg, host, gistInput, onProgress, compat = false, adviceOptions, planId, notePolicy = DEFAULT_NOTE_POLICY) {
	const resolved = resolveToken(cfg);
	if (!resolved) return err("no_token", "未配置 Gist token（请在下方填写，或设置环境变量 DSH_GITHUB_TOKEN）");
	let gid;
	try {
		gid = parseGistId(gistInput || cfg.gistId);
	} catch (e) {
		return err("invalid_gist", e instanceof Error ? e.message : String(e));
	}
	if (gid === "") return err("invalid_gist", "请提供要恢复的 Gist id 或 URL");
	onProgress?.({ phase: "fetch" });
	const got = await readGistBackupContent(resolved.token, gid, host);
	if (!got.ok) return got;
	onProgress?.({
		phase: "fetched",
		bytes: got.content.length
	});
	let parsed;
	try {
		parsed = JSON.parse(got.content);
	} catch {
		return err("invalid_gist", "备份文件内容不是有效 JSON");
	}
	const vErr = validateBackupStrict(parsed);
	if (vErr) return err("invalid_gist", vErr);
	const refusal = remoteRestoreRefusal(parsed);
	if (refusal) return err("restore_refused", refusal);
	onProgress?.({
		phase: "validated",
		files: Array.isArray(parsed.files) ? parsed.files.length : 0
	});
	let plugins = [];
	try {
		plugins = backupPlugins(parsed.files).map((p) => {
			const item = {
				name: p.name,
				category: "unknown",
				status: "pending"
			};
			if (p.version !== "") item.from = p.version;
			return item;
		});
	} catch {
		plugins = [];
	}
	onProgress?.({
		phase: "planned",
		plugins
	});
	let advice = null;
	if (compat) {
		if (typeof planId === "string" && planId !== "") {
			const taken = pendingPlans.take(planId, "restore", restorePlanFingerprint(got.content, hostForPlan(adviceOptions), notePolicy));
			if (!taken.ok) return err(taken.code, taken.error);
			advice = taken.plan.advice;
			if (advice.status === "ok") parsed = {
				...parsed,
				files: applyRestoreAdvice(parsed.files, advice, notePolicy)
			};
		} else try {
			advice = await planRestore(parsed, backupPlugins(parsed.files), {
				...adviceOptions,
				notePolicy
			});
			if (advice.status === "ok") parsed = {
				...parsed,
				files: applyRestoreAdvice(parsed.files, advice, notePolicy)
			};
		} catch {
			advice = null;
		}
	}
	if (advice && advice.status === "ok") {
		const byName = /* @__PURE__ */ new Map();
		for (const item of advice.items) byName.set(item.name, adviceItemToPlugin(item));
		const merged = plugins.map((p) => byName.get(p.name) ?? p);
		const listed = new Set(plugins.map((p) => p.name));
		for (const item of advice.items) if (!listed.has(item.name)) merged.push(adviceItemToPlugin(item));
		plugins = merged;
		onProgress?.({
			phase: "planned",
			plugins
		});
	}
	const result = restoreBackup(profileRoot(), parsed);
	if (!result.ok) return err("restore_failed", result.error || "恢复失败");
	const envelopeStripped = Array.isArray(parsed.stripped) ? parsed.stripped : [];
	const skipped = result.skipped ?? [];
	onProgress?.({
		phase: "written",
		restored: typeof result.restored === "number" ? result.restored : 0,
		skipped: skipped.length
	});
	const repinned = advice === null ? [] : advice.items.filter((item) => item.action === "switch" && item.to !== void 0).map((item) => item.name);
	const install = await installRestoredDeps(profileRoot(), onProgress, repinned);
	const missingNow = missingFromRestore(envelopeStripped, install.pruneDetail);
	if (missingNow.length > 0) mergeMissing(missingNow);
	if (!install.installed && install.prunedNames.length > 0 && install.installedNames.length === 0) {
		result.rollback?.();
		return err("restore_failed", `依赖全部安装失败，已回滚恢复。${install.summary}`);
	}
	const disableOutcomes = [];
	if (advice?.status === "ok" && notePolicy === "disable") {
		const noteNames = advice.items.filter((item) => item.action === "note").map((item) => item.name);
		const manifestDeps = readManifestDeps(profileRoot());
		const installed = new Set(install.installedNames);
		const pruned = new Set(install.prunedNames);
		const candidates = noteNames.filter((name) => {
			if (pruned.has(name)) return false;
			if (installed.has(name)) return true;
			return manifestDeps !== void 0 && typeof manifestDeps === "object" && Object.hasOwn(manifestDeps, name);
		});
		if (candidates.length > 0) disableOutcomes.push(...disableNotePlugins(candidates));
	}
	const warnings = unportableDeps(readManifestDeps(profileRoot()));
	const orphans = orphanBundles(profileRoot(), findDshInstallDir());
	const droppedBundles = removeBundles(profileRoot(), orphans);
	onProgress?.({
		phase: "boot",
		errors: droppedBundles.length
	});
	const missingAfterInstall = readMissing();
	const missingNote = missingAfterInstall.length > 0 ? `；另有 ${missingAfterInstall.length} 个插件没能跟着备份来到这台机器（恢复完成后可在下方「未恢复插件」一键装回）：${missingAfterInstall.map((m) => m.name).join("、")}` : "";
	const warnNote = warnings.length > 0 ? `；另有 ${warnings.length} 个依赖指向本机绝对路径，${warnings.map((w) => `${w.name}（${w.spec}）`).join("、")}——本机可用，但换机器后路径不存在，建议改为可移植的来源或在本机插件市场重装` : "";
	const bootNote = droppedBundles.length > 0 ? `；启动预检发现 ${droppedBundles.length} 个无法解析的 bundle，已从 profile 移除（保留的话下次重启会直接进恢复模式）：${droppedBundles.join("、")}` : "";
	const skipNote = skipped.length > 0 ? `；已跳过 ${skipped.length} 个只属于备份来源机器的文件：${skipped.join("、")}（run.json 记录的是那台机器上正在运行的 pnpm 进程号，写回来会让本机下次装插件报「process N is still running」）` : "";
	const disabledNames = disableOutcomes.filter((o) => o.disabledIds.length > 0).map((o) => o.name);
	const disabledNote = disabledNames.length > 0 ? `，安装但先禁用 ${disabledNames.length} 个（${disabledNames.join("、")}；确认没问题后在插件页启用）` : "";
	const fallbackNotes = disableOutcomes.filter((o) => o.disabledIds.length === 0 && o.removedBundle).map((o) => `${o.name}：${o.reason ?? "未能写禁用开关，已改为不随启动加载"}`);
	const skippedDisableNotes = disableOutcomes.filter((o) => o.disabledIds.length === 0 && !o.removedBundle).map((o) => `${o.name}：${o.reason ?? "未改动"}`);
	const disableDetail = [...fallbackNotes, ...skippedDisableNotes].length > 0 ? `；${[...fallbackNotes, ...skippedDisableNotes].join("；")}` : "";
	const adviceNote = advice === null ? "" : advice.status === "ok" ? advice.counts.switch + advice.counts.skip > 0 || disabledNames.length > 0 ? `已按你确认的建议处理了 ${advice.counts.switch + advice.counts.skip + disabledNames.length} 个插件（换版本 ${advice.counts.switch} 个，跳过 ${advice.counts.skip} 个${disabledNote}）。` : "插件版本不用换也不用跳过，按备份原样恢复。" : "这次没有按建议改动插件，备份按原样恢复。";
	return {
		ok: true,
		restored: result.restored,
		mergedManifest: result.mergedManifest,
		sessionLocalSkipped: skipped,
		installOk: install.installed,
		installedNames: install.installedNames,
		prunedNames: install.prunedNames,
		unportableDepsWarnings: warnings,
		bootErrors: droppedBundles,
		installStderr: install.stderrTail ?? [],
		missing: missingAfterInstall,
		advice,
		notePolicy,
		disabledPlugins: disabledNames,
		disableOutcomes,
		message: `已恢复 ${result.restored} 个文件到 profile「${activeProfile()}」${result.mergedManifest ? "（package.json 已合并，未覆盖现有插件）" : ""}。${install.summary}${adviceNote}${disableDetail}${skipNote}${warnNote}${bootNote}${missingNote}。重启 DSH 后生效。`
	};
}
/**
* Read a Gist backup and work out what restoring it onto this DSH would mean,
* without writing anything. Same gates as doRestore (token, parse, strict
* validation, remote .npmrc refusal) so the advice is never given for a backup
* that could not be restored anyway.
*/
async function planRestoreFromGist(cfg, host, gistInput, adviceOptions, notePolicy = DEFAULT_NOTE_POLICY) {
	const resolved = resolveToken(cfg);
	if (!resolved) return err("no_token", "未配置 Gist token（请在下方填写，或设置环境变量 DSH_GITHUB_TOKEN）");
	let gid;
	try {
		gid = parseGistId(gistInput || cfg.gistId);
	} catch (e) {
		return err("invalid_gist", e instanceof Error ? e.message : String(e));
	}
	if (gid === "") return err("invalid_gist", "请提供要恢复的 Gist id 或 URL");
	const got = await readGistBackupContent(resolved.token, gid, host);
	if (!got.ok) return got;
	let parsed;
	try {
		parsed = JSON.parse(got.content);
	} catch {
		return err("invalid_gist", "备份文件内容不是有效 JSON");
	}
	const vErr = validateBackupStrict(parsed);
	if (vErr) return err("invalid_gist", vErr);
	const refusal = remoteRestoreRefusal(parsed);
	if (refusal) return err("restore_refused", refusal);
	const advice = await planRestore(parsed, backupPlugins(parsed.files), {
		...adviceOptions,
		notePolicy
	});
	const stored = pendingPlans.put({
		mode: "restore",
		advice,
		fingerprint: restorePlanFingerprint(got.content, advice.hostVersion, notePolicy),
		gistId: gid
	});
	return {
		ok: true,
		gistId: gid,
		advice,
		planId: stored.planId,
		expiresAt: stored.expiresAt
	};
}
//#endregion
//#region src/rpc.ts
/**
* Minimal HTTP plumbing for the webServer RPC route.
*/
function sendJson(response, status, value) {
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"cache-control": "no-store"
	});
	response.end(JSON.stringify(value));
}
function sameOrigin(request) {
	const origin = request.headers?.["origin"] ?? request.headers?.["Origin"];
	if (origin === void 0) return true;
	const value = Array.isArray(origin) ? origin[0] : origin;
	if (value === "") return true;
	try {
		const u = new URL(value);
		return [
			"localhost",
			"127.0.0.1",
			"::1"
		].includes(u.hostname) || u.hostname.startsWith("127.");
	} catch {
		return false;
	}
}
async function readJsonBody(request) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		request.on("data", (c) => chunks.push(c));
		request.on("end", () => {
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
			} catch (e) {
				reject(e);
			}
		});
		request.on("error", reject);
	});
}
//#endregion
//#region src/storage.ts
/**
* Upload-record persistence via the official storage stack
* (@deepseek-ai/dsh-storage-domain over the json backend mounted by dsh-base).
*
* Upload history is operational data — machine-generated, append-only — so it
* does NOT belong in the plugin Config (method 1: scope.update restarts the
* whole plugin per write) nor in a hand-rolled file when the host already
* provides a schema-validated, crash-safe KV store. Sensitive settings stay in
* config.json; only these non-sensitive history records live here.
*
* Falls back to the legacy config.json `uploads` array when the storageDomain
* service is unavailable (a host without dsh-base's storage layer).
*/
var uploadRecordSchema = z$1.object({
	gistId: z$1.string(),
	deviceName: z$1.string(),
	uploadedAt: z$1.string(),
	status: z$1.union([
		z$1.literal("new"),
		z$1.literal("update"),
		z$1.literal("failed")
	]),
	bytes: z$1.number(),
	error: z$1.string().optional(),
	source: z$1.string().optional()
});
var uploadDomainSpec = defineDomain({
	name: "gist_autosync",
	version: 1,
	invalidRecords: "backup-and-skip",
	tables: { uploads: domainTable(uploadRecordSchema) }
});
/**
* Open the upload domain through ctx.storageDomain and adapt it to a small
* store interface. Returns null when the service is unavailable, so callers
* can fall back to the legacy config.json path.
*/
async function openUploadStore(ctx) {
	const facility = ctx.get("storageDomain");
	if (facility === void 0) return null;
	const domain = await facility.open(uploadDomainSpec);
	const table = domain.table("uploads");
	return {
		async put(record) {
			const parsed = uploadRecordSchema.safeParse(record);
			if (!parsed.success) {
				const detail = parsed.error.issues.map((i) => `${i.path.length > 0 ? i.path.join(".") : "record"}: ${i.message}`).join("; ");
				console.error(`[gist-autosync] refusing to store upload record: ${detail}`);
				throw new Error(`upload record failed schema validation: ${detail}`);
			}
			const key = `${record.uploadedAt}-${randomBytes(4).toString("hex")}`;
			await table.put(key, record);
			const keys = [...table.keys()].sort();
			const excess = keys.length - 20;
			for (let i = 0; i < excess; i++) await table.delete(keys[i]);
		},
		list() {
			return [...table.entries()].map(([, v]) => v).sort((a, b) => a.uploadedAt < b.uploadedAt ? 1 : -1);
		},
		async clear() {
			for (const key of table.keys()) await table.delete(key);
		},
		async close() {
			await domain.close();
		}
	};
}
/**
* One-shot migration: move legacy config.json uploads into the domain, then
* strip the MOVED rows from config.json. Rows that fail the domain's schema
* check are left in place (kept[] below) instead of being deleted, so a single
* bad row can never become data loss. Mostly idempotent — moved rows do not
* come back, but kept rows are retried on every boot until they are fixed or
* removed by hand.
*/
async function migrateLegacyUploads(store) {
	const cfg = readBackupConfig();
	const legacy = Array.isArray(cfg.uploads) ? cfg.uploads : [];
	if (legacy.length === 0) return 0;
	let moved = 0;
	const kept = [];
	for (const u of legacy) {
		if (!u || typeof u.gistId !== "string") continue;
		try {
			await store.put({
				gistId: u.gistId,
				deviceName: u.deviceName || "",
				uploadedAt: u.uploadedAt || u.updatedAt || u.createdAt || (/* @__PURE__ */ new Date()).toISOString(),
				status: u.status === "new" ? "new" : "update",
				bytes: typeof u.bytes === "number" ? u.bytes : 0,
				source: u.source
			});
			moved++;
		} catch (e) {
			kept.push(u);
			console.error(`[gist-autosync] could not migrate legacy upload ${u.gistId}: ` + (e instanceof Error ? e.message : String(e)));
		}
	}
	writeBackupConfig({
		...cfg,
		uploads: kept
	});
	return moved;
}
//#endregion
//#region src/index.ts
/**
* dsh-market-gist-autosync — 把当前 DSH profile 的配置定时备份到 GitHub Gist。
*
* Host 半（Cordis 插件入口）。业务逻辑按职责拆分到同目录模块：
*   config.ts      配置、路径、常量、token 解析、调度间隔
*   gist.ts        GitHub Gist HTTP 与 create/update/read
*   backup.ts      profile 文件收集、备份 envelope、严格校验（对齐 dshmarket）
*   restore.ts     合并 manifest、原子写回、文件回滚
*   install.ts     恢复后 pnpm install（含逐插件进度回调）
*   operations.ts  test/backup/restore 高层编排
*   rpc.ts         HTTP 工具（sendJson/sameOrigin/readJsonBody）
*
* 本文件只做 Cordis 接线：inject、Config schema、apply（定时调度 + RPC 路由）。
*/
var name = "dsh-market-gist-autosync";
function pluginVersion() {
	try {
		const pkg = createRequire(import.meta.url)("../package.json");
		return typeof pkg.version === "string" ? pkg.version : "unknown";
	} catch {
		return "unknown";
	}
}
var VERSION = pluginVersion();
var inject = ["webServer"];
var Config = z.object({ gistApiHost: z.string().default("api.github.com") });
var RESTORE_STAGES = [
	{
		key: "fetch",
		label: "读取备份"
	},
	{
		key: "validate",
		label: "格式校验"
	},
	{
		key: "write",
		label: "写入文件"
	},
	{
		key: "probe",
		label: "依赖比对"
	},
	{
		key: "install",
		label: "安装依赖"
	},
	{
		key: "boot",
		label: "启动自检"
	}
];
function fmtBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes < 0) return "—";
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
function resetRestoreProgress() {
	const now = Date.now();
	const stages = RESTORE_STAGES.map((s) => ({
		...s,
		status: "pending",
		detail: "",
		ms: null
	}));
	stages[0].status = "running";
	return {
		active: true,
		done: false,
		success: null,
		startedAt: now,
		updatedAt: now,
		seq: 0,
		stages,
		starts: RESTORE_STAGES.map(() => now),
		counters: null,
		plugins: [],
		lines: [],
		stderr: [],
		summary: null
	};
}
var restoreProgress = {
	active: false,
	done: true,
	success: null,
	startedAt: 0,
	updatedAt: 0,
	seq: 0,
	stages: RESTORE_STAGES.map((s) => ({
		...s,
		status: "pending",
		detail: "",
		ms: null
	})),
	starts: RESTORE_STAGES.map(() => 0),
	counters: null,
	plugins: [],
	lines: [],
	stderr: [],
	summary: null
};
/** Shallow copy, so a poll cannot observe an object the restore is mutating. */
function restoreStateSnapshot() {
	return {
		...restoreProgress,
		stages: restoreProgress.stages.map((s) => ({ ...s })),
		starts: [...restoreProgress.starts],
		counters: restoreProgress.counters ? { ...restoreProgress.counters } : null,
		plugins: restoreProgress.plugins.map((p) => ({ ...p })),
		lines: [...restoreProgress.lines],
		stderr: [...restoreProgress.stderr],
		summary: restoreProgress.summary ? { ...restoreProgress.summary } : null
	};
}
function pushLine(state, line) {
	if (state.lines.length < 400) state.lines.push(line);
}
/** Close everything before `index` and make that stage the running one. */
function advanceTo(state, index) {
	const now = Date.now();
	for (let i = 0; i < index; i++) {
		const stage = state.stages[i];
		if (stage.status === "pending" || stage.status === "running") {
			stage.status = "ok";
			stage.ms = now - state.starts[i];
		}
	}
	const next = state.stages[index];
	if (next && next.status === "pending") {
		next.status = "running";
		state.starts[index] = now;
	}
}
function applyRestoreProgress(p) {
	const state = restoreProgress;
	state.updatedAt = Date.now();
	state.seq += 1;
	switch (p.phase) {
		case "planned":
			state.plugins = p.plugins.map((item) => ({ ...item }));
			return;
		case "fetch":
			pushLine(state, "正在下载备份…");
			return;
		case "fetched":
			advanceTo(state, 1);
			state.stages[0].detail = fmtBytes(p.bytes);
			pushLine(state, `已下载 ${fmtBytes(p.bytes)}`);
			return;
		case "validated":
			advanceTo(state, 2);
			state.stages[1].detail = `${p.files} 个文件`;
			pushLine(state, `格式校验通过（${p.files} 个文件）`);
			return;
		case "written":
			advanceTo(state, 3);
			state.stages[2].detail = `${p.restored} 个文件${p.skipped > 0 ? `，跳过 ${p.skipped}` : ""}`;
			pushLine(state, `已写入 ${p.restored} 个文件${p.skipped > 0 ? `（跳过 ${p.skipped} 个本机记录）` : ""}`);
			return;
		case "probe": {
			advanceTo(state, 4);
			state.stages[3].detail = p.missing.length > 0 ? `需装 ${p.missing.length} 个` : "均已安装";
			pushLine(state, p.missing.length > 0 ? `需安装 ${p.missing.length} 个插件：${p.missing.join("、")}` : "依赖均已安装");
			const missing = new Set(p.missing);
			for (const item of state.plugins) if (item.category === "skip") item.status = "skipped";
			else if (item.category === "host") item.status = "present";
			else item.status = missing.has(item.name) ? "pending" : "present";
			return;
		}
		case "install-all":
			advanceTo(state, 4);
			state.counters = null;
			for (const item of state.plugins) if (item.status === "pending") item.status = "running";
			pushLine(state, "正在安装依赖…");
			return;
		case "install-count":
			state.counters = {
				resolved: p.resolved,
				reused: p.reused,
				added: p.added
			};
			return;
		case "install-one":
			state.counters = null;
			state.stages[4].detail = `${p.index}/${p.total}`;
			pushLine(state, `正在安装 ${p.name}（${p.index}/${p.total}）…`);
			for (const item of state.plugins) if (item.name === p.name) item.status = "running";
			return;
		case "done-one":
			for (const item of state.plugins) if (item.name === p.name) item.status = p.ok ? "ok" : "failed";
			pushLine(state, `${p.name} ${p.ok ? "✓ 安装成功" : "✗ 安装失败"}`);
			return;
		case "boot": {
			advanceTo(state, 5);
			const boot = state.stages[5];
			boot.status = "ok";
			boot.ms = Date.now() - state.starts[5];
			boot.detail = p.errors > 0 ? `移除 ${p.errors} 个` : "通过";
			pushLine(state, p.errors > 0 ? `启动预检：移除 ${p.errors} 个无法解析的 bundle` : "启动预检通过");
			return;
		}
		default: return;
	}
}
/** Seal the state after doRestore settles, success or failure. */
function finishRestoreProgress(result, startedAt) {
	const state = restoreProgress;
	const now = Date.now();
	const ok = result.ok === true;
	state.active = false;
	state.done = true;
	state.success = ok;
	state.updatedAt = now;
	state.seq += 1;
	let failedIndex = -1;
	if (!ok) {
		const running = state.stages.findIndex((stage) => stage.status === "running");
		if (running >= 0) failedIndex = running;
		else {
			for (let i = state.stages.length - 1; i >= 0; i -= 1) if (state.stages[i].ms !== null) {
				failedIndex = i;
				break;
			}
			if (failedIndex < 0) failedIndex = 0;
		}
	}
	for (let i = 0; i < state.stages.length; i++) {
		if (i === failedIndex) continue;
		const stage = state.stages[i];
		if (stage.status === "running") {
			stage.status = "ok";
			stage.ms = Math.max(0, now - state.starts[i]);
		}
	}
	if (!ok) {
		const failed = state.stages[failedIndex];
		failed.status = "fail";
		failed.ms = Math.max(0, now - state.starts[failedIndex]);
		const reason = typeof result.error === "string" ? result.error : "恢复失败";
		failed.detail = reason.length > 40 ? `${reason.slice(0, 40)}…` : reason;
		state.lines.push(`恢复失败：${reason}`);
	}
	const installedSet = new Set(Array.isArray(result.installedNames) ? result.installedNames.filter((name) => typeof name === "string") : []);
	const prunedSet = new Set(Array.isArray(result.prunedNames) ? result.prunedNames.filter((name) => typeof name === "string") : []);
	const disabledSet = new Set(Array.isArray(result.disabledPlugins) ? result.disabledPlugins.filter((name) => typeof name === "string") : []);
	for (const item of state.plugins) {
		if (item.category === "skip") {
			item.status = "skipped";
			continue;
		}
		if (item.category === "host") {
			item.status = "present";
			continue;
		}
		if (disabledSet.has(item.name)) {
			item.status = "disabled";
			continue;
		}
		if (installedSet.has(item.name)) {
			item.status = "ok";
			continue;
		}
		if (prunedSet.has(item.name)) {
			item.status = "failed";
			continue;
		}
		if (ok) {
			if (result.installOk === false) {
				if (item.status === "running") item.status = "failed";
				else if (item.status === "pending" || item.status === "unknown") item.status = "unreached";
			} else if (item.status === "pending" || item.status === "running" || item.status === "unknown") item.status = "present";
		} else if (item.status === "running") item.status = "failed";
		else if (item.status === "pending" && result.installOk === false) item.status = "failed";
		else if (item.status === "pending" || item.status === "unknown") item.status = "unreached";
	}
	state.summary = {
		ok,
		files: typeof result.restored === "number" ? result.restored : 0,
		installed: Array.isArray(result.installedNames) ? result.installedNames.length : 0,
		skipped: Array.isArray(result.sessionLocalSkipped) ? result.sessionLocalSkipped.length : 0,
		disabled: Array.isArray(result.disabledPlugins) ? result.disabledPlugins.length : 0,
		durationMs: now - startedAt,
		message: typeof result.message === "string" ? result.message : typeof result.error === "string" ? result.error : ""
	};
	state.stderr = Array.isArray(result.installStderr) ? result.installStderr.filter((line) => typeof line === "string") : [];
}
/**
* Backup mutex. A backup collects the live profile and PATCHes a single gist:
* two concurrent backups race the same file, and a "create fresh gist" run
* racing a scheduled "update" run can spawn a second orphan gist whose id
* then overwrites the real one in config.json. Scheduled runs SKIP (log +
* skip this tick); manual runs are rejected so the UI can surface the clash.
*/
var backupInFlight = false;
async function apply(ctx, rawConfig) {
	const apiHost = rawConfig?.gistApiHost ?? "api.github.com";
	initProfileContext(ctx);
	let interval;
	/** ETA (epoch ms) of the next scheduled backup, null when the timer is off. */
	let nextRunAt = null;
	const STORAGE_OPEN_RETRY_MS = 250;
	const STORAGE_OPEN_TIMEOUT_MS = 15e3;
	const openStoreWhenReady = async () => {
		const deadline = Date.now() + STORAGE_OPEN_TIMEOUT_MS;
		for (;;) {
			if (ctx.get("storageDomain") === void 0) {
				if (Date.now() >= deadline) {
					console.error("[gist-autosync] storage domain service never appeared, falling back to config.json");
					return null;
				}
				await new Promise((resolve) => setTimeout(resolve, STORAGE_OPEN_RETRY_MS));
				continue;
			}
			try {
				const store = await openUploadStore(ctx);
				if (store) {
					if (await migrateLegacyUploads(store) > 0) ctx.logger?.info?.("migrated legacy upload record(s) into the storage domain");
					return store;
				}
				return null;
			} catch (e) {
				console.error("[gist-autosync] storage domain open failed, falling back to config.json: " + (e instanceof Error ? e.message : String(e)));
				return null;
			}
		}
	};
	const storePromise = openStoreWhenReady();
	/**
	* Upload records, MERGED from both stores.
	*
	* The domain is the destination, but config.json rows written by an earlier
	* layout (or by a boot that lost the provisioning race before this fix) are
	* still real history and must not disappear from the UI. Merge by
	* (gistId, uploadedAt) and keep the newest MAX_UPLOAD_RECORDS.
	*/
	const listUploads = async () => {
		const legacy = (readBackupConfig().uploads || []).filter((u) => typeof u?.gistId === "string");
		const store = await storePromise;
		if (!store) return legacy;
		const seen = /* @__PURE__ */ new Set();
		const merged = [];
		for (const u of [...store.list(), ...legacy]) {
			const key = u.gistId + "|" + u.uploadedAt;
			if (seen.has(key)) continue;
			seen.add(key);
			merged.push(u);
		}
		merged.sort((a, b) => a.uploadedAt < b.uploadedAt ? 1 : -1);
		return merged.slice(0, 20);
	};
	/** Persist the record doBackup produced (store when available, else legacy). */
	const recordUpload = async (record) => {
		const store = await storePromise;
		if (store) await store.put(record);
		else {
			const cfg = readBackupConfig();
			writeBackupConfig({
				...cfg,
				uploads: [record, ...cfg.uploads || []].slice(0, 20)
			});
		}
	};
	/**
	* doBackup + record persistence, shared by the timer and the RPC.
	*
	* Mutex: only one backup at a time. Scheduled runs that collide are
	* skipped (returning a no-op Result with code 'backup_in_progress'); manual
	* runs that collide are rejected the same way so the UI can toast it.
	*
	* Failure recording: when doBackup returns !ok, we persist a 'failed' record
	* so the broken backup chain is visible in the upload-history UI instead of
	* only in a console.error nobody reads. The gistId on a failure is the
	* configured one (or '-' when none is saved yet) — the attempt never reached
	* GitHub, so there is no real id to record.
	*/
	const runBackup = async (gistOverride, source = "manual", compat = false, planId) => {
		if (backupInFlight) return err("backup_in_progress", "已有备份操作正在进行，请稍后再试");
		backupInFlight = true;
		try {
			const cfg = readBackupConfig();
			const r = await doBackup(cfg, apiHost, gistOverride, source, compat, void 0, planId);
			if (r.ok && r.record) {
				try {
					await recordUpload(r.record);
				} catch (e) {
					console.error(`[gist-autosync] failed to record upload: ${e instanceof Error ? e.message : String(e)}`);
				}
				return r;
			}
			if (!r.ok) {
				const failed = {
					gistId: (gistOverride ?? cfg.gistId).trim() || "-",
					deviceName: cfg.deviceName.trim() || deviceName(),
					uploadedAt: (/* @__PURE__ */ new Date()).toISOString(),
					status: "failed",
					bytes: 0,
					source,
					error: r.error
				};
				try {
					await recordUpload(failed);
				} catch (e) {
					console.error(`[gist-autosync] failed to record failed upload: ${e instanceof Error ? e.message : String(e)}`);
				}
			}
			return r;
		} finally {
			backupInFlight = false;
		}
	};
	/** Wipe upload history (domain store when available, else legacy file). */
	const clearUploads = async () => {
		const store = await storePromise;
		if (store) await store.clear();
		else writeBackupConfig({
			...readBackupConfig(),
			uploads: []
		});
	};
	const schedule = (cfg) => {
		if (interval) {
			clearInterval(interval);
			interval = void 0;
		}
		nextRunAt = null;
		if (cfg.scheduleEnabled) {
			const ms = scheduleIntervalMs(cfg);
			nextRunAt = Date.now() + ms;
			interval = setInterval(() => {
				nextRunAt = Date.now() + ms;
				runBackup(void 0, "scheduled", true).then((r) => {
					if (!r.ok) console.error(`[gist-autosync] scheduled backup failed: ${r.error}`);
				}).catch((e) => console.error(`[gist-autosync] scheduled backup error: ${e instanceof Error ? e.message : String(e)}`));
			}, ms);
			interval.unref?.();
		}
	};
	ctx.effect(() => {
		const stop = () => {
			if (interval) {
				clearInterval(interval);
				interval = void 0;
			}
			storePromise.then((store) => store?.close()).catch(() => {});
		};
		schedule(readBackupConfig());
		return stop;
	});
	ctx.effect(() => ctx.webServer.register({
		kind: "exact",
		path: "/dsh-market-gist-autosync/rpc",
		handler: async (request, response) => {
			if (request.method !== "POST") {
				response.writeHead(405, { allow: "POST" });
				response.end();
				return;
			}
			if (!sameOrigin(request)) return sendJson(response, 403, { error: "untrusted origin" });
			try {
				const body = await readJsonBody(request);
				const action = body.action;
				if (action === "getConfig") {
					const envToken = typeof process.env["DSH_GITHUB_TOKEN"] === "string" && process.env["DSH_GITHUB_TOKEN"].trim() !== "";
					sendJson(response, 200, {
						ok: true,
						config: {
							...readBackupConfig(),
							uploads: await listUploads()
						},
						deviceNameDetected: deviceName(),
						activeProfile: activeProfile(),
						envTokenSet: envToken,
						version: VERSION,
						nextRunAt,
						missing: readMissing()
					});
				} else if (action === "saveConfig") {
					const incoming = body.config || {};
					const cfg = {
						...readBackupConfig(),
						...incoming
					};
					cfg.scheduleEnabled = Boolean(cfg.scheduleEnabled);
					cfg.scheduleIntervalValue = Math.max(1, Number(cfg.scheduleIntervalValue) || 24);
					cfg.scheduleIntervalUnit = cfg.scheduleIntervalUnit === "minute" ? "minute" : "hour";
					writeBackupConfig(cfg);
					schedule(cfg);
					sendJson(response, 200, {
						ok: true,
						config: cfg
					});
				} else if (action === "previewBackup") try {
					sendJson(response, 200, {
						ok: true,
						limitBytes: GIST_MAX_BYTES,
						preview: previewProfileBackup()
					});
				} catch (error) {
					sendJson(response, 200, err("other", error.message));
				}
				else if (action === "testConnection") {
					const testConfig = readBackupConfig();
					if (typeof body.token === "string") testConfig.gistToken = body.token;
					sendJson(response, 200, await doTest(testConfig, apiHost));
				} else if (action === "backupNow") sendJson(response, 200, await runBackup(typeof body.gist === "string" ? body.gist : void 0, "manual", body.compat === true, typeof body.planId === "string" ? body.planId : void 0));
				else if (action === "planBackup") try {
					sendJson(response, 200, await planBackupNow());
				} catch (error) {
					sendJson(response, 200, err("other", error.message));
				}
				else if (action === "planRestore") {
					const notePolicy = isNotePolicy(body.notePolicy) ? body.notePolicy : DEFAULT_NOTE_POLICY;
					try {
						sendJson(response, 200, await planRestoreFromGist(readBackupConfig(), apiHost, typeof body.gist === "string" ? body.gist : "", void 0, notePolicy));
					} catch (error) {
						sendJson(response, 200, err("other", error.message));
					}
				} else if (action === "restore") {
					if (restoreProgress.active) sendJson(response, 409, {
						ok: false,
						code: "restore_in_progress",
						error: "已有恢复操作正在进行，请等待其完成后再试"
					});
					else {
						const gistInput = typeof body.gist === "string" ? body.gist : "";
						const startedAt = Date.now();
						restoreProgress = resetRestoreProgress();
						let result;
						try {
							result = await doRestore(readBackupConfig(), apiHost, gistInput, applyRestoreProgress, body.compat === true, void 0, typeof body.planId === "string" ? body.planId : void 0, isNotePolicy(body.notePolicy) ? body.notePolicy : DEFAULT_NOTE_POLICY);
						} catch (error) {
							result = err("other", error.message);
						}
						finishRestoreProgress(result, startedAt);
						sendJson(response, 200, {
							...result,
							progress: restoreStateSnapshot(),
							progressLines: restoreProgress.lines
						});
					}
				} else if (action === "restoreProgress") sendJson(response, 200, {
					ok: true,
					...restoreStateSnapshot()
				});
				else if (action === "listUploads") sendJson(response, 200, {
					ok: true,
					uploads: await listUploads(),
					nextRunAt
				});
				else if (action === "clearUploads") {
					await clearUploads();
					sendJson(response, 200, { ok: true });
				} else if (action === "installMissing") try {
					sendJson(response, 200, await doInstallMissing(Array.isArray(body.names) ? body.names.filter((n) => typeof n === "string") : void 0));
				} catch (error) {
					sendJson(response, 200, err("other", error.message));
				}
				else if (action === "clearMissing") {
					const names = Array.isArray(body.names) ? body.names.filter((n) => typeof n === "string") : [];
					sendJson(response, 200, {
						ok: true,
						missing: clearMissing(names.length > 0 ? names : readMissing().map((m) => m.name))
					});
				} else sendJson(response, 400, {
					ok: false,
					code: "invalid_action",
					error: "invalid action"
				});
			} catch (e) {
				sendJson(response, 400, {
					ok: false,
					code: "other",
					error: e instanceof Error ? e.message : String(e)
				});
			}
		}
	}));
}
//#endregion
export { Config, DEFAULT_NOTE_POLICY, DEFAULT_REGISTRY, INBOX_BUNDLES, PACKUMENT_NOT_FOUND, PlanStore, SESSION_LOCAL_RECORD, activeProfile, analyzeBundles, apply, applyBackupAdvice, applyRestoreAdvice, backupFileTier, backupPlanFingerprint, buildBackupEnvelope, bundleRowIds, clearMissing, collectProfileBackup, createNpmFetcher, detectHostVersion, disableNotePlugins, doInstallMissing, entryText, findDshInstallDir, hostCompatibility, initProfileContext, inject, installRestoredDeps, isNotePolicy, isNpmrcPath, largestBackupEntries, manifestFacts, mergeManifests, mergeMissing, migrateLegacyUploads, missingFilePath, missingFromRestore, name, newestCompatible, openUploadStore, orphanBundles, pendingPlans, planBackup, planBackupNow, planRestore, planRestoreFromGist, previewProfileBackup, publishedVersions, readMissing, remoteRestoreRefusal, removeBundles, resolvePackageDir, resolveSpec, restoreBackup, restorePlanFingerprint, serializeBackup, stripMachineLocalDeps, unportableDeps, uploadDomainSpec, validateBackupStrict, writeMissing };
