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

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileAtomic, profileRoot } from "./config";
import { findDshInstallDir, removeBundles, resolvePackageDir } from "./analyze";

/** What a restore does with plugins the advisor could not vouch for. */
export type NotePolicy = "skip" | "disable" | "enable";

/** The conservative default: install, but leave it off. */
export const DEFAULT_NOTE_POLICY: NotePolicy = "disable";

export function isNotePolicy(value: unknown): value is NotePolicy {
  return value === "skip" || value === "disable" || value === "enable";
}

/** dsh-plugin-manager's PROTECTED_PLUGINS: disabling one would break the UI that must fix it. */
const PROTECTED_PLUGINS = new Set([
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
  "@deepseek-ai/dsh-hmr",
]);

interface YamlApi {
  isMap: (value: unknown) => boolean;
  isScalar: (value: unknown) => boolean;
  isSeq: (value: unknown) => boolean;
  parseDocument: (
    text: string,
    options?: Record<string, unknown>,
  ) => {
    errors: unknown[];
    warnings: unknown[];
    contents: unknown;
    getIn: (path: (number | string | null)[]) => unknown;
    setIn: (path: (number | string)[], value: unknown) => void;
    add: (value: unknown) => void;
    toString: () => string;
  };
}

export interface DisableOptions {
  /** Directory whose cordis.patch.yml is edited (tests). */
  profileDir?: string;
  /** Pre-resolved yaml module (tests). */
  yaml?: YamlApi;
  /** Extra require anchors for the yaml module, before the defaults. */
  yamlAnchors?: string[];
}

export interface DisableOutcome {
  name: string;
  /** Row ids whose disabled:true rows were written. */
  disabledIds: string[];
  /** Dropped from dsh.profile.bundles, dependency kept. */
  removedBundle: boolean;
  /** Human-readable reason when neither happened. */
  reason?: string;
}

/** Loader patch entry, the subset applyPatches below needs. */
interface PatchOptions {
  id?: string;
  insert?: EntryOptions[];
  [key: string]: unknown;
}

interface EntryOptions {
  id?: string;
  name?: string;
  group?: boolean | null;
  config?: unknown;
  disabled?: boolean | null;
  [key: string]: unknown;
}

function loadYaml(opts: DisableOptions): YamlApi | null {
  if (opts.yaml) return opts.yaml;
  const profileDir = opts.profileDir ?? profileRoot();
  const anchors = [
    ...(opts.yamlAnchors ?? []),
    join(profileDir, "package.json"),
  ];
  const dshInstallDir = findDshInstallDir();
  if (dshInstallDir !== null) anchors.push(join(dshInstallDir, "package.json"));
  anchors.push(fileURLToPath(import.meta.url));
  anchors.push(join(process.cwd(), "package.json"));
  for (const anchor of anchors) {
    try {
      return createRequire(resolve(anchor))("yaml") as YamlApi;
    } catch {
      continue;
    }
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
function parseEntryYaml(
  yaml: YamlApi,
  text: string,
): { value?: unknown; error: string | null } {
  let document: ReturnType<YamlApi["parseDocument"]>;
  try {
    document = yaml.parseDocument(text, {
      schema: "core",
      customTags: [
        {
          tag: "tag:yaml.org,2002:js",
          resolve: (source: string) => ({ __jsExpr: source }),
        },
      ],
    });
  } catch (error) {
    return { error: String(error) };
  }
  const error = document.errors[0] ?? document.warnings[0];
  if (error !== undefined) return { value: undefined, error: String(error) };
  return { value: document.contents === null ? undefined : yamlToJs(document), error: null };
}

function yamlToJs(document: ReturnType<YamlApi["parseDocument"]>): unknown {
  // The document API in the versions DSH ships exposes toJS(); keep a
  // defensive fallback because this code also runs in tests with injected
  // mocks.
  const withJs = document as unknown as { toJS?: () => unknown };
  if (typeof withJs.toJS === "function") return withJs.toJS();
  return document.contents;
}

/** First line of an error, capped: yaml errors quote the offending source line. */
function firstLine(text: string): string {
  const line = text.split(/\r?\n/, 1)[0] ?? "";
  return line.length > 160 ? `${line.slice(0, 160)}\u2026` : line;
}

/** applyPatches over an empty root, the subset the include dialect uses here. */
function composeInserts(patches: PatchOptions[]): EntryOptions[] {
  const data: EntryOptions[] = [];
  const entries = new Map<string, EntryOptions>();
  const mount = (list: EntryOptions[]): void => {
    for (const options of list) {
      if (options.id) {
        entries.set(options.id, options);
      }
      if (options.group === true && Array.isArray(options.config)) {
        mount(options.config as EntryOptions[]);
      }
    }
  };
  for (const patch of patches) {
    if (patch.insert === undefined) continue;
    const clone = structuredClone(patch.insert);
    data.push(...clone);
    mount(clone);
  }
  // Group rows are containers, not plugin rows (declaredRows flattens them).
  const flatten = (rows: EntryOptions[]): EntryOptions[] =>
    rows.flatMap((row) => [
      row,
      ...(row.group === true && Array.isArray(row.config)
        ? flatten(row.config as EntryOptions[])
        : []),
    ]);
  return flatten(data);
}

/** Row ids an installed bundle's patch inserts, mirroring declaredRows. */
export function bundleRowIds(
  packageDir: string,
  opts: DisableOptions = {},
): { ids: { rowId: string; moduleName: string }[]; error: string | null } {
  const yaml = loadYaml(opts);
  if (yaml === null) return { ids: [], error: "yaml module not resolvable" };
  let manifest: { dsh?: { bundle?: { patch?: unknown } } };
  try {
    manifest = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8"));
  } catch (error) {
    return { ids: [], error: `unreadable manifest: ${String(error)}` };
  }
  const declared = manifest?.dsh?.bundle?.patch;
  const declaredList =
    typeof declared === "string"
      ? [declared]
      : Array.isArray(declared) && declared.every((item) => typeof item === "string")
        ? (declared as string[])
        : [];
  if (declaredList.length === 0) {
    return { ids: [], error: "no dsh.bundle.patch declaration" };
  }
  const patches: PatchOptions[] = [];
  const packageRoot = resolve(packageDir);
  for (const relative of declaredList) {
    // dsh.bundle.patch names a file inside the installed package. Refuse
    // absolute paths and `..` escapes so a package cannot make this read
    // files outside its own directory.
    const target = resolve(packageRoot, relative);
    if (
      isAbsolute(relative) ||
      (target !== packageRoot && !target.startsWith(packageRoot + sep))
    ) {
      return { ids: [], error: `patch ${relative} is outside the package` };
    }
    let text: string;
    try {
      text = readFileSync(target, "utf8");
    } catch (error) {
      return { ids: [], error: `patch ${relative} unreadable: ${String(error)}` };
    }
    const parsed = parseEntryYaml(yaml, text);
    if (parsed.error !== null) {
      return { ids: [], error: `patch ${relative}: ${firstLine(parsed.error)}` };
    }
    if (!Array.isArray(parsed.value)) {
      return { ids: [], error: `patch ${relative} is not a top-level array` };
    }
    if (parsed.value.some((item) => item === null || typeof item !== "object" || Array.isArray(item))) {
      return { ids: [], error: `patch ${relative} entry is not a mapping` };
    }
    patches.push(...(parsed.value as PatchOptions[]));
  }
  const rows = composeInserts(patches.filter((patch) => patch.insert !== undefined));
  return {
    ids: rows
      .filter(
        (row): row is { id: string; name: string } =>
          typeof row.id === "string" && typeof row.name === "string" && row.group !== true,
      )
      .map((row) => ({ rowId: row.id, moduleName: row.name })),
    error: null,
  };
}

/** The profile's user patch layer, official name. */
function patchPath(profileDir: string): string {
  return join(profileDir, "cordis.patch.yml");
}

/**
 * Write disabled:true switch rows for the given ids, preserving comments and
 * every other key. Official writePluginEnabled may DELETE a pure switch row
 * whose value is implied by the bundle layers; keeping the row and setting the
 * literal value is composition-equivalent for the loader and safer to write.
 */
function writeDisabledRows(
  yaml: YamlApi,
  profileDir: string,
  rows: { rowId: string; moduleName: string }[],
): { error: string | null } {
  const filename = patchPath(profileDir);
  let text: string;
  try {
    text = readFileSync(filename, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      return { error: String(error) };
    }
    text = "[]\n";
  }
  let document: ReturnType<YamlApi["parseDocument"]>;
  try {
    document = yaml.parseDocument(text, {
      customTags: [
        { tag: "tag:yaml.org,2002:js", resolve: (value: string) => value },
      ],
    });
  } catch (error) {
    return { error: String(error) };
  }
  if (document.errors.length > 0) return { error: String(document.errors[0]) };
  if (!yaml.isSeq(document.contents)) {
    return { error: "profile patch must be a YAML sequence" };
  }
  const items = (document.contents as unknown as { items: unknown[] }).items;
  // Same target lookup as the host's writePluginEnabled: the LAST row that
  // has this id, no `insert` key, and either no name or the module name. An
  // existing switch row (disabled:false, or no disabled key) is flipped in
  // place; a second row for the same id is never appended.
  const findLast = (id: string, moduleName: string): number => {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const rawItem: unknown = items[index];
      if (!yaml.isMap(rawItem)) continue;
      if ((rawItem as { has: (key: string) => boolean }).has("insert")) continue;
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
      document.add({ id: row.rowId, disabled: true });
      continue;
    }
    if (document.getIn([index, "disabled"]) !== true) {
      document.setIn([index, "disabled"], true);
    }
  }
  const output = String(document);
  const check = yaml.parseDocument(output, {
    customTags: [
      { tag: "tag:yaml.org,2002:js", resolve: (value: string) => value },
    ],
  });
  if (check.errors.length > 0 || !yaml.isSeq(check.contents)) {
    return { error: "written patch failed validation" };
  }
  const checked = (check.contents as unknown as { items: unknown[] }).items;
  if (!checked.every((item) => yaml.isMap(item))) {
    return { error: "written patch failed validation: a row is not a mapping" };
  }
  writeFileAtomic(filename, output);
  return { error: null };
}

/**
 * Disable the named note plugins in the restored profile. Every name resolves
 * independently; one failure never blocks the others. A package whose row id
 * cannot be determined falls back to removing its bundle row (the dependency
 * stays installed, and the boot loader is spared a row it cannot compose).
 */
export function disableNotePlugins(
  names: string[],
  opts: DisableOptions = {},
): DisableOutcome[] {
  const profileDir = opts.profileDir ?? profileRoot();
  const yaml = loadYaml(opts);
  return names.map((name) => {
    const outcome: DisableOutcome = { name, disabledIds: [], removedBundle: false };
    if (yaml === null) {
      const removed = removeBundles(profileDir, [name]);
      outcome.removedBundle = removed.length > 0;
      outcome.reason = "找不到可用的 yaml 模块，没法写禁用开关";
      return outcome;
    }
    // Resolution mirrors the boot loader: dsh installation first, then the
    // profile's own node_modules (pnpm workspace hoisting included). A direct
    // node_modules/<name> probe alone would miss linked/hoisted layouts.
    const dshInstallDir = findDshInstallDir();
    const anchors = [
      ...(dshInstallDir !== null ? [join(dshInstallDir, "package.json")] : []),
      join(profileDir, "package.json"),
    ];
    let manifestDir: string | null | undefined = undefined;
    for (const anchor of anchors) {
      const directory = resolvePackageDir(anchor, name);
      if (typeof directory === "string") {
        manifestDir = directory;
        break;
      }
      if (directory === undefined) manifestDir = undefined;
    }
    if (manifestDir == null) {
      // Same fallback as the other failure branches: without the package we
      // cannot know its row ids, so the bundle stops loading at boot while
      // the dependency stays installed.
      const removed = removeBundles(profileDir, [name]);
      outcome.removedBundle = removed.length > 0;
      outcome.reason = "安装后找不到包目录，已改为不随启动加载";
      return outcome;
    }
    const rows = bundleRowIds(manifestDir, opts);
    if (rows.error !== null) {
      const removed = removeBundles(profileDir, [name]);
      outcome.removedBundle = removed.length > 0;
      outcome.reason = `读不出插件的启用行（${rows.error}），已改为不随启动加载`;
      return outcome;
    }
    if (rows.ids.length === 0) {
      const removed = removeBundles(profileDir, [name]);
      outcome.removedBundle = removed.length > 0;
      outcome.reason = "包里没有声明可禁用的插件行，已改为不随启动加载";
      return outcome;
    }
    if (rows.ids.some((row) => PROTECTED_PLUGINS.has(row.moduleName))) {
      outcome.reason = "这个包包含管理 DSH 本体的插件，保持不动";
      return outcome;
    }
    const written = writeDisabledRows(yaml, profileDir, rows.ids);
    if (written.error !== null) {
      const removed = removeBundles(profileDir, [name]);
      outcome.removedBundle = removed.length > 0;
      outcome.reason = `写禁用开关失败（${written.error}），已改为不随启动加载`;
      return outcome;
    }
    outcome.disabledIds = rows.ids.map((row) => row.rowId);
    return outcome;
  });
}
