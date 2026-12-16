/**
 * A per-sender, fixed one-minute window, in memory — the same limiter the two
 * ingest lanes carry (`heatmap/ingest.mjs`, `replay/ingest.mjs`), here for the
 * sign-in doors, which had none.
 *
 * This is a COST, not a cap: each instance keeps its own counters, so N
 * instances mean N times the ceiling and a cold start resets the window. It
 * costs the request nothing (no database write — a Postgres-backed limiter on a
 * door that does no I/O would turn a flood into database load). The ceiling that
 * holds across instances belongs at the edge: a Vercel WAF rate-limit rule.
 */
const RATE_KEY = '__cvlStagingSignInRate__';
const g = globalThis;

export function resetRateLimitForTesting() {
  g[RATE_KEY] = new Map();
}

/** Past this many keys, past windows are swept (once per window); at twice it, the oldest key goes. */
const SWEEP_AT = 10_000;
const MAX_KEYS = 2 * SWEEP_AT;
/** Longest key kept: a real one is a lane, a 128-char public key and an address. */
const MAX_KEY_LENGTH = 256;

/**
 * `store` names the Map: each ingest lane keeps its own (heatmap, replay), so a flood on one cannot evict another's
 * counters.
 */
export function rateLimit(key, limitPerMin, now = Date.now(), store = RATE_KEY) {
  if (!g[store]) g[store] = new Map();
  const m = g[store];
  // CVL-462 row 23 (NV-14): a caller-chosen key is part of most keys; it is cut to a bounded length, so a flood
  // cannot park megabytes per entry. Two keys that share 256 characters share a budget, which only costs the sender.
  if (key.length > MAX_KEY_LENGTH) key = key.slice(0, MAX_KEY_LENGTH);
  const windowMs = 60_000;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  // At most one sweep per window: a flood of fresh keys inside one window frees nothing, and
  // re-walking the map on every call would slow every door that shares it (review of #600).
  if (m.size > SWEEP_AT && m.sweptWindow !== windowStart) {
    m.sweptWindow = windowStart;
    for (const [k, r] of m) if (r.windowStart !== windowStart) m.delete(k);
  }
  const rec = m.get(key);
  if (!rec || rec.windowStart !== windowStart) {
    // CVL-462 row 23 (NV-13/14): the sweep frees nothing inside one window, so the map is capped too: the oldest key
    // out (a Map keeps insertion order), one delete per new key: bounded, not constant (V8's keys() walks the deleted
    // [removed when published: a note that named a real site or a private business detail]
    // fresh keys can evict a live counter and so reset it; the per-address bucket on every keyed lane bounds that
    // flood. Edge rule if it matters.
    if (!rec && m.size >= MAX_KEYS) m.delete(m.keys().next().value);
    m.set(key, { windowStart, count: 1 });
    return { ok: true };
  }
  if (rec.count >= limitPerMin) {
    return { ok: false, retryAfter: Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000)) };
  }
  rec.count++;
  return { ok: true };
}

/**
 * The sender, as the PLATFORM reports it — `x-real-ip` (Vercel) or
 * `cf-connecting-ip` (Cloudflare), never X-Forwarded-For. With neither, one
 * constant key: the door is throttled as a whole, which over-throttles rather
 * than letting an edited header reset the budget.
 */
export function clientIp(req) {
  const h = req.headers ?? {};
  return String(h['x-real-ip'] ?? h['cf-connecting-ip'] ?? 'unknown');
}

/** OAuth starts and callbacks per sender per minute. A real sign-in is one of
 *  each; the number matches the admin door's SIGN_IN_LIMIT_PER_MINUTE. */
export const SIGN_IN_RATE_PER_MIN = 20;
