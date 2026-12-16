/**
 * Grouping v2 — one error event in, a stable issue identity out (docs/design/errors-room-2026-09-25.md
 * §5.2, §6). Ingest (Task 4) and backfill (Task 6) call `errorFingerprint` per event; the fingerprint is
 * stored ON THE EVENT, never recomputed at read time (§6).
 *
 * The bug this replaces: the v1 fingerprint (`sessions-issues.ts` `issueFingerprint`/`issueCulprit`) let
 * a page's own URL leak into the hash whenever a frame's `file` was the page itself (an inline script, a
 * [removed when published: a note that named a real site or a private business detail]
 * module never reads `url` or `pagePath` for the exception `PRIMARY` or `FALLBACK` hash; only an in-app
 * SCRIPT frame (a `.js` asset on the owner's own host) contributes to the hash, and only its function
 * name and content-hash-stripped path — never its line, never the page it ran on.
 *
 * PURE — no I/O, no driver. Reads only error-owner.ts's public helpers, its dated list files and scrub-text.ts.
 *
 * `normalizeMessage` ports Sentry's message parameterizer verbatim in spirit, trimmed to what a browser
 * error message can actually contain:
 *   sentry/src/sentry/grouping/parameterization.py, upstream commit 5fd145c (`DEFAULT_PARAMETERIZATION_REGEXES`)
 *   applied per sentry/src/sentry/grouping/strategies/message.py -> normalize_message_for_grouping ->
 *   `Parameterizer.parameterize` (sequential, one pattern at a time, in the given order — this is
 *   exactly parameterization.py's own fallback path, taken here as the primary path since it needs no
 *   named-group bookkeeping).
 * KEPT: email, url, hostname, uuid, sha1, md5, date (trimmed, see below), duration, ip, hex, git_sha,
 *   multi_part_random_id, random_id, float, int — all plausible inside a thrown JS error or a failed
 *   fetch/resource message.
 * SKIPPED, with reason:
 *   - `traceparent` (W3C/AWS ALB trace headers) — server-side APM instrumentation; a browser runtime
 *     error never quotes a trace header.
 *   - `mac_addr` — browsers do not expose hardware MAC addresses to JS; never legitimately in a message.
 *   - `swift_txn_id` — an OpenStack object-storage transaction id; backend/infra-only.
 *   - `quoted_str`, `bool` — both require a preceding `=` (structured `key=value` backend log lines).
 *     Browser error text is prose ("Cannot read properties of undefined"), not `key=value` pairs, and
 *     the `=` lookbehind would misfire on real JS parse errors that quote `=` ("Unexpected token '='").
 *   - `date`'s RFC822/RFC1123/RFC1123Z and RFC850 branches (email/HTTP-header date formats), its "Old
 *     Date Formats" branch, and the Python `datetime.datetime(...)` repr — all backend/log-line shapes.
 *     Kept: RFC3339/ISO 8601, the exact string `Date.prototype.toString()` produces in a browser,
 *     datetime with/without a timezone offset, plain `YYYY-MM-DD`, and 12h/24h "kitchen" time.
 */
import { createHash } from 'node:crypto';
import { hostOf, stripUncaughtPrefix, type ErrorKind, type ErrorOwner, type OwnerFrame } from './error-owner';
import { CONVERTLYFT_DOMAIN, DYNAMIC_IMPORT_URL, SENTRY_CHUNK_LOAD_ERRORS, SENTRY_HYDRATION_ERRORS } from './error-owner-lists-2026-09-29';
import { CONVERTLYFT_TAG_PATH } from './error-owner-lists-2026-10-21';
import { scrubText } from './scrub-text';
import { collapseWhitespace, UUID_RE } from './text-guards';

export interface FingerprintInput {
  kind: ErrorKind; owner: ErrorOwner; siteHosts: readonly string[];
  type?: string | null; message?: string | null; frames?: readonly OwnerFrame[] | null;
  url?: string | null; status?: number | null; pagePath?: string | null;
  /** The line the tracker sent with `url` (onerror's lineno): the culprit only, never the hash (CVL-516). */
  line?: number | null;
}
export interface Fingerprinted { fingerprint: string; title: string; culprit: string | null }

const TYPE_MAX = 80;
const MESSAGE_MAX = 200;
const TITLE_MAX = 280;
/** Frame `fn`/`file` are short by nature (a JS identifier, a URL path segment); this only bounds a
 *  hostile payload before it reaches the hash or a rendered title/culprit. Not spec-mandated. */
const FRAME_TEXT_MAX = 120;
const MAX_HASH_FRAMES = 5;

/** Is this text safe to hash, title or show: collapseWhitespace (which also strips control characters
 *  — CVL-25 H4, text-guards.ts) then capped. Non-string input (a hostile payload's wrong-typed field)
 *  is the empty string, never a thrown error. */
export function safeText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  return collapseWhitespace(value).slice(0, Math.max(0, max));
}

/** A build tool's content hash, stripped so two deploys of the same script group as one fault:
 *  `/assets/index-DkT3_x9Q.js` -> `/assets/index.js`. Only the dash-hash segment immediately before
 *  the extension is touched (Vite/esbuild's own format, the one this repo's own build produces). */
export function stripContentHash(path: string): string {
  if (typeof path !== 'string') return '';
  return path.replace(/-[A-Za-z0-9_]{6,}(?=\.[A-Za-z0-9]+$)/, '');
}

const NUMERIC_SEGMENT = /^\d+$/;
const ID_LIKE_SEGMENT = /^[0-9a-fA-F]{8,}$/;

/** A URL path with its variable segments collapsed: `/orders/123/items/9f8e...` ->
 *  `/orders/:id/items/:id`. A segment is variable when it is all digits, a uuid, or a long hex-like id. */
export function pathPattern(path: string): string {
  if (typeof path !== 'string') return '';
  return path
    .split('/')
    .map((seg) => (seg !== '' && (NUMERIC_SEGMENT.test(seg) || UUID_RE.test(seg) || ID_LIKE_SEGMENT.test(seg)) ? ':id' : seg))
    .join('/');
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

function bareUrl(url: string): string {
  const i = url.search(/[?#]/);
  return i === -1 ? url : url.slice(0, i);
}

// ------------------------------------------------------- chunk-load / hydration ---

/** Minimal glob matcher for the two lists sentry ported as `[typeGlob | null, valueGlob]` pairs
 *  (`*` = any run, `{a,b,c}` = alternation — Sentry's own glob syntax, `sentry.utils.glob`). */
function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      out += '[\\s\\S]*';
      continue;
    }
    if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end === -1) {
        out += '\\{';
        continue;
      }
      const alts = glob
        .slice(i + 1, end)
        .split(',')
        .map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      out += `(?:${alts.join('|')})`;
      i = end;
      continue;
    }
    out += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

function matchesGlobList(pairs: readonly (readonly [string | null, string])[], type: string, message: string): boolean {
  return pairs.some(([typeGlob, valueGlob]) => (typeGlob === null || globToRegExp(typeGlob).test(type)) && globToRegExp(valueGlob).test(message));
}

/** React's plain-English hydration text — the ported `SENTRY_HYDRATION_ERRORS` list only catches the
 *  minified error-decoder URL form, not this one. */
const HYDRATION_TEXT = /Hydration failed|Text content does not match server-rendered HTML/i;

function isChunkLoad(type: string, message: string): boolean {
  return matchesGlobList(SENTRY_CHUNK_LOAD_ERRORS, type, message) || DYNAMIC_IMPORT_URL.some((re) => re.test(message));
}

function isHydrationError(type: string, message: string): boolean {
  return matchesGlobList(SENTRY_HYDRATION_ERRORS, type, message) || HYDRATION_TEXT.test(message);
}

// ------------------------------------------------------------------- normalizeMessage ---

const TLDS = new Set([
  'com', 'net', 'org', 'jp', 'de', 'uk', 'fr', 'br', 'it', 'ru', 'es', 'me', 'gov', 'pl', 'ca', 'au', 'cn', 'co', 'in', 'nl',
  'edu', 'info', 'eu', 'ch', 'id', 'at', 'kr', 'cz', 'mx', 'be', 'tv', 'se', 'tr', 'tw', 'al', 'ua', 'ir', 'vn', 'cl', 'sk',
  'ly', 'cc', 'to', 'no', 'fi', 'us', 'pt', 'dk', 'ar', 'hu', 'tk', 'gr', 'il', 'news', 'ro', 'my', 'biz', 'ie', 'za', 'nz',
  'sg', 'ee', 'th', 'io', 'xyz', 'pe', 'bg', 'hk', 'rs', 'lt', 'link', 'ph', 'club', 'si', 'site', 'mobi', 'by', 'cat', 'wiki',
  'la', 'ga', 'xxx', 'cf', 'hr', 'ng', 'jobs', 'online', 'kz', 'ug', 'gq', 'ae', 'is', 'lv', 'pro', 'fm', 'tips', 'ms', 'sa', 'app',
]);

function isValidHostname(s: string): boolean {
  if (s.length > 255) return false;
  return TLDS.has(s.slice(s.lastIndexOf('.') + 1).toLowerCase());
}

function isValidIPv4(s: string): boolean {
  const parts = s.split('.');
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function isValidIPv6(s: string): boolean {
  if (!s.includes(':')) return false;
  const groups = s.split(':');
  return groups.length >= 3 && groups.length <= 8 && groups.every((g) => g === '' || /^[0-9a-fA-F]{1,4}$/.test(g));
}

function isValidIp(s: string): boolean {
  const bare = s.split('/')[0]!;
  return isValidIPv4(bare) || isValidIPv6(bare);
}

// Unanchored source shared by the validator (anchored, below) and the pattern-list entry (global,
// unanchored — PARAM_PATTERNS further down).
const RANDOM_ID_SOURCE =
  '(?=[a-zA-Z0-9]{6}|[a-z0-9]*[A-Z])(?=[a-zA-Z0-9]{6}|[A-Z0-9]*[a-z])(?=\\d+[a-zA-Z]+\\d+[a-zA-Z]+|[a-zA-Z]+\\d+[a-zA-Z]+\\d+)[a-zA-Z0-9]{4,128}';
const RANDOM_ID_RE = new RegExp(`^${RANDOM_ID_SOURCE}$`);

function isValidRandomId(s: string): boolean {
  return RANDOM_ID_RE.test(s.replace(/-/g, ''));
}

interface ParamPattern { name: string; re: RegExp; validate?: (s: string) => boolean }

// Order matches DEFAULT_PARAMETERIZATION_REGEXES, filtered to the KEPT set above. `hex` runs before the
// random-id patterns so a plain hex run is never miscounted as a mixed-case random id.
const PARAM_PATTERNS: readonly ParamPattern[] = [
  { name: 'email', re: /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]{1,254}@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*/g },
  { name: 'url', re: /[a-zA-Z][a-zA-Z0-9+\-.]{0,32}:\/\/[^'"`\\<>{}|\^\s$.?#](?:[^'"`\\<>{}|\^\s]*[^'"`\\<>{}|\^\s.,;])?/g },
  {
    name: 'hostname',
    re: /\b(?:(?=[a-zA-Z0-9-]{0,62}[a-zA-Z])(?:[a-zA-Z0-9]{1,63}|[a-zA-Z0-9][a-zA-Z0-9-]{1,61}[a-zA-Z0-9])\.){1,127}(?:[a-zA-Z0-9]{1,63}|[a-zA-Z0-9][a-zA-Z0-9-]{1,61}[a-zA-Z0-9])\b/g,
    validate: isValidHostname,
  },
  { name: 'uuid', re: /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g },
  { name: 'sha1', re: /\b[0-9a-fA-F]{40}\b/g },
  { name: 'md5', re: /\b[0-9a-fA-F]{32}\b/g },
  {
    name: 'date',
    re: /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?(?:[+-]\d{2}:\d{2})?|(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat)\s(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s\d{2}\s\d{4}\s\d{2}:\d{2}:\d{2}\sGMT[+-]\d{4}(?:\s\([^)]+\))?|\d{4}-?[01]\d-?[0-3]\d[\sT][0-2]\d:?[0-5]\d(?::?[0-5]\d(?:\.\d+)?)?(?:[+-][0-2]\d:?[0-5]\d|Z)?|\d{4}-[01]\d-[0-3]\d|(?<!\d)(?:[1-9]|1[0-2]):[0-5]\d(?::[0-5]\d)?(?![\d:])(?:\s?[aApP][Mm])?|(?<!\d)(?:[01]\d|2[0-3]|\d):[0-5]\d(?::[0-5]\d)?(?![\d:])/g,
  },
  { name: 'duration', re: /\b\d{1,20}ms\b|\b\d{1,20}(?:\.\d{1,20})?s\b/g },
  {
    name: 'ip',
    re: /(?<!\d\.)\b(?:(?:\d|[1-9]\d|1\d{2}|2[0-4]\d|25[0-5])\.){3}(?:\d|[1-9]\d|1\d{2}|2[0-4]\d|25[0-5])(?:\/\d{1,2})?(?!\.\d)\b|(?<![\w:])(?:(?!:::)(?!:[^:])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?:\/\d{1,3})?)(?![\w:])/g,
    validate: isValidIp,
  },
  {
    name: 'hex',
    re: /\b0[xX][0-9a-fA-F]+\b|(?:(?<![a-zA-Z0-9])|(?<!\w)-)(?:(?=[a-f]*[0-9])(?=[0-9]*[a-f])[0-9a-f]{4,6}|(?=[A-F]*[0-9])(?=[0-9]*[A-F])[0-9A-F]{4,6}|[0-9a-f]{8,128}|[0-9A-F]{8,128})(?![a-zA-Z0-9])/g,
  },
  { name: 'git_sha', re: /\b(?=[a-f]*[0-9])(?=[0-9]*[a-f])[0-9a-f]{7}\b/g },
  {
    name: 'multi_part_random_id',
    re: /(?<![a-zA-Z0-9])(?=[a-zA-Z0-9-]*[a-zA-Z])(?=[a-zA-Z0-9-]*\d)[a-zA-Z0-9]{1,126}(?:-[a-zA-Z0-9]{1,126}){1,63}(?![a-zA-Z0-9])/g,
    validate: isValidRandomId,
  },
  { name: 'random_id', re: new RegExp(RANDOM_ID_SOURCE, 'g') },
  { name: 'float', re: /(?:\b(?<!\d\.)|-)\d+\.\d+(?!\.\d)\b/g },
  { name: 'int', re: /(?:(?<![a-zA-Z0-9])|(?<!\w)-)\d{1,7}(?![a-zA-Z0-9])/g },
];

/** Inputs longer than this are returned unchanged — a defense against ReDoS on a hostile payload
 *  (parameterization.py `Parameterizer.MAX_INPUT_LENGTH`). */
const MAX_INPUT_LENGTH = 8192;

/** Port of sentry's message parameterizer (see the header comment for the kept/skipped pattern list
 *  and why). Replaces values a debugger does not care about with a `<name>` placeholder, so two
 *  messages that differ only in an id, a url, a date or a number group as one fault. */
export function normalizeMessage(message: string): string {
  if (typeof message !== 'string') return '';
  if (message.length > MAX_INPUT_LENGTH) return message;
  let out = message;
  for (const p of PARAM_PATTERNS) {
    out = out.replace(p.re, (m: string) => (p.validate && !p.validate(m) ? m : `<${p.name}>`));
  }
  return out;
}

// --------------------------------------------------------------------------- hash ---

function hash(key: string): string {
  return createHash('sha1').update(key).digest('hex').slice(0, 16);
}

// ----------------------------------------------------------------------- exception ---

function siteHostSet(input: FingerprintInput): Set<string> {
  return new Set(
    (Array.isArray(input.siteHosts) ? input.siteHosts : []).filter((h): h is string => typeof h === 'string').map((h) => h.toLowerCase()),
  );
}

/** Fix round 1 (Important) — a host the owner's own (`input.siteHosts`) is canonicalised to its
 *  apex (a leading `www.` stripped) before it enters a resource/request hash, so the same first-party
 *  URL hit via `www.` and the bare domain group as one issue. A third-party host is left exactly as
 *  it arrived — canonicalising it would merge two DIFFERENT origins into one fingerprint. */
function canonicalHost(host: string, siteHosts: ReadonlySet<string>): string {
  return siteHosts.has(host) && host.startsWith('www.') ? host.slice(4) : host;
}

/** A script asset, not a page: an inline or injected throw with no stack names the PAGE as its frame
 *  `file` (tracker.ts captureError), and a page URL in the hash is the v1 one-group-per-page bug. */
const SCRIPT_PATH = /\.[mc]?js$/i;

function siteFrames(input: FingerprintInput): OwnerFrame[] {
  const hosts = siteHostSet(input);
  const raw = Array.isArray(input.frames) ? input.frames : [];
  return raw
    .filter((f): f is OwnerFrame => !!f && typeof f === 'object' && f.in_app === true && typeof f.file === 'string')
    .filter((f) => {
      const h = hostOf(f.file as string);
      return h !== null && hosts.has(h) && SCRIPT_PATH.test(pathOf(f.file as string));
    })
    .slice(0, MAX_HASH_FRAMES);
}

function exceptionTitle(type: string, message: string): string {
  const t = safeText(type, TYPE_MAX);
  const m = safeText(message, MESSAGE_MAX);
  const joined = t && m ? `${t}: ${m}` : t || m || 'Error';
  return safeText(joined, TITLE_MAX);
}

function exceptionFingerprint(input: FingerprintInput, owner: string): Fingerprinted {
  const type = safeText(input.type, TYPE_MAX);
  const rawMessage = typeof input.message === 'string' ? input.message : '';
  const title = exceptionTitle(type, rawMessage);

  if (isChunkLoad(type, rawMessage)) {
    return { fingerprint: hash(`v2|exception|${owner}|chunk-load`), title, culprit: null };
  }
  if (isHydrationError(type, rawMessage)) {
    const path = typeof input.pagePath === 'string' ? input.pagePath : '';
    return { fingerprint: hash(`v2|exception|${owner}|hydration|${path}`), title, culprit: null };
  }

  const frames = siteFrames(input);
  if (frames.length > 0) {
    // Same stripped path in the hash and the culprit — a display value that disagreed with what
    // grouped it would be exactly the drift `errors.ts`'s read-time regroup comment warns against.
    const safeFrames = frames.map((f) => ({ fn: safeText(f.fn, FRAME_TEXT_MAX) || '?', path: stripContentHash(pathOf(f.file as string)) }));
    const frameKey = safeFrames.map((f) => `${f.fn}|${f.path}`).join(',');
    const top = safeFrames[0]!;
    const culprit = safeText(`${top.fn} (${top.path})`, TITLE_MAX);
    return { fingerprint: hash(`v2|exception|${owner}|${type}|${frameKey}`), title, culprit };
  }

  const normalized = normalizeMessage(stripUncaughtPrefix(rawMessage));
  return { fingerprint: hash(`v2|exception|${owner}|${type}|${normalized}`), title, culprit: elsewhereCulprit(input) };
}

const webScript = (url: string): boolean => hostOf(url) !== null && SCRIPT_PATH.test(pathOf(url));
const noParens = (text: string): string => text.replace(/[()]/g, '');
/** Our own tag (tracker.js and its kin): its wrappers pass a call through, as the classifier reads them (siteCallsUs). */
const ourTag = (url: string): boolean => {
  const host = hostOf(url);
  return host !== null && (host === CONVERTLYFT_DOMAIN || host.endsWith(`.${CONVERTLYFT_DOMAIN}`)) && CONVERTLYFT_TAG_PATH.test(pathOf(url));
};
/** The shown file's build hash only (review of #1862): a dash segment that looks like one — a digit, or a capital after
 *  its first letter (index-DkT3x9Qa, chunk-5f3a2b1c) — never a word (cart-drawer, jquery-migrate). stripContentHash is
 *  left as it is: it feeds the in-app hash. */
const shownPath = (path: string): string =>
  path.replace(/-([A-Za-z0-9_]{6,})(?=\.[A-Za-z0-9]+$)/, (dash, segment: string) => (/\d|.[A-Z]/.test(segment) ? '' : dash));

/**
 * CVL-516 (1): where an exception with no frame on the site's own host happened, for the page only — never the
 * hash (§5.2: no line numbers): the top frame in a web script on ANOTHER host (our own tag's pass-through frames
 * skipped), else — only when the event has no frame on the site's own host — the script the tracker named (`source`,
 * onerror's filename) with its line. 90.5% of events had no culprit before this. A site frame is never named here:
 * only `in_app: true` is evidence it is the site's code (§14, siteFrames), and `source` is that same frame's file in a
 * tracker payload. A page (an inline throw), an extension or anything unparsable names nothing. The site's own host
 * is left off a `source`, as its frames' culprits leave it; another host is named, since it says whose script it is.
 * The shown path is scrubbed (an email or a token in a script path). "fn (file)", as error-name.ts reads it.
 */
function elsewhereCulprit(input: FingerprintInput): string | null {
  const frames = (Array.isArray(input.frames) ? input.frames : []).filter((f): f is OwnerFrame => !!f && typeof f === 'object' && typeof f.file === 'string');
  const hosts = siteHostSet(input);
  const onSite = (file: string) => hosts.has(hostOf(file) ?? '');
  const top = frames.find((f) => webScript(f.file as string) && !onSite(f.file as string) && !ourTag(f.file as string));
  const source = typeof input.url === 'string' && webScript(input.url) && !ourTag(input.url) && !frames.some((f) => onSite(f.file as string)) ? input.url : null;
  const file = top ? (top.file as string) : source;
  if (!file) return null;
  const line = top ? top.line : input.line;
  const host = hostOf(file)!;
  const where = scrubText(`${hosts.has(host) ? '' : host}${noParens(shownPath(pathOf(file)))}`);
  const at = typeof line === 'number' && Number.isInteger(line) && line > 0 ? `:${line}` : '';
  const fn = (top && noParens(safeText(top.fn, FRAME_TEXT_MAX))) || '?';
  return safeText(`${fn} (${safeText(where, TITLE_MAX)}${at})`, TITLE_MAX);
}

// ------------------------------------------------------------------ resource / request ---

/** `bareUrl`, with its host canonicalised per `canonicalHost` when the url parses. Falls back to the
 *  un-canonicalised bare url on anything `new URL` rejects — never a thrown error. */
function canonicalBareUrl(url: string, siteHosts: ReadonlySet<string>): string {
  try {
    const u = new URL(url);
    const hostname = canonicalHost(u.hostname.toLowerCase(), siteHosts);
    u.hostname = hostname;
    u.search = '';
    u.hash = '';
    return u.href;
  } catch {
    return bareUrl(url);
  }
}

/** A script or stylesheet, the files a build names with a content hash. */
const ASSET_PATH = /\.(?:[mc]?js|css)$/i;

/** Review of #1952: stricter than shownPath, since this decides the hash, not just the text shown. Exactly 8 chars
 *  that are not a camel/Pascal word (Vite/Rollup's default), or 16+ hex (webpack/Next contenthash). A word stays:
 *  DatePicker, es2015, jQuery, lodash4, checkout. */
const buildHash = (segment: string): boolean =>
  (segment.length === 8 && !/^[A-Z]?[a-z]+(?:[A-Z][a-z]+)*$/.test(segment)) || /^[0-9a-f]{16,}$/i.test(segment);

/** CVL-716: a site's own script or stylesheet enters the hash without its build hash, so the same file from two
 *  deploys is one fault — as an exception's site frame already is (siteFrames → stripContentHash). On the
 *  Convertlyft App workspace every deploy opened a fresh group per lazy chunk a tab still held: 32 one-event groups
 *  by 11-01 (SeoRoom-q9ToQPO5.js, then SeoRoom-Wpcmjlu9.js). Only the site's own hosts, and only a segment
 *  `buildHash` accepts. The title keeps the real URL.
 *  ponytail: a hash that itself holds a dash (Vite's base64url, about 1 in 8, SiteAudit-BvyjMU-d.js) is left whole,
 *  and so is an 8-char hash that happens to read as a camel word (Abcdefgh); both just split per deploy as before.
 *  Widen buildHash if those groups show up. */
function resourceKey(url: string, bare: string, siteHosts: ReadonlySet<string>): string {
  const host = hostOf(url);
  if (host === null || !siteHosts.has(host)) return bare;
  try {
    const u = new URL(bare);
    if (!ASSET_PATH.test(u.pathname)) return bare;
    u.pathname = u.pathname.replace(/-([A-Za-z0-9_]+)(?=\.[A-Za-z0-9]+$)/, (dash, segment: string) => (buildHash(segment) ? '' : dash));
    return u.href;
  } catch {
    return bare;
  }
}

function resourceFingerprint(input: FingerprintInput, owner: string): Fingerprinted {
  const url = typeof input.url === 'string' ? input.url : '';
  const hosts = siteHostSet(input);
  const bare = canonicalBareUrl(url, hosts);
  const title = safeText(bare, TITLE_MAX);
  return { fingerprint: hash(`v2|resource|${owner}|${resourceKey(url, bare, hosts)}`), title, culprit: null };
}

function requestFingerprint(input: FingerprintInput, owner: string): Fingerprinted {
  const url = typeof input.url === 'string' ? input.url : '';
  const host = canonicalHost(hostOf(url) ?? '', siteHostSet(input));
  const pattern = pathPattern(pathOf(url));
  const status = typeof input.status === 'number' && Number.isFinite(input.status) ? input.status : 0;
  const title = safeText(`${status} ${host}${pattern}`, TITLE_MAX);
  return { fingerprint: hash(`v2|request|${owner}|${host}|${pattern}|${status}`), title, culprit: null };
}

// ------------------------------------------------------------------------- entry point ---

/** One error event in, a stable {fingerprint, title, culprit} out (§5.2, §6). Never throws: every
 *  field is read defensively, because the caller sits behind `/api/ingest`'s PUBLIC key. Guarded once,
 *  here, against `input` itself being missing — every function below can then assume an object. */
export function errorFingerprint(rawInput: FingerprintInput): Fingerprinted {
  const input: FingerprintInput = rawInput && typeof rawInput === 'object' ? rawInput : ({} as FingerprintInput);
  const owner = typeof input.owner === 'string' ? input.owner : 'unknown';
  if (input.kind === 'resource') return resourceFingerprint(input, owner);
  if (input.kind === 'request') return requestFingerprint(input, owner);
  return exceptionFingerprint(input, owner);
}
