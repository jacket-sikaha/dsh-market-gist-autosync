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
/** What a restore does with plugins the advisor could not vouch for. */
export type NotePolicy = "skip" | "disable" | "enable";
/** The conservative default: install, but leave it off. */
export declare const DEFAULT_NOTE_POLICY: NotePolicy;
export declare function isNotePolicy(value: unknown): value is NotePolicy;
interface YamlApi {
    isMap: (value: unknown) => boolean;
    isScalar: (value: unknown) => boolean;
    isSeq: (value: unknown) => boolean;
    parseDocument: (text: string, options?: Record<string, unknown>) => {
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
/** Row ids an installed bundle's patch inserts, mirroring declaredRows. */
export declare function bundleRowIds(packageDir: string, opts?: DisableOptions): {
    ids: {
        rowId: string;
        moduleName: string;
    }[];
    error: string | null;
};
/**
 * Disable the named note plugins in the restored profile. Every name resolves
 * independently; one failure never blocks the others. A package whose row id
 * cannot be determined falls back to removing its bundle row (the dependency
 * stays installed, and the boot loader is spared a row it cannot compose).
 */
export declare function disableNotePlugins(names: string[], opts?: DisableOptions): DisableOutcome[];
export {};
