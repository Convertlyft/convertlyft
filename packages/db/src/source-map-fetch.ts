/**
 * Public source-map scraping (docs/design/errors-room-2026-09-25.md §14
 * "Stacks with source", Task 17). A fallback for a workspace that never
 * uploaded a map via `putSourceMap`: fetch the minified script from the
 * [removed when published: a note that named a real site or a private business detail]
 *
 * A script URL is owner-controlled data (it comes off a stored stack frame),
 * and this runs in the same process that holds every tenant's DB credentials
 * — the exact shape `packages/operator/src/ssrf-guard.ts`'s own docstring
 * warns about for `site_url`. So every hop here goes through the same guard
 * `install-verify.ts`'s `readSite` uses (`navigationVerdict`, redirects
 * followed by hand, one hop at a time, never `redirect: 'follow'`), plus a
 * streaming byte cap `readSite` does not need (a homepage is capped by
 * reading `res.text()` once; a script or a map can be attacker-sized before
 * the content-length header is ever trustworthy).
 *
 * `packages/db` stays free of I/O at import time and of a real dependency on
 * `packages/operator` (`packages/operator` already imports FROM `@convertlyft/db`
 * in several files — a package-level import back would be a cycle). This
 * reaches into `ssrf-guard.ts` by a relative path instead, which is safe
 * because that file is itself a self-contained leaf: it has no imports of its
 * own (checked 2026-09-29), so nothing loops back. `fetch` and DNS `lookup`
 * are both parameters, same as `ssrf-guard.ts` itself, so no test here
 * touches the network.
 */
import { hostOf } from './error-owner';
import { navigationVerdict, type AddressLookup } from '../../operator/src/ssrf-guard';
import { pinnedFetch } from '../../operator/src/pinned-fetch';

/** 10 MB. A script or a map past this is a bundle we should not be scraping
 *  from a browser's own network tab, let alone a server-side fetch. */
const MAX_STREAM_BYTES = 10 * 1024 * 1024;
/** Per hop, script and map alike — matches `install-verify.ts`'s own reasoning:
 *  slow enough to be a stall, not a real response. */
const FETCH_TIMEOUT_MS = 5_000;
/** A redirect chain this long is a loop or a tarpit, not a real script. */
const MAX_HOPS = 5;
/** CVL-620: a third-party file is followed through this many redirects at most. */
const FILE_MAX_REDIRECTS = 3;

/** CVL-620: how a hop is asked — at most so many requests (the file, then its redirects), by this method, with these headers (never credentials). */
interface HopOptions {
  maxHops?: number;
  method?: 'GET' | 'HEAD';
  headers?: Record<string, string>;
}

export interface SourceMapFetchDeps {
  fetchImpl?: typeof fetch;
  lookup?: AddressLookup;
  /**
   * ONE DEADLINE FOR THE CALLER'S WHOLE SCRAPE (Task 15 fix round 1). Checked before DNS, before every
   * hop and while a body streams, on top of each hop's own 5 s timer — so a caller looking up several
   * files spends its budget once, not 5 s × hops × files. Absent: the per-hop timer alone, as before.
   */
  signal?: AbortSignal;
}

export type SourceMapFetchResult = { ok: true; map: string } | { ok: false; reason: string };

type CappedReadResult = { ok: true; text: string } | { ok: false; reason: string };
/** `refused`: the guard said no (a scheme, credentials, a host off the site or not public) — asking again changes nothing. */
type GuardedFetchResult =
  | { ok: true; text: string; finalUrl: string }
  | { ok: false; reason: string; status?: number; refused?: true };

const DEADLINE_PASSED = { ok: false, reason: 'the deadline for looking up source maps passed' } as const;
const HOP_TIMED_OUT = { ok: false, reason: 'timed out' } as const;

const STOPPED = Symbol('stopped');

/**
 * `work`, or `STOPPED` the moment `signal` aborts — RACED rather than trusted, because not everything a
 * hop waits on honours an abort: a DNS resolver does not take one, and a stream whose source never
 * answers keeps a `read()` pending whatever the fetch's signal says. A late rejection is absorbed here.
 */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | typeof STOPPED> {
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.resolve(STOPPED);
  }
  return new Promise((resolve, reject) => {
    const stop = () => resolve(STOPPED);
    signal.addEventListener('abort', stop, { once: true });
    work.then(
      (value) => { signal.removeEventListener('abort', stop); resolve(value); },
      (error) => { signal.removeEventListener('abort', stop); reject(error); },
    );
  });
}

/** Read a response body up to `maxBytes`, aborting the underlying stream the
 *  moment it is exceeded rather than buffering the whole thing first — or the
 *  moment the hop's signal aborts (its own timer, or the caller's deadline). */
async function readCapped(res: Response, maxBytes: number, controller: AbortController): Promise<CappedReadResult> {
  const body = res.body;
  if (!body) {
    const text = await unlessAborted(res.text(), controller.signal);
    if (text === STOPPED) return HOP_TIMED_OUT;
    if (text.length > maxBytes) return { ok: false, reason: 'response exceeds the size cap' };
    return { ok: true, text };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const next = await unlessAborted(reader.read(), controller.signal);
    if (next === STOPPED) {
      reader.cancel().catch(() => {});
      return HOP_TIMED_OUT;
    }
    const { done, value } = next;
    if (done) break;
    if (!value) continue;
    size += value.length;
    if (size > maxBytes) {
      controller.abort();
      try {
        await reader.cancel();
      } catch {
        /* already aborted */
      }
      return { ok: false, reason: 'response exceeds the size cap' };
    }
    chunks.push(value);
  }
  const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
  return { ok: true, text: buf.toString('utf8') };
}

/**
 * One guarded fetch: every hop (including a redirect the far end chose) is
 * judged BOTH by `siteHosts` and by `navigationVerdict` before it is
 * requested, exactly as `install-verify.ts:readSite` does the SSRF half for
 * the same reason. `siteHosts` matters here in a way `readSite` never needs:
 * this is scraping a specific workspace's OWN script, not reading whatever a
 * `site_url` points to, so a redirect target being public is not enough — a
 * 302 to a public, unrelated host must never be treated as "the script" (Fix
 * round 1, Task 17: the ORIGINAL bug checked `siteHosts` only at the entry
 * point, so a redirect could carry a hop clean off the workspace's site).
 */
async function guardedFetch(
  url: string,
  siteHosts: readonly string[] | null,
  fetchImpl: typeof fetch,
  lookup: AddressLookup | undefined,
  deadline: AbortSignal | undefined,
  statusOnly = false,
  { maxHops = MAX_HOPS, method = 'GET', headers }: HopOptions = {},
): Promise<GuardedFetchResult> {
  let target = url;
  for (let hop = 0; ; hop += 1) {
    if (deadline?.aborted) return DEADLINE_PASSED;
    const targetHost = hostOfAbsolute(target);
    // `siteHosts` null (CVL-620, a third-party file): any http(s) host, still judged by `navigationVerdict` below.
    if (!targetHost || (siteHosts !== null && !siteHosts.includes(targetHost))) {
      return { ok: false, reason: siteHosts === null ? `${target} is not an http(s) URL` : `${target} is not on the workspace's own site`, refused: true };
    }
    // No credentials ride along: a URL that carries a user or a password is never fetched (CVL-620).
    const parsed = new URL(target);
    if (parsed.username !== '' || parsed.password !== '') return { ok: false, reason: 'a URL with credentials is not fetched', refused: true };

    // The hop's own timer starts BEFORE the DNS lookup (it used to start after it), and the caller's
    // deadline aborts the same controller — so everything this hop waits on is bounded by both.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    const onDeadline = () => controller.abort();
    deadline?.addEventListener('abort', onDeadline, { once: true });
    const stopped = () => (deadline?.aborted ? DEADLINE_PASSED : HOP_TIMED_OUT);
    try {
      const verdict = await unlessAborted(navigationVerdict(target, lookup), controller.signal);
      if (verdict === STOPPED) return stopped();
      if (!verdict.allow) return verdict.unresolved ? { ok: false, reason: verdict.reason } : { ok: false, reason: verdict.reason, refused: true };
      if (hop >= maxHops) return { ok: false, reason: 'too many redirects' };

      let res: Response;
      try {
        const got = await unlessAborted(fetchImpl(target, { method, headers, redirect: 'manual', credentials: 'omit', signal: controller.signal }), controller.signal);
        if (got === STOPPED) return stopped();
        res = got;
      } catch (cause) {
        return controller.signal.aborted ? stopped() : { ok: false, reason: `fetch failed: ${String(cause)}` };
      }
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get('location');
        if (!next) return { ok: false, reason: 'redirect with no location' };
        target = new URL(next, target).toString();
        continue;
      }
      if (!res.ok) return { ok: false, reason: `http ${res.status}`, status: res.status };
      if (statusOnly) {
        res.body?.cancel().catch(() => {});
        return { ok: true, text: '', finalUrl: res.url === '' ? target : res.url };
      }
      const capped = await readCapped(res, MAX_STREAM_BYTES, controller);
      if (!capped.ok) return capped === HOP_TIMED_OUT ? stopped() : capped;
      // Same defensive fallback as `install-verify.ts:readSite` — a `Response`
      // built by hand in a test carries no `.url`, and a redirect-following
      // loop like this one is the one caller who actually knows the real
      // answer anyway: `target` IS the URL that was just requested.
      return { ok: true, text: capped.text, finalUrl: res.url === '' ? target : res.url };
    } finally {
      clearTimeout(timer);
      deadline?.removeEventListener('abort', onDeadline);
    }
  }
}

/** The LAST `//# sourceMappingURL=` (or legacy `//@`) comment in a script — a
 *  build can emit more than one banner comment; the map always names itself
 *  last. */
function extractSourceMappingUrl(scriptText: string): string | null {
  const re = /\/[/*][@#]\s*sourceMappingURL=([^\s*]+)/g;
  let match: RegExpExecArray | null;
  let last: string | null = null;
  // eslint-disable-next-line no-cond-assign
  while ((match = re.exec(scriptText))) last = match[1] ?? null;
  return last;
}

/** Decode a `data:` URI holding an inline source map. */
function decodeDataUri(uri: string): string | null {
  const base64 = /^data:[^,]*;base64,([\s\S]*)$/.exec(uri);
  if (base64) {
    try {
      return Buffer.from(base64[1]!, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }
  const plain = /^data:[^,]*,([\s\S]*)$/.exec(uri);
  if (plain) {
    try {
      return decodeURIComponent(plain[1]!);
    } catch {
      return null;
    }
  }
  return null;
}

/** The exact host of an absolute http(s) URL, or null for anything else. */
function hostOfAbsolute(url: string): string | null {
  return hostOf(url);
}

/**
 * Scrape a public source map for `scriptUrl`. Refuses anything whose host is
 * not one of `siteHosts` (from `siteHostsFor(workspace.site_url)`) before
 * touching the network at all — this is scraping, not a general-purpose
 * fetcher, and it must never be pointed at somebody else's script.
 */
/**
 * [removed when published: a note that named a real site or a private business detail]
 * as a source map, answered by the status alone — the body is never read, so a large video answers too.
 * 'missing' = the site answered 4xx/5xx; null = no answer (off the site, refused, timed out), ask later.
 */
export async function siteFileLoads(
  url: string,
  siteHosts: readonly string[],
  deps: SourceMapFetchDeps = {},
): Promise<'loads' | 'missing' | null> {
  const r = await guardedFetch(url, siteHosts, deps.fetchImpl ?? (pinnedFetch as typeof fetch), deps.lookup, deps.signal, true);
  return r.ok ? 'loads' : r.status !== undefined ? 'missing' : null;
}

/** CVL-620 — how long one file's answer is kept, how many files one host is asked about a minute, and how many answers are kept at most. */
const FILE_ANSWER_TTL_MS = 6 * 60 * 60 * 1000;
const FILE_ASKS_PER_HOST_PER_MINUTE = 5;
const FILE_ANSWERS_KEPT = 10_000;
/** Review of #1814, finding 4: who is asking, so a CDN or WAF need not refuse a nameless client. */
const FILE_CHECK_USER_AGENT = 'Convertlyft-FileCheck/1.0 (+https://convertlyft.example)';

/** 'refused' = the guard will never fetch it (final); 'throttled' = our own per-host limit held it back, nothing was
 *  asked (not a try: review of #1814 round 2); null = no answer yet (ask later). */
export type FileLoadAnswer = 'loads' | 'missing' | 'refused' | 'throttled' | null;
export type FileLoads = (url: string, deps?: SourceMapFetchDeps) => Promise<FileLoadAnswer>;

/**
 * CVL-620 (2026-10-30) — does a file on ANY public host load? Visitors report these URLs, so this is the file check's
 * SSRF surface. Every hop goes through `guardedFetch`'s guard with no site allow-list: http(s) only, the host resolved
 * and refused when any answer is private, loopback, link-local or metadata (`navigationVerdict`), re-judged on each
 * redirect (3 at most), pinned to the judged address (`pinnedFetch`); no credentials; status only — HEAD, or a one-byte
 * ranged GET where HEAD is refused (405, 501, or a 403 a presigned URL gives HEAD) — so no body is read; 5 s a hop and
 * the caller's deadline; an honest user agent. Each URL's answer is kept for 6 h and each host is asked about a few files
 * a minute at most; past that, 'throttled' (nothing asked; ask at the next sweep, uncounted).
 * 'missing' = 404 or 410 only (review of #1814, finding 4: a 401/403/429/5xx can be a WAF, an expired link or a bad
 * minute, so null, ask later); 'refused' = the guard refused it, which asking again never changes; null = no answer.
 */
export function fileLoadChecker({ now = Date.now, ttlMs = FILE_ANSWER_TTL_MS, perHostPerMinute = FILE_ASKS_PER_HOST_PER_MINUTE } = {}): FileLoads {
  const answers = new Map<string, { at: number; answer: 'loads' | 'missing' }>();
  const asked = new Map<string, number[]>();
  return async (url, deps = {}) => {
    const t = now();
    const kept = answers.get(url);
    if (kept && t - kept.at < ttlMs) return kept.answer;
    const host = hostOfAbsolute(url);
    if (!host) return 'refused'; // not an http(s) URL: never fetched
    const recent = (asked.get(host) ?? []).filter((x) => t - x < 60_000);
    if (recent.length >= perHostPerMinute) {
      asked.set(host, recent);
      return 'throttled';
    }
    asked.set(host, [...recent, t]);
    const impl = deps.fetchImpl ?? (pinnedFetch as typeof fetch);
    const ask = (method: 'GET' | 'HEAD', headers: Record<string, string> = {}) =>
      guardedFetch(url, null, impl, deps.lookup, deps.signal, true, { maxHops: FILE_MAX_REDIRECTS + 1, method, headers: { 'user-agent': FILE_CHECK_USER_AGENT, ...headers } });
    let r = await ask('HEAD');
    if (!r.ok && (r.status === 405 || r.status === 501 || r.status === 403)) r = await ask('GET', { range: 'bytes=0-0' });
    const answer: FileLoadAnswer = r.ok ? 'loads' : r.status === 404 || r.status === 410 ? 'missing' : r.refused ? 'refused' : null;
    if (answer === 'loads' || answer === 'missing') {
      // ponytail: oldest-first eviction at a fixed count; an LRU if one sweep process ever checks more files than this.
      if (answers.size >= FILE_ANSWERS_KEPT) answers.delete(answers.keys().next().value!);
      answers.set(url, { at: t, answer });
    }
    return answer;
  };
}

/** The sweep's checker: one per process, so its cache and per-host limit hold across workspaces and sweeps. */
export const fileLoads: FileLoads = fileLoadChecker();

export async function fetchPublicSourceMap(
  scriptUrl: string,
  siteHosts: readonly string[],
  deps: SourceMapFetchDeps = {},
): Promise<SourceMapFetchResult> {
  const fetchImpl = deps.fetchImpl ?? (pinnedFetch as typeof fetch); // SEC-03
  const lookup = deps.lookup;

  // `guardedFetch` enforces `siteHosts` on every hop it takes, including the
  // very first one, so this call alone covers "the script itself is on the
  // [removed when published: a note that named a real site or a private business detail]
  const script = await guardedFetch(scriptUrl, siteHosts, fetchImpl, lookup, deps.signal);
  if (!script.ok) return script;

  const rawMapUrl = extractSourceMappingUrl(script.text);
  if (!rawMapUrl) return { ok: false, reason: 'script carries no sourceMappingURL' };

  if (rawMapUrl.startsWith('data:')) {
    // Fix round 1, Task 17: an inline map is never itself fetched (nothing
    // for `guardedFetch` to judge), so it is only ever as trustworthy as the
    // response that carried it. `guardedFetch` already guarantees
    // `script.finalUrl` is on `siteHosts` — this re-checks it explicitly,
    // as a second, independent gate rather than an assumption borrowed from
    // the function above.
    const finalHost = hostOfAbsolute(script.finalUrl);
    if (!finalHost || !siteHosts.includes(finalHost)) {
      return { ok: false, reason: `${script.finalUrl} is not on the workspace's own site` };
    }
    const decoded = decodeDataUri(rawMapUrl);
    if (decoded === null) return { ok: false, reason: 'unreadable inline source map' };
    if (decoded.length > MAX_STREAM_BYTES) return { ok: false, reason: 'inline source map exceeds the size cap' };
    return { ok: true, map: decoded };
  }

  let mapUrl: string;
  try {
    mapUrl = new URL(rawMapUrl, script.finalUrl || scriptUrl).toString();
  } catch {
    return { ok: false, reason: 'sourceMappingURL is not a valid URL' };
  }

  const map = await guardedFetch(mapUrl, siteHosts, fetchImpl, lookup, deps.signal);
  if (!map.ok) return map;
  return { ok: true, map: map.text };
}
