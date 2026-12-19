/**
 * Minimal semver subset (parse, compare, range matcher) shared with dsh-market.
 * Copied from dsh-market/src/check.ts so the advisor judges plugin manifests with
 * the same rules the market and the DSH loader use. Keep in sync on upgrades.
 */

// --- semver helpers (small subset sufficient for peer range checks) ---

interface Semver {
  major: number
  minor: number
  patch: number
  pre: string[]
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/**
 * Parsed versions are immutable and repeat heavily inside one planning run
 * (every published manifest is checked against the same host version, every
 * comparator against the same published version). Memoise them in a bounded
 * cache so the regex runs once per distinct string instead of once per use.
 */
const PARSE_CACHE_LIMIT = 8192
const parseCache = new Map<string, Semver | null>()

function parseSemver(value: string): Semver | null {
  const cached = parseCache.get(value)
  if (cached !== undefined) return cached
  const m = SEMVER_RE.exec(value.trim())
  const parsed: Semver | null = m === null
    ? null
    : {
        major: Number(m[1]),
        minor: Number(m[2]),
        patch: Number(m[3]),
        pre: m[4] === undefined ? [] : m[4].split('.'),
      }
  if (parseCache.size >= PARSE_CACHE_LIMIT) parseCache.clear()
  parseCache.set(value, parsed)
  return parsed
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
export function expandPartialComparator(part: string, includePrerelease: boolean): string[] {
  const m = /^(\^|~|>=|<=|>|<)(\d+)(?:\.(\d+))?$/u.exec(part.trim())
  if (m === null) return [part]
  const op = m[1]
  const major = Number(m[2])
  const minor = m[3] === undefined ? null : Number(m[3])
  // node-semver lowers a desugared floor to `-0` under includePrerelease, so
  // `>=0.3` admits `0.3.0-rc.1` there. Ceilings always carry `-0`.
  const z = includePrerelease ? '-0' : ''
  const floor = `${String(major)}.${String(minor ?? 0)}.0`
  const nextLine = minor === null ? `${String(major + 1)}.0.0` : `${String(major)}.${String(minor + 1)}.0`
  switch (op) {
    case '>=':
      return [`>=${floor}${z}`]
    case '>':
      return [`>=${nextLine}${z}`]
    case '<':
      return [`<${exclusiveUpperBound(floor)}`]
    case '<=':
      return [`<${exclusiveUpperBound(nextLine)}`]
    case '~':
      return [`>=${floor}${z}`, `<${exclusiveUpperBound(nextLine)}`]
    default: {
      // `^`: the next major, except inside 0.x where the minor is breaking.
      const ceiling = major > 0 || minor === null ? `${String(major + 1)}.0.0` : `0.${String(minor + 1)}.0`
      return [`>=${floor}${z}`, `<${exclusiveUpperBound(ceiling)}`]
    }
  }
}

function comparePre(a: string[], b: string[]): number {
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i += 1) {
    const x = a[i]
    const y = b[i]
    if (x === undefined) return y === undefined ? 0 : -1 // a has fewer parts → a < b
    if (y === undefined) return 1
    if (x === y) continue
    const xn = /^\d+$/.test(x)
    const yn = /^\d+$/.test(y)
    if (xn && yn) return Number(x) - Number(y) || 0
    if (xn) return -1 // numeric identifiers sort before alphanumeric
    if (yn) return 1
    return x < y ? -1 : 1
  }
  return 0
}

/** Compare two semver strings: negative | zero | positive (prerelease < release of same base). */
/** Whether a string is a well-formed semver `compareSemver` can order. */
export function isSemver(value: string): boolean {
  return parseSemver(value) !== null
}

export function compareSemver(a: string, b: string): number {
  const av = parseSemver(a)
  const bv = parseSemver(b)
  if (av === null || bv === null) return a < b ? -1 : a > b ? 1 : 0
  return compareParsed(av, bv)
}

/** Order two already-parsed versions; negative when a < b. */
function compareParsed(av: Semver, bv: Semver): number {
  if (av.major !== bv.major) return av.major - bv.major || 0
  if (av.minor !== bv.minor) return av.minor - bv.minor || 0
  if (av.patch !== bv.patch) return av.patch - bv.patch || 0
  if (av.pre.length === 0 && bv.pre.length === 0) return 0
  if (av.pre.length === 0) return 1 // release > prerelease
  if (bv.pre.length === 0) return -1
  return comparePre(av.pre, bv.pre)
}

function gte(a: Semver, b: Semver): boolean {
  return compareParsed(a, b) >= 0
}

/** String form of a parsed Semver (the boundary objects carry no prerelease). */
function semverStr(v: Semver): string {
  return `${v.major}.${v.minor}.${v.patch}${v.pre.length > 0 ? `-${v.pre.join('.')}` : ''}`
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
function exclusiveUpperBound(release: string): string {
  return `${release}-0`
}

const VERDICT_CACHE_LIMIT = 16384
const verdictCache = new Map<string, boolean | null>()
const workspaceSemver = /workspace:([\^~*]|>=|>|<=|<)?((\d+|[xX*])(\.(\d+|[xX*])){0,2})?/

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
export function satisfiesRange(
  version: string,
  range: string,
  options: { includePrerelease?: boolean } = {},
): boolean | null {
  // A range verdict is a pure function of (version, range, flag). Registry
  // manifests repeat the same handful of ranges across every published
  // version, so remember answers in a bounded cache.
  const cacheKey = `${options.includePrerelease === true ? '1' : '0'}\u0000${version}\u0000${range}`
  const cached = verdictCache.get(cacheKey)
  if (cached !== undefined) return cached
  const answer = evaluateRange(version, range, options)
  if (verdictCache.size >= VERDICT_CACHE_LIMIT) verdictCache.clear()
  verdictCache.set(cacheKey, answer)
  return answer
}

function evaluateRange(
  version: string,
  range: string,
  options: { includePrerelease?: boolean },
): boolean | null {
  const v = parseSemver(version)
  if (v === null) return null
  const versionHasPre = v.pre.length > 0

  // Mirror pnpm's peer-dependency publish transform. Unlike ordinary
  // dependency specs, a workspace token may sit inside a larger peer range.
  // Operator-only (or bare) tokens receive the linked sibling's version;
  // explicit versions only lose the protocol prefix. Unsupported alias/path
  // forms become an unknown range below rather than a definite mismatch.
  let normalizedRange = range
  if (range.includes('workspace:')) {
    const match = workspaceSemver.exec(range)
    if (match === null) {
      normalizedRange = range.replace('workspace:', '')
    } else if (match[2] !== undefined) {
      normalizedRange = range.replace('workspace:', '')
    } else {
      const operator = match[1] === '*' ? '' : (match[1] ?? '')
      normalizedRange = range.replace(workspaceSemver, `${operator}${semverStr(v)}`)
    }
  }

  /** Evaluate one comparator against the already-parsed version. */
  const single = (op: string, tv: Semver): boolean | null => {
    const major = tv.major
    const minor = tv.minor
    const patch = tv.patch
    switch (op) {
      case '':
        return compareParsed(v, tv) === 0
      case '>=':
        return gte(v, tv)
      case '<=':
        return gte(tv, v)
      case '>':
        return compareParsed(v, tv) > 0
      case '<':
        return compareParsed(v, tv) < 0
      case '^': {
        // npm caret semantics: >= given, strictly < the next breaking bump.
        const bound = major > 0
          ? `${major + 1}.0.0`
          : minor > 0
            ? `0.${minor + 1}.0`
            : `0.0.${patch + 1}`
        return gte(v, tv) && compareSemver(exclusiveUpperBound(bound), version) > 0
      }
      case '~': {
        // npm tilde semantics: >= given, strictly < the next minor.
        return gte(v, tv) && compareSemver(exclusiveUpperBound(`${major}.${minor + 1}.0`), version) > 0
      }
      default:
        return null
    }
  }

  /** Parse one comparator part into op + parsed target; null when unknown. */
  const comparator = (part: string): { op: string; target: string; tv: Semver } | null => {
    const p = part.trim()
    if (p === '' || p === '*' || p === 'x' || p === 'X') return { op: '', target: '', tv: v }
    const m = /^(\^|~|>=|<=|>|<|=)?(.*)$/.exec(p)
    if (m === null) return null
    const op = m[1] === '=' ? '' : (m[1] ?? '')
    const target = (m[2] ?? '').trim()
    // Enforce this function's documented unknown-range contract before the
    // prerelease admission gate. Otherwise an unknown protocol such as
    // `workspace:^` or `catalog:default` is misreported as a definite false
    // whenever the resolved version happens to carry a prerelease tag.
    const tv = parseSemver(target)
    if (tv === null) return null
    return { op, target, tv }
  }

  /** Evaluate ONE comparator set (a `||` alternative) as a conjunction. */
  const evaluateSet = (set: string): boolean | null => {
    const includePre = options.includePrerelease === true
    // Parse each comparator once; an unknown operator or target makes the
    // whole set unknown before the prerelease admission gate runs.
    const parsed: { op: string; target: string; tv: Semver }[] = []
    for (const raw of set.trim().split(/\s+/)) {
      if (raw === '') continue
      for (const part of expandPartialComparator(raw, includePre)) {
        const c = comparator(part)
        if (c === null) return null
        parsed.push(c)
      }
    }
    if (parsed.length === 0) return true
    if (versionHasPre && !includePre) {
      // npm gate (set-level): a prerelease version is admitted only when a
      // comparator pins the same base tuple with a prerelease tag of its own.
      if (!admitsPrerelease(parsed, v)) return false
    }
    for (const part of parsed) if (single(part.op, part.tv) !== true) return false
    return true
  }

  if (normalizedRange.includes('||')) {
    const outcomes = normalizedRange.split('||').map(part => evaluateSet(part))
    if (outcomes.some(out => out === true)) return true
    if (outcomes.some(out => out === null)) return null
    return false
  }
  return evaluateSet(normalizedRange)
}

/** Set-level prerelease admission gate (npm rule). */
function admitsPrerelease(parsed: { target: string; tv: Semver }[], v: Semver): boolean {
  for (const part of parsed) {
    const tv = part.tv
    if (part.target !== '' && tv.pre.length > 0
      && v.major === tv.major && v.minor === tv.minor && v.patch === tv.patch) return true
  }
  return false
}
