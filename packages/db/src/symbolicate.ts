/**
 * Server-side source-map symbolication (docs/STORAGE.md slice 3; Errors room
 * epic §14 "Stacks with source", Task 17).
 *
 * Moved out of `.archive/web/lib/symbolicate.ts`. The tracker ships minified
 * {file,line,col} frames + a release tag; the client cannot resolve them.
 * Given the source map uploaded for that release/file, this resolves each
 * minified frame back to original {source, line, column, name} — plus, when
 * the map carries `sourcesContent`, the ±5 original lines around it.
 * Self-contained base64-VLQ decoder — no dependency.
 */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX: Record<string, number> = {};
for (let i = 0; i < B64.length; i++) B64_INDEX[B64[i]!] = i;

/** Decode a base64-VLQ segment string into signed integers. */
function decodeVlq(segment: string): number[] {
  const out: number[] = [];
  let shift = 0;
  let value = 0;
  for (const ch of segment) {
    const digit = B64_INDEX[ch];
    if (digit === undefined) return out;
    const cont = digit & 32;
    value += (digit & 31) << shift;
    if (cont) {
      shift += 5;
    } else {
      const negate = value & 1;
      value >>= 1;
      out.push(negate ? -value : value);
      value = 0;
      shift = 0;
    }
  }
  return out;
}

export interface ParsedMap {
  sources: string[];
  names: string[];
  sourceRoot: string;
  /** Parallel to `sources`, when the map carries it (`null` for a source with none). */
  sourcesContent: Array<string | null>;
  /** Per generated line (0-based): sorted segments [genCol, srcIdx, srcLine, srcCol, nameIdx]. */
  lines: Array<Array<[number, number, number, number, number]>>;
}

interface RawMap {
  version?: number;
  sources?: string[];
  names?: string[];
  mappings?: string;
  sourceRoot?: string;
  sourcesContent?: Array<string | null>;
  sections?: Array<{ offset?: { line?: number; column?: number }; map?: Record<string, unknown> }>;
}

/** Parse a single (non-indexed) v3 map: the original decoder, unchanged. */
function parseMappingsMap(m: RawMap): ParsedMap | null {
  if (typeof m.mappings !== 'string') return null;
  const lines: ParsedMap['lines'] = [];
  let srcIdx = 0, srcLine = 0, srcCol = 0, nameIdx = 0; // cumulative across the whole map
  for (const lineStr of m.mappings.split(';')) {
    const segs: Array<[number, number, number, number, number]> = [];
    let genCol = 0; // resets each generated line
    for (const segStr of lineStr.split(',')) {
      if (!segStr) continue;
      const f = decodeVlq(segStr);
      if (f.length === 0) continue;
      genCol += f[0]!;
      if (f.length >= 4) {
        srcIdx += f[1]!;
        srcLine += f[2]!;
        srcCol += f[3]!;
        if (f.length >= 5) nameIdx += f[4]!;
        segs.push([genCol, srcIdx, srcLine, srcCol, f.length >= 5 ? nameIdx : -1]);
      }
    }
    segs.sort((a, b) => a[0] - b[0]);
    lines.push(segs);
  }
  return {
    sources: m.sources || [],
    names: m.names || [],
    sourceRoot: m.sourceRoot || '',
    sourcesContent: m.sourcesContent || [],
    lines,
  };
}

/**
 * Merge an index map's sections into one lookup. Each section's nested map is
 * parsed on its own terms (sources/names/lines all locally indexed) and then
 * folded in: its lines land at `offset.line + <local line>`, its sources and
 * names are appended and every reference into them shifted by how much was
 * already there, and — the one place order matters — the offset COLUMN is
 * added only to the section's own first generated line, because every later
 * line already starts back at column 0 the same as any other generated line.
 */
function parseIndexMap(sections: NonNullable<RawMap['sections']>): ParsedMap | null {
  if (sections.length === 0) return null;
  const sources: string[] = [];
  const names: string[] = [];
  const sourcesContent: Array<string | null> = [];
  const lines: ParsedMap['lines'] = [];
  for (const section of sections) {
    if (!section.map) continue;
    const nested = parseSourceMap(section.map);
    if (!nested) continue;
    const srcOffset = sources.length;
    const nameOffset = names.length;
    sources.push(...nested.sources);
    names.push(...nested.names);
    sourcesContent.push(...nested.sourcesContent);
    const lineOffset = section.offset?.line ?? 0;
    const colOffset = section.offset?.column ?? 0;
    nested.lines.forEach((segs, li) => {
      const outLine = lineOffset + li;
      while (lines.length <= outLine) lines.push([]);
      const shiftCol = li === 0 ? colOffset : 0;
      for (const [genCol, srcIdx, srcLine, srcCol, nameIdx] of segs) {
        lines[outLine]!.push([
          genCol + shiftCol,
          srcIdx + srcOffset,
          srcLine,
          srcCol,
          nameIdx >= 0 ? nameIdx + nameOffset : -1,
        ]);
      }
    });
  }
  for (const segs of lines) segs.sort((a, b) => a[0] - b[0]);
  return { sources, names, sourceRoot: '', sourcesContent, lines };
}

/** Parse a raw source map (v3, plain or indexed via `sections`) into a lookup structure. */
export function parseSourceMap(raw: string | Record<string, unknown>): ParsedMap | null {
  try {
    const m = (typeof raw === 'string' ? JSON.parse(raw) : raw) as RawMap;
    if (!m) return null;
    if (Array.isArray(m.sections)) return parseIndexMap(m.sections);
    return parseMappingsMap(m);
  } catch {
    return null;
  }
}

/** ±5 original lines around `line1` (1-based), when `content` is available. */
function contextAround(content: string | null | undefined, line1: number, radius = 5): SourceContext | null {
  if (typeof content !== 'string' || content.length === 0) return null;
  const all = content.split('\n');
  const start = Math.max(1, line1 - radius);
  const end = Math.min(all.length, line1 + radius);
  if (start > end) return null;
  return { start, lines: all.slice(start - 1, end) };
}

export interface SourceContext {
  /** 1-based line number of `lines[0]`. */
  start: number;
  lines: string[];
}

export interface OriginalPosition {
  source: string;
  line: number;
  column: number;
  name: string | null;
  /** The map's `sourcesContent` for this source, sliced to ±5 lines — null when the map carries none. */
  context: SourceContext | null;
}

/** Resolve a generated (1-based line, 0-based col) to the original position. */
export function originalPositionFor(map: ParsedMap, genLine1: number, genCol0: number): OriginalPosition | null {
  const segs = map.lines[genLine1 - 1];
  if (!segs || segs.length === 0) return null;
  // greatest segment whose genCol <= genCol0
  let lo = 0, hi = segs.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid]![0] <= genCol0) { best = mid; lo = mid + 1; } else { hi = mid - 1; }
  }
  const seg = segs[best] || segs[0]!;
  const [, srcIdx, srcLine, srcCol, nameIdx] = seg;
  const src = map.sources[srcIdx] || '?';
  const line = srcLine + 1;
  return {
    source: (map.sourceRoot ? map.sourceRoot.replace(/\/$/, '') + '/' : '') + src,
    line,
    column: srcCol,
    name: nameIdx >= 0 ? map.names[nameIdx] || null : null,
    context: contextAround(map.sourcesContent[srcIdx], line),
  };
}

export interface MinFrame { fn?: string; file?: string; line?: number; col?: number; in_app?: boolean }
export interface SymFrame extends MinFrame { orig?: OriginalPosition; sym_reason?: string }

/**
 * CVL-156 S6 — why a frame stayed minified, in the frame itself.
 *
 * A raw frame is not a bug; a raw frame with no stated reason is. Without one,
 * "we never received your map", "your map doesn't cover this line" and "our
 * resolver is broken" all render identically, and the developer has no way to
 * tell which of the three to act on. Never a guessed function name — a named
 * reason instead. One string per distinguishable cause; a frame that resolved
 * carries none of them.
 */
export const NO_RELEASE_REASON = 'not symbolicated — event carries no release tag';
export const NOT_IN_MAP_REASON = 'not symbolicated — frame not found in map';
export const NO_FRAME_POSITION_REASON = 'not symbolicated — frame carries no file or line';
export const noMapReason = (release: string): string =>
  `not symbolicated — no source map uploaded for release ${release}`;

/** Basename of a generated file path/URL (matches how source maps are keyed). */
export function basename(file: string): string {
  return (file || '').split('?')[0]!.split('/').pop() || file;
}

export function symbolicateFrames(
  frames: MinFrame[],
  getMap: (file: string) => ParsedMap | null,
  missingMapReason: string,
): SymFrame[] {
  return frames.map((fr) => {
    try {
      if (!fr.file || fr.line == null) return { ...fr, sym_reason: NO_FRAME_POSITION_REASON };
      const map = getMap(fr.file);
      if (!map) return { ...fr, sym_reason: missingMapReason };
      // Task 17 fix (was `:166`, suspected and confirmed against the tracker):
      // `fr.col` is REPORTED 1-based — it comes straight off `Error.stack`
      // (packages/tracker/src/tracker.ts:2590-2611 parses `(\d+):(\d+)` out of
      // the stack string with no adjustment, and both V8 and Firefox report
      // that column 1-based) — while `originalPositionFor`'s `genCol0` is
      // 0-based, the source-map spec's own convention. Passed straight
      // through, every column was one too high; missing entirely, treated as
      // the start of the line either way.
      const genCol0 = Math.max(0, (fr.col ?? 1) - 1);
      const orig = originalPositionFor(map, fr.line, genCol0);
      return orig ? { ...fr, orig } : { ...fr, sym_reason: NOT_IN_MAP_REASON };
    } catch {
      return { ...fr, sym_reason: NOT_IN_MAP_REASON };
    }
  });
}

/** Every frame stays raw and says why — used when there is no map to consult at all. */
export function markUnsymbolicated(frames: MinFrame[], reason: string): SymFrame[] {
  return symbolicateFrames(frames, () => null, reason);
}

/**
 * Bounded, CROSS-REQUEST cache of parsed maps, keyed by whatever the caller
 * passes in `symbolicateException`'s `mapCacheKey` (workspace + release) plus
 * [removed when published: a note that named a real site or a private business detail]
 * entry even when a file basename collides (`app.min.js` is common). A `Map`
 * is used as its own LRU: re-reading a key deletes and re-inserts it, which
 * moves it to the end, and eviction always removes the map's first (oldest)
 * key. A parsed map can be several MB; unbounded growth across requests is a
 * slow leak, not a one-off.
 */
const MAP_CACHE_MAX = 50;
const mapCache = new Map<string, ParsedMap | null>();

function cacheGet(key: string): ParsedMap | null | undefined {
  if (!mapCache.has(key)) return undefined;
  const value = mapCache.get(key)!;
  mapCache.delete(key);
  mapCache.set(key, value);
  return value;
}

function cacheSet(key: string, value: ParsedMap | null): void {
  mapCache.delete(key);
  mapCache.set(key, value);
  if (mapCache.size > MAP_CACHE_MAX) {
    const oldest = mapCache.keys().next().value;
    if (oldest !== undefined) mapCache.delete(oldest);
  }
}

/** Test-only: the cache is process-lifetime state: without this, a suite that
 *  runs after another workspace/release combination reused the same basename
 *  would read that suite's cache entry instead of exercising its own fetch. */
export function resetSymbolicateCacheForTesting(): void {
  mapCache.clear();
}

/**
 * Symbolicate an exception's frames using async map storage: prefetch each
 * distinct file's map once, parse, then resolve. `fetchMap(basename)` returns
 * the raw source-map JSON, null for "there is no map", or undefined for "not
 * looked up" (a caller's deadline passed first) — which is never cached, so a
 * file a deadline skipped is looked for again next time rather than remembered
 * as having no map (Task 15 fix round 1). `mapCacheKey` scopes the
 * cross-request cache — callers pass something unique to the map's origin
 * (workspace + release), never just the file basename.
 */
export async function symbolicateException(
  frames: MinFrame[],
  mapCacheKey: string,
  fetchMap: (fileBasename: string) => Promise<string | null | undefined>,
  missingMapReason: string,
): Promise<SymFrame[]> {
  const resolved = new Map<string, ParsedMap | null>();
  for (const fr of frames) {
    const b = basename(fr.file || '');
    if (!b || resolved.has(b)) continue;
    const key = `${mapCacheKey}:${b}`;
    const cached = cacheGet(key);
    if (cached !== undefined) {
      resolved.set(b, cached);
      continue;
    }
    const raw = await fetchMap(b);
    if (raw === undefined) {
      resolved.set(b, null);
      continue;
    }
    const parsed = raw ? parseSourceMap(raw) : null;
    cacheSet(key, parsed);
    resolved.set(b, parsed);
  }
  return symbolicateFrames(frames, (file) => resolved.get(basename(file)) || null, missingMapReason);
}
