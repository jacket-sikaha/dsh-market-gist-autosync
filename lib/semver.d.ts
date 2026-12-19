/**
 * Minimal semver subset (parse, compare, range matcher) shared with dsh-market.
 * Copied from dsh-market/src/check.ts so the advisor judges plugin manifests with
 * the same rules the market and the DSH loader use. Keep in sync on upgrades.
 */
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
export declare function expandPartialComparator(part: string, includePrerelease: boolean): string[];
/** Compare two semver strings: negative | zero | positive (prerelease < release of same base). */
/** Whether a string is a well-formed semver `compareSemver` can order. */
export declare function isSemver(value: string): boolean;
export declare function compareSemver(a: string, b: string): number;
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
export declare function satisfiesRange(version: string, range: string, options?: {
    includePrerelease?: boolean;
}): boolean | null;
