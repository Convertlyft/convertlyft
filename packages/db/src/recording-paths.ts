/**
 * Q51 — PAGES TO MASK / SKIP IN RECORDINGS: the pattern rules, in one place
 * for the Settings section (browser), the connect route and the MCP tool.
 *
 * NO IMPORTS, on purpose: the dashboard imports this file directly, and the
 * package barrel would put `pg` in the browser bundle.
 *
 * THE SYNTAX IS THE TAG'S, NOT A NEW ONE. `packages/tracker/src/tracker.ts`
 * (CVL-357, `globToRe` / `cfgPatterns`) reads `tracker_config.mask_paths` and
 * `tracker_config.skip_paths` like this:
 *
 *   - each entry is a string; `*` matches any run of characters (slashes too);
 *     everything else is literal and case-sensitive; the match is the WHOLE
 *     string (anchored both ends);
 *   - skip_paths is tested against `location.pathname`: a match stops the tag
 *     on that page entirely;
 *   - mask_paths is tested against the path (plus a `#/` hash route): a match
 *     reports the PATTERN instead of the address, in events and recordings;
 *   - only the first 50 entries of each list are read.
 *
 * `patternToRegExp` below is that function, character for character, and
 * `recording-paths.test.ts` holds the two to the same answers.
 */

export type RecordingPathKind = 'mask_paths' | 'skip_paths';
export const RECORDING_PATH_KINDS: readonly RecordingPathKind[] = ['mask_paths', 'skip_paths'];

/**
 * Q102 (owner, 3 Nov): a Shopify install's skip rules from the start — the theme's customer account pages, also
 * under a language prefix (/ar/account/orders). Shopify's newer customer accounts are served by Shopify on its own
 * host, where the theme and our tag never load, so nothing there is recorded to skip. The owner can change these
 * in Settings like any other rule. ponytail: `*` spans slashes, so /pages/x/account is skipped too; harmless.
 */
export const SHOPIFY_ACCOUNT_SKIP: readonly string[] = ['/account', '/account/*', '/*/account', '/*/account/*'];

/** The tag reads only the first 50 of each list (tracker.ts `v.slice(0, 50)`). */
export const MAX_PATTERNS = 50;
/** Long enough for any real path; short enough that the baked tag stays small. */
export const MAX_PATTERN_LENGTH = 300;

/** tracker.ts `globToRe`, unchanged: `*` is any run of characters, the rest is literal. */
export function patternToRegExp(g: string): RegExp | null {
  try {
    return new RegExp('^' + g.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
  } catch {
    return null;
  }
}

export function pathMatches(pattern: string, path: string): boolean {
  return patternToRegExp(pattern)?.test(path) ?? false;
}

export type PatternCheck = { ok: true; patterns: string[] } | { ok: false; error: string };

/**
 * One list, as typed: trimmed, blanks and repeats dropped, then refused with a
 * plain sentence if any pattern could never match what the tag tests it against.
 */
export function checkPatterns(value: unknown, kind: RecordingPathKind): PatternCheck {
  if (value === undefined || value === null) return { ok: true, patterns: [] };
  if (!Array.isArray(value)) return { ok: false, error: 'Send a list of page paths, like ["/account/*"].' };
  const patterns: string[] = [];
  for (const raw of value) {
    if (typeof raw !== 'string') return { ok: false, error: 'Each pattern must be text, like /account/*.' };
    const p = raw.trim();
    if (p === '' || patterns.includes(p)) continue;
    const refused = refusePattern(p, kind);
    if (refused) return { ok: false, error: refused };
    patterns.push(p);
  }
  if (patterns.length > MAX_PATTERNS) {
    return { ok: false, error: `At most ${MAX_PATTERNS} patterns in each list. The tag reads only the first ${MAX_PATTERNS}.` };
  }
  return { ok: true, patterns };
}

function refusePattern(p: string, kind: RecordingPathKind): string | null {
  if (p.length > MAX_PATTERN_LENGTH) return `“${p.slice(0, 40)}…” is longer than ${MAX_PATTERN_LENGTH} characters.`;
  if (!p.startsWith('/')) return `“${p}” must start with /. It is matched against the page's path, like /account/*.`;
  if (/\s/.test(p)) return `“${p}” has a space in it. Page paths never do. Use * for any run of characters.`;
  if (p.includes('?')) return `“${p}” has a ?. Only the path is matched, never the part after ?.`;
  if (p.includes('#') && (kind === 'skip_paths' || !p.includes('#/'))) {
    return kind === 'skip_paths'
      ? `“${p}” has a #. Skipping looks only at the path, so the part after # never matches.`
      : `“${p}” has a # that is not a #/ route. Only #/ routes are matched after the path.`;
  }
  return null;
}

export interface PatternMatches {
  pattern: string;
  /** How many of the known pages it matches. */
  count: number;
  /** Up to `limit` of them, most visited first (the order `known` came in). */
  examples: string[];
}

/** Which of the known pages each pattern matches. `known` should be most visited first. */
export function matchPreview(patterns: readonly string[], known: readonly string[], limit = 5): PatternMatches[] {
  return patterns.map((pattern) => {
    const re = patternToRegExp(pattern);
    const hits = re ? known.filter((path) => re.test(path)) : [];
    return { pattern, count: hits.length, examples: hits.slice(0, limit) };
  });
}

/** The server's copy of a workspace's skip / mask rules (CVL-462 part B): ingest enforces them too, so a
 *  tag that sent anyway (a stale or edited copy) never stores a skipped page or an unmasked address. */
export interface PathRules {
  /** A skipped page: store nothing from it. */
  skip(path: string): boolean;
  /** The address to store: the matching pattern itself on a masked page, else the path unchanged. */
  mask(path: string): string;
}

/**
 * The rules from `tracker_config`, read as the tag reads them (the first 50 strings of each list, the tag's
 * glob), matched with `globMatches` (linear; same answers as `patternToRegExp`). Null when there are none, so a
 * site without rules costs ingest nothing at all. Compiled lists are cached per distinct pair of lists.
 */
export function pathRulesFrom(config: unknown): PathRules | null {
  const cfg = (config && typeof config === 'object' ? config : {}) as Record<string, unknown>;
  if (cfg.skip_paths == null && cfg.mask_paths == null) return null;
  // Compiled once per distinct pair of lists, not per event: ingest calls this on every event (measured: ~11 µs
  // uncached for 5 patterns, ~150 µs for 50+50). ponytail: a whole-map clear at 1,000 entries, an LRU if
  // ever needed — there is one entry per site that has rules.
  const key = JSON.stringify([cfg.skip_paths ?? null, cfg.mask_paths ?? null]);
  const hit = RULES_CACHE.get(key);
  if (hit !== undefined) return hit;
  if (RULES_CACHE.size >= 1000) RULES_CACHE.clear();
  const rules = compileRules(cfg);
  RULES_CACHE.set(key, rules);
  return rules;
}

const RULES_CACHE = new Map<string, PathRules | null>();

/** The longest path the server tests; a real path is far shorter, and the matcher's cost is bounded by it. */
export const MAX_TESTED_PATH = 1024;

/**
 * `patternToRegExp(pattern).test(s)`, answered in LINEAR time (CVL-462 review). The regex form backtracks
 * catastrophically on a non-matching path with several `*`: seconds per event on the shared ingest, from any
 * visitor, since the public key is in every page. Same answers: `*` is any run, the rest literal, whole string.
 */
export function globMatches(pattern: string, s: string): boolean {
  const parts = pattern.split('*');
  if (parts.length === 1) return s === pattern;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (s.length < first.length + last.length || !s.startsWith(first) || !s.endsWith(last)) return false;
  let at = first.length;
  const end = s.length - last.length;
  for (let i = 1; i < parts.length - 1; i++) {
    const part = parts[i]!;
    if (part === '') continue;
    const found = s.indexOf(part, at);
    if (found < 0 || found + part.length > end) return false;
    at = found + part.length;
  }
  return true;
}

function compileRules(cfg: Record<string, unknown>): PathRules | null {
  const list = (key: RecordingPathKind) =>
    (Array.isArray(cfg[key]) ? (cfg[key] as unknown[]).slice(0, MAX_PATTERNS) : []).filter((raw): raw is string => typeof raw === 'string');
  const skips = list('skip_paths');
  const masks = list('mask_paths');
  if (skips.length === 0 && masks.length === 0) return null;
  // A path longer than any real one is cut before matching, so a forged megabyte path costs what 1 KB does.
  const cut = (path: string) => (path.length > MAX_TESTED_PATH ? path.slice(0, MAX_TESTED_PATH) : path);
  return {
    skip: (path) => { const p = cut(path); return skips.some((g) => globMatches(g, p)); },
    mask: (path) => { const p = cut(path); return masks.find((g) => globMatches(g, p)) ?? path; },
  };
}
