import pg from 'pg';
import { findWorkspaceByPublicKey, ingestWritePool, isPublicKeyShape } from '../_lib/workspace-key.mjs';
import { recGapLine } from '../_lib/rec-gap.mjs';
import { clientIp, rateLimit, resetRateLimitForTesting } from '../_lib/rate-limit.mjs';

// CVL-968 (a): this function's database waits count as '/api/replay/rec' (pool-wait.mjs), from the route file, never the URL.
globalThis.__cvlPoolKind = '/api/replay/rec';

/**
 * POST /api/replay/rec?k=<public key>&s=<session id> — E4 of
 * docs/design/SPEED-SCALE-BUILD.md: what our recorder fork (/rec.js) uploads.
 *
 * The body is the recorder's gzip payload, sent as text/plain so the browser
 * never preflights. It is bounded before and after gunzip, re-scrubbed with the
 * recorder's own rules, and written to the private `replays` bucket — one
 * object per upload, no per-chunk transaction (packages/db/src/rec-ingest.ts).
 *
 * The answer is plain text, which is what the recorder reads: empty to carry
 * on, `END` to stop recording this page (switched off, paused, past a cap, an
 * unknown or revoked key). A 4xx also stops it; a 5xx is retried up to 3 times,
 * after 2 s, 8 s and 32 s, each ±25% (vendor/clarity-js upload.ts backoff).
 */

const CORS = { 'access-control-allow-origin': '*' };
/**
 * Two buckets, both per minute, in the shared in-memory limiter (_lib/rate-limit.mjs).
 *
 * What one visitor's recorder sends (clarity-js upload.ts delay(), measured by Tech Debt
 * 2026-10-14): a steady reader ~10 uploads in its first minute, then ~2 a minute; a fast
 * page-hopper peaks near 48 a minute; an idle tab only its one-minute ping.
 *
 * - Per sender + session: 120. One real visitor never gets near it.
 * - Per sender, any session or key: 1,200 — the abuse ceiling, because session ids and keys
 *   are the caller's to choose (audit N4). 40 readers in their first minute, or ~25 hoppers,
 *   behind one office or carrier address all still record. Storage is bounded separately by
 *   the 2,000-uploads and 200-pages caps per recording.
 */
export const REC_SESSION_RATE_PER_MIN = 120;
export const REC_IP_RATE_PER_MIN = 1200;
/** The tag's session id is a UUID. Anything else — `..`, `.`, an encoded slash —
 *  is refused before it can become a Storage path segment (audit N2: `s=..`
 *  wrote outside the tenant's `rec/<ws>/` prefix). */
export const REC_SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

let runtimeOverride = null;
let modules = null;

/** Test seam: inject { decodeRecUpload, storeRecUpload, isBotUserAgent, isDatacenterAddress, isGoogleBotAddress?, originAllowed, admission, visitorSampled, store, driver, maxUploadBytes, now?, storeDeadlineMs?, signal? }. */
export function setRecRuntimeForTesting(injected) {
  runtimeOverride = injected;
}

function pgDriver(pool) {
  return {
    query: async (sql, params = []) => (await pool.query(sql, params)).rows,
    exec: async (sql, params = []) => {
      await pool.query(sql, params);
    },
    transaction: () => {
      throw new Error('this lane writes no transactions');
    },
  };
}

/** The upload's page (the envelope's last field), tested as the tag tests skip: the pathname, before any `#`. */
function uploadSkipped(rules, upload) {
  if (!rules) return false;
  try {
    return rules.skip(new URL(String(upload.e[11])).pathname);
  } catch {
    return false; // an unreadable address names no page
  }
}

async function loadRuntime() {
  if (runtimeOverride) return runtimeOverride;
  if (!modules) {
    const [rec, ua, storeMod, origin, dc, google, usage, paid, paths, errors] = await Promise.all([
      import('../../vendor/db/rec-ingest.mjs'),
      import('../../vendor/db/ua-denylist.mjs'),
      import('../../vendor/db/replay-store.mjs'),
      import('../../vendor/db/ingest-origin.mjs'),
      import('../../vendor/db/datacenter-ip.mjs'),
      import('../../vendor/db/google-ip.mjs'),
      import('../../vendor/db/usage-counters.mjs'),
      import('../../vendor/db/paid-plans.mjs'),
      import('../../vendor/db/recording-paths.mjs'),
      import('../../vendor/db/server-errors.mjs'),
    ]);
    modules = {
      decodeRecUpload: rec.decodeRecUpload,
      storeRecUpload: rec.storeRecUpload,
      maxUploadBytes: rec.REC_MAX_UPLOAD_BYTES,
      isBotUserAgent: ua.isBotUserAgent,
      isDatacenterAddress: dc.isDatacenterAddress,
      isGoogleBotAddress: google.isGoogleBotAddress,
      originAllowed: origin.originAllowed,
      admission: (driver, workspaceId) => usage.replayAdmission(driver, workspaceId, { enforce: paid.PAID_PLANS_OPEN }),
      visitorSampled: rec.visitorSampled,
      pathRulesFrom: paths.pathRulesFrom,
      store: storeMod.replayStoreFromEnv(process.env, { timeoutMs: REC_STORE_TIMEOUT_MS }),
      signal: (name, context, warning) => errors.captureSignalThrottled('web', name, context, { warning }),
    };
  }
  // CVL-462 (c2): the writes go on cvl_ingest's own pool once INGEST_DB_PASSWORD is set (workspace-key.mjs, 0543).
  return { ...modules, driver: pgDriver(ingestWritePool('rec1')) };
}

/**
 * CVL-388 (every visit recorded): the replay admission (state, rate) per workspace, memoised per instance for
 * ADMISSION_TTL_MS, so a pause reaches early uploads within a minute at one read a minute a site.
 */
export const ADMISSION_TTL_MS = 60_000;
const admissions = new Map();
/**
 * CVL-513(c) (prod 10-15..10-26): 273 real visitors' uploads were answered 503 in bursts that match database incidents
 * (10-17 05Z pool-busy, 10-23 19Z CVA-60, a deploy at 10-24 17:41Z): the key lookup threw. A lookup that throws now
 * uses the key's last row read, for at most WORKSPACE_LKG_MS; any answer the database does give replaces it at once,
 * so a revoked or switched-off key is only ever late by an outage, never by a cache.
 */
export const WORKSPACE_LKG_MS = 10 * 60_000;
const lastKnown = new Map();
/**
 * 332 uploads from ad-review and link-scanner renderers stopped mid-body and were held to Vercel's 300 s (504). An IDLE
 * limit: reset by every chunk, so a slow connection that keeps sending is never cut (review of #1666); a body that
 * stops arriving is answered 503, which the recorder retries (a 4xx would end the page's whole recording).
 */
export const REC_BODY_TIMEOUT_MS = 20_000;
/** CVL-513 (review of #1666): a body that keeps trickling resets the idle limit forever; the whole read ends here, 503. */
export const REC_BODY_TOTAL_MS = 120_000;
/**
 * Each Storage attempt, so three attempts and their backoff end well inside the function's limit: 3 × 35 s plus 1 s
 * and 3 s (replay-store.ts put) is 109 s a call, against 300 s, and the answer comes sooner, at REC_STORE_DEADLINE_MS.
 * 35 s since 2026-11-04: from 16:31Z a Supabase Storage slowdown had uploads taking up to 19.9 s, and at 20 s an
 * attempt a slow put that would have landed was cut and answered 503 store_failed.
 */
export const REC_STORE_TIMEOUT_MS = 35_000;
/**
 * CVL-497: the WHOLE store step answers 503 at 45 s (30 s until the 2026-11-04 Storage slowdown; above one 35 s
 * attempt, so a slow put that lands is stored). One upload makes several Storage calls in a row (new CSS blobs,
 * then the upload), each with its own attempts, so a Storage that stalls instead of failing could still add up past
 * the platform's 300 s (seven uploads on 2026-10-26 06:09Z). At 45 s the recorder's retries (2 s, 8 s, 32 s, ±25%)
 * land while the visitor is still on the page; the recorder keeps one upload in flight, so a held one blocks the rest
 * of the visit. A retry is safe: every put is an x-upsert. With the body read (at most REC_BODY_TOTAL_MS) the answer
 * comes by 165 s.
 */
export const REC_STORE_DEADLINE_MS = 45_000;
/**
 * CVL-1002 (b) (CVA-158, 24 Nov: Storage's queue fell behind, uploads took up to 40 s, and our 35 s attempt answered 503
 * for writes Storage then finished). After the upload's own put passes its attempt limit (rec-ingest.ts RecPutTimedOut),
 * one check asks Storage what it holds at that key: from this long before the step's deadline, so a late write has had
 * the time, for at most REC_LATE_CHECK_MS, so the answer still comes before the deadline. The same size and S3 etag as
 * the bytes sent answer success (signal replay.rec.landed_late); anything else is the 503 it was.
 */
export const REC_LATE_CHECK_BEFORE_MS = 4_000;
export const REC_LATE_CHECK_MS = 3_000;

/** CVL-1002 (b): a put that timed out, answered as stored only when Storage holds exactly the bytes sent at its key. */
async function landedLate(runtime, workspaceId, bytes, error, checkFrom) {
  if (error?.name !== 'RecPutTimedOut') throw error;
  await checkFrom;
  let timer;
  const limit = new Promise((resolve) => { timer = setTimeout(() => resolve(null), REC_LATE_CHECK_MS); });
  const held = await Promise.race([runtime.store.info(error.path).catch(() => null), limit]).finally(() => clearTimeout(timer));
  if (!held || held.size !== error.size || held.etag !== error.etag) throw error;
  try {
    runtime.signal?.('replay.rec.landed_late', { workspace: String(workspaceId).slice(0, 8), bytes }, true);
  } catch {
    // never changes the answer
  }
  return error.result;
}
export function resetAdmissionsForTesting() {
  lastKnown.clear();
  admissions.clear();
}
async function admissionOf(runtime, workspaceId, now) {
  const hit = admissions.get(workspaceId);
  if (hit && now - hit.at < ADMISSION_TTL_MS) return hit.policy;
  let policy;
  try {
    policy = await runtime.admission(runtime.driver, workspaceId);
  } catch (cause) {
    // The config endpoint's rule: a failed read answers on (tracker-config.mjs); the caps still hold below.
    console.error('[cvl-rec-ingest] admission read failed; answering on:', cause?.message ?? cause);
    policy = { state: 'on', rate: 1 };
  }
  admissions.set(workspaceId, { at: now, policy });
  return policy;
}

function answer(res, status, text = '', extra = {}) {
  res.statusCode = status;
  for (const [k, v] of Object.entries({ ...CORS, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...extra })) {
    res.setHeader(k, v);
  }
  res.end(text);
}

/**
 * CVL-569: every answer that is not a 200 is a named platform signal, `replay.rec.<branch>` (server-errors.ts
 * captureSignalThrottled: one capture per class per instance per minute, then one carrying the count), so a refused or
 * failed upload is seen without a per-hit store. A 4xx is the sender's and is a warning; a 5xx is ours. The context
 * is the status and a size at most: never the key, the session, an address or the body. A signal never changes the
 * answer.
 */
function refuse(runtime, res, status, text, branch, context = {}, extra = {}) {
  try {
    runtime?.signal?.(`replay.rec.${branch}`, { status, ...context }, status < 500);
  } catch {
    // the answer goes out whatever the signal does
  }
  return answer(res, status, text, extra);
}

/** CVL-569: why the recorder gave an upload up (vendor/clarity-js upload.ts dropped()); anything else is ignored. */
// trimmed: CVL-780. The `_parked` three (CVL-780 Step 2): a last upload the page parked for the next page, per body.
// too_large: CVL-932, one event past this lane's raw-body cap; the page never sends it and stops recording.
const DROP_REASONS = new Set(['retries', 'network', 'refused', 'beacon', 'beacon_refused', 'trimmed', 'beacon_refused_parked', 'network_parked', 'trimmed_parked', 'too_large']);
/** CVL-569: the 5xx a retry's upload got before (upload.ts answered()): status, the Response's type, service worker 0/1/2, ms. */
const PREV = /^(5\d\d)\.(basic|cors|default|error|opaque|opaqueredirect)\.([012])\.(\d{1,7})$/;

/** The shared in-memory limiter (_lib/rate-limit.mjs, as asset.mjs uses). */
export function resetRecRateForTesting() {
  resetRateLimitForTesting();
}

const TOO_LARGE = Symbol('too large');
const TIMED_OUT = Symbol('timed out');
function readRawBody(req, max, timeoutMs, totalMs) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        clearTimeout(total);
        resolve(value);
      }
    };
    let timer = setTimeout(() => finish(TIMED_OUT), timeoutMs);
    const total = setTimeout(() => finish(TIMED_OUT), totalMs);
    req.on('data', (chunk) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(TIMED_OUT), timeoutMs);
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > max) return finish(TOO_LARGE);
      chunks.push(buf);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
}

// CVL-780 (Orch GO, 9 Nov): a bad upload's browser, family and major version only (packages/tracker/src/tracker.ts's
// rules, in its order). The user-agent itself is read here and never kept.
const BROWSERS = [['edge', /EdgiOS\/(\d{1,4})/], ['chrome', /CriOS\/(\d{1,4})/], ['firefox', /FxiOS\/(\d{1,4})/], ['edge', /Edg\/(\d{1,4})/],
  ['opera', /OPR\/(\d{1,4})|Opera/], ['chrome', /Chrome\/(\d{1,4})/], ['firefox', /Firefox\/(\d{1,4})/], ['ios_webview', /FBAN|FBAV|Instagram/],
  ['safari', /(?:Version\/(\d{1,4})[^]*)?Safari\//]];
function browserOf(ua) {
  const text = String(ua ?? '').slice(0, 512);
  for (const [browser, re] of BROWSERS) {
    const m = re.exec(text);
    if (m) return { browser, browser_major: m[1] ? Number(m[1]) : null };
  }
  return { browser: 'other', browser_major: null };
}

export default async function handler(req, res) {
  const method = (req.method ?? 'POST').toUpperCase();
  if (method === 'OPTIONS') {
    return answer(res, 204, '', { 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type' });
  }
  if (method !== 'POST') return refuse(await loadRuntime(), res, 405, 'this endpoint answers POST', 'method_not_allowed', {}, { allow: 'POST, OPTIONS' });

  const runtime = await loadRuntime();
  const url = new URL(req.url ?? '/', 'http://localhost');
  const key = url.searchParams.get('k');
  const sessionId = url.searchParams.get('s') ?? '';
  if (!isPublicKeyShape(key) || !REC_SESSION_ID.test(sessionId)) return refuse(runtime, res, 400, 'k and s are required; s is [A-Za-z0-9_-]{1,64}', 'bad_address');
  // Bots are never recorded; END so a crawler's recorder stops at once. A cloud or
  // hosting address is a bot too (R3, packages/db/src/datacenter-ip.ts), and so is one in Google's published crawler or
  // user-triggered fetcher ranges (CVL-569, owner Q45b: link scanners whose own network answered our uploads 504).
  const ip = clientIp(req);
  if (runtime.isBotUserAgent(String(req.headers?.['user-agent'] ?? '')) || runtime.isDatacenterAddress(ip) || runtime.isGoogleBotAddress?.(ip)) return answer(res, 200, 'END');

  // Before the database: a flood from one sender never reaches the key lookup —
  // first per sender across all keys and sessions (N4), then per sender and session.
  const now = runtime.now ? runtime.now() : Date.now();
  const rl = rateLimit(`rec-ip|${ip}`, REC_IP_RATE_PER_MIN, now);
  const rk = rl.ok ? rateLimit(`rec-s|${ip}|${sessionId}`, REC_SESSION_RATE_PER_MIN, now) : rl;
  if (!rk.ok) return refuse(runtime, res, 429, 'rate limited', 'rate_limited', { bucket: rl.ok ? 'session' : 'sender' }, { 'retry-after': String(rk.retryAfter) });

  // CVL-569: the recorder's report that it gave an upload up, once per reason a page (upload.ts dropped()): a named
  // signal, `replay.rec.client_dropped.<reason>`, with its numbers and the site's id (8 characters, as tag.error names
  // it); nothing is stored. Only for a site the upload lane would take (a known key, not revoked, ingest and replay on,
  // the page on the site: review of #1874), so a made-up or switched-off one adds nothing. Only `retries` (our 5xx
  // outlasting every attempt) is an error, which pages: every other drop is a warning, for the daily digest (CVL-780,
  // CVA-120: a page's last upload the browser would not send paged 6 times in 5 days at ~3% of recordings; our own 4xx
  // is already a warning from refuse()). The key's row an upload just read here is used again (no query).
  const drop = url.searchParams.get('drop');
  if (drop !== null) {
    let site = null;
    try {
      const known = lastKnown.get(key);
      site = !DROP_REASONS.has(drop) ? null : known && now - known.at <= WORKSPACE_LKG_MS ? known.row : await findWorkspaceByPublicKey(key);
    } catch {
      site = null; // the database is down: the report is lost with it
    }
    const recorded = site && !site.public_key_revoked_at && !site.ingest_disabled_at && site.replay_enabled === true
      && runtime.originAllowed(req.headers?.origin ?? null, site.site_url ?? null);
    if (recorded) {
      const n = (name, max) => {
        const v = Number(url.searchParams.get(name));
        return Number.isInteger(v) && v >= 0 && v <= max ? v : null;
      };
      const context = { status: n('status', 599), bytes: n('bytes', 50_000_000), attempts: n('attempts', 10), elapsed_ms: n('ms', 3_600_000), workspace: String(site.id).slice(0, 8) };
      // CVL-780: the recorder's own keepalive bytes in flight beside the send; a tag from before it sends none (not a 0).
      if (url.searchParams.has('inflight')) context.inflight = n('inflight', 50_000_000);
      try {
        runtime.signal?.(`replay.rec.client_dropped.${drop}`, context, drop !== 'retries');
      } catch {
        // never changes the answer
      }
    }
    return answer(res, 204);
  }

  // The key BEFORE the body (N4): an unknown or switched-off site costs one
  // indexed select, never a 2 MB read, a 10 MB gunzip and a scrub.
  let workspace;
  try {
    workspace = await findWorkspaceByPublicKey(key);
    if (workspace) lastKnown.set(key, { at: now, row: workspace });
    else lastKnown.delete(key);
  } catch (cause) {
    const known = lastKnown.get(key);
    if (!known || now - known.at > WORKSPACE_LKG_MS) {
      console.error('[cvl-rec-ingest] workspace lookup failed:', cause);
      return refuse(runtime, res, 503, 'we could not read that workspace', 'workspace_read_failed');
    }
    console.error('[cvl-rec-ingest] workspace lookup failed; using the row read', Math.round((now - known.at) / 1000), 's ago:', cause?.message ?? cause);
    workspace = known.row;
  }
  if (!workspace || workspace.public_key_revoked_at || workspace.ingest_disabled_at || workspace.replay_enabled !== true) {
    return answer(res, 200, 'END');
  }
  // No rollout list: every site runs /rec.js since #612 (E4/E6), so replay_enabled decides.
  // Audit 1.1: the event lane's rule — another site's page is told END; no Origin
  // or "null" passes (packages/db/src/ingest-origin.ts).
  if (!runtime.originAllowed(req.headers?.origin ?? null, workspace.site_url ?? null)) return answer(res, 200, 'END');
  // CVL-569 (owner, 7 Nov: chase the 504s): the tag's 504s are in no request log of ours, and a Vercel-made error has no
  // CORS header a page could read. A retry names the answer before it; `type` tells a real cross-origin answer (cors)
  // from one a service worker or page script made (default). A warning, for a site this lane takes; it changes nothing.
  const prev = PREV.exec(url.searchParams.get('prev') ?? '');
  if (prev) {
    try {
      runtime.signal?.('replay.rec.client_answered_5xx', { status: Number(prev[1]), type: prev[2], sw: Number(prev[3]), elapsed_ms: Number(prev[4]), workspace: String(workspace.id).slice(0, 8) }, true);
    } catch {
      // never changes the answer
    }
  }
  // CVL-388 (every visit recorded): the tag sends `m=all` when it started this page kept before its config answer
  // (the `rec` hint, lanes.ts). The server is the authority for those: END a paused site, or a visitor `v` outside
  // the site's sample. The per-site daily safety net ENDs every upload in storeRecUpload.
  if (url.searchParams.get('m') === 'all') {
    // Owner 2026-10-20: a site that turned "Record every visit" down keeps only the visits that matter; a tag older
    // than that switch (its CDN copy) still says every visit, and is told END here.
    if (workspace.capture === 'problems') return answer(res, 200, 'END');
    const policy = await admissionOf(runtime, workspace.id, now);
    if (policy.state === 'paused' || !runtime.visitorSampled(url.searchParams.get('v') ?? '', Number(policy.rate))) return answer(res, 200, 'END');
  }
  if (!runtime.store) {
    console.error('[cvl-rec-ingest] no replay store: SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY unset');
    return refuse(runtime, res, 503, 'recordings cannot be stored right now', 'no_store');
  }

  const raw = await readRawBody(req, runtime.maxUploadBytes, runtime.bodyTimeoutMs ?? REC_BODY_TIMEOUT_MS, runtime.bodyTotalMs ?? REC_BODY_TOTAL_MS);
  if (raw === TOO_LARGE) return refuse(runtime, res, 413, 'upload too large', 'too_large');
  if (raw === TIMED_OUT) {
    req.destroy?.();
    return refuse(runtime, res, 503, 'the upload stopped arriving', 'body_stalled');
  }
  if (!raw || raw.length === 0) return refuse(runtime, res, 400, 'empty body', 'empty_body');
  const decoded = runtime.decodeRecUpload(new Uint8Array(raw));
  // CVL-780: which of decodeRecUpload's four fixed checks refused it (no visitor data in it). For a body gunzip refused:
  // the upload's session id (CVL-882; until then its first 4 bytes, never more of the body), the declared length
  // against the bytes read, zlib's code, whether a page sent it late, and the site's 8-character id, so a cut-off body,
  // a non-gzip one and a corrupt one are told apart, and who sends them (live read 9 Nov: whole bodies starting 1f08).
  // Then the browser (family and major, never the user-agent) and the share of the body's bytes at 0x80 or above:
  // deflate is about half, so near 0 is a hop that strips them (trace 9 Nov: every live head lost its 0x8b).
  if (!decoded.ok) {
    const mangled = raw[0] === 0x1f && raw[1] === 0x08;
    let high = 0;
    if (decoded.zlib !== undefined) for (const b of raw) if (b >= 0x80) high++;
    const diag = decoded.zlib === undefined ? {} : {
      // CVL-882 (Orch GO A, 11 Nov): the upload's own session id (checked against REC_SESSION_ID above) in head's place, so
      // one visitor failing upload after upload is told from many; head read 1f8b0800 on every live real-gzip capture.
      s: sessionId,
      content_length: /^\d{1,9}$/.test(String(req.headers?.['content-length'] ?? '')) ? Number(req.headers['content-length']) : null,
      zlib: decoded.zlib,
      // CVL-882 (a) (Orch, 12 Nov): a gzip-looking body (1f first) zlib calls corrupt carries its first 16 bytes as hex,
      // the 10-byte header and the start of the deflate stream, in `late`'s place: `late` has no reader and the row holds
      // the 12 keys the sink keeps (platform-sinks.ts:398). Text re-encoded as UTF-8 shows ef bf bd where 8b was. A body
      // that does not start 1f carries none (it may be a visitor's text), and a 1f08 one is text_mangled (its name says).
      ...(decoded.zlib === 'Z_DATA_ERROR' && raw[0] === 0x1f && !mangled
        ? { head: Buffer.from(raw.subarray(0, 16)).toString('hex') }
        : { late: url.searchParams.get('late') === '1' ? 1 : 0 }),
      workspace: String(workspace.id).slice(0, 8),
      ...browserOf(req.headers?.['user-agent']),
      high_bytes: Math.round((high / raw.length) * 100) / 100,
    };
    if (decoded.zlib === undefined) return refuse(runtime, res, decoded.status, decoded.error, 'bad_upload', { bytes: raw.length, error: decoded.error });
    // CVL-780 (b) (Orch ruling 10 Nov): a body starting 1f 08 is gzip with its 0x8b gone: sender-side damage, cause
    // unproven; it fits a tool re-sending the body as a UTF-8 string, which skips every invalid byte. Its own signal,
    // with the upload's session id (`s`, checked above) for the visit-level read; head and zlib go, the name says both.
    const context = { bytes: raw.length, ...diag };
    if (mangled) delete context.zlib;
    // CVL-780 (a′, Orch OK 10 Nov): with the diag, `status` and `error` stay out of the signal. zlib is set only on
    // rec-ingest's 400 "not a gzip upload", so both say nothing, and with them the stored context was 14 keys:
    // capContext keeps 12 (server-errors.ts CONTEXT_MAX_KEYS, the sink parser's limit too), so high_bytes and the
    // throttle's `count` (platform-sinks.ts occurrences()) were cut. Now 12: signal, level, these 9, count.
    try {
      runtime?.signal?.(mangled ? 'replay.rec.text_mangled' : 'replay.rec.bad_upload', context, decoded.status < 500);
    } catch {
      // the answer goes out whatever the signal does
    }
    return answer(res, decoded.status, decoded.error);
  }
  // CVL-462 (D31): a page the site skips is never stored, whatever sent it (a stale or edited tag; the current one
  // stops before a skipped page, so its last upload still names the page it came from). Dropped with an empty answer,
  // never END: END stops the recorder for the rest of the visit, and the visit carries on after the skipped page.
  if (uploadSkipped(runtime.pathRulesFrom({ skip_paths: workspace.skip_paths, mask_paths: workspace.mask_paths }), decoded.upload)) {
    return answer(res, 200, '', { 'x-cvl-reason': 'skipped page' }); // as the heatmap lane's reason; the body stays empty
  }

  try {
    // ponytail: the race answers early; the stalled store work ends by itself within its own per-call limits.
    let timer;
    let checkTimer;
    const deadlineMs = runtime.storeDeadlineMs ?? REC_STORE_DEADLINE_MS;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('store step passed its time limit')), deadlineMs);
    });
    // CVL-1002 (b): when a check of a timed-out put may start, on the deadline's own clock.
    const checkFrom = new Promise((resolve) => { checkTimer = setTimeout(resolve, Math.max(0, deadlineMs - REC_LATE_CHECK_BEFORE_MS)); });
    // CVL-447: the store asks whether the site is paused only for a NEW recording, so the pause holds whatever the tag
    // sent (an upload without m=all too) and an upload that continues a recording reads nothing.
    const paused = async () => (await admissionOf(runtime, workspace.id, now)).state === 'paused';
    const work = runtime.storeRecUpload(runtime.driver, runtime.store, workspace.id, sessionId, decoded, { paused })
      .catch((error) => landedLate(runtime, workspace.id, raw.length, error, checkFrom));
    const result = await Promise.race([work, deadline]).finally(() => { clearTimeout(timer); clearTimeout(checkTimer); });
    // CVL-499 S4: a stylesheet named by its marker that this site does not hold: 409 with those hashes (never whether
    // another site holds one), and the tag sends the upload again in full. Only a tag that names sheets meets it.
    if (result.missing) return answer(res, 409, result.missing.join(','));
    // CVL-499 S4: the sheets this upload stored or named, for the tag to name next time. A tag from before reads only an
    // END or UPGRADE line (clarity upload.ts response), so a `css:` line is nothing to it.
    // CVL-780 Step 2: a body a page parked, sent by the next page (&late=1), counted once stored, per body (review R1).
    if (result.stored && url.searchParams.get('late') === '1') {
      try {
        runtime.signal?.('replay.rec.late_delivered', { workspace: String(workspace.id).slice(0, 8) }, true);
      } catch {
        // never changes the answer
      }
    }
    // CVL-1075: the upload gap trial's `gap:<ms>` line (staging/api/_lib/rec-gap.mjs), on every stored upload of a site
    // that has the trial's key; a site without it answers exactly as before.
    if (result.stored) return answer(res, 200, [result.css ? `css:${result.css.join(',')}` : '', recGapLine(workspace.rec_gap, sessionId)].filter(Boolean).join('\n'));
    return answer(res, 200, result.end ? 'END' : '');
  } catch (cause) {
    console.error('[cvl-rec-ingest] store failed:', cause);
    return refuse(runtime, res, 503, 'we could not store that upload', 'store_failed', { bytes: raw.length, deadline: cause?.message === 'store step passed its time limit' });
  }
}
