import { domainToASCII } from 'node:url';
import { getDb, spendQuota } from '@convertlyft/db';
/**
 * Per-key rate limit, fixed one-minute window, in-memory (docs/STORAGE.md
 * slice 5). globalThis-pinned so Next's per-route module graphs share one
 * counter.
 *
 * WHAT THIS IS AND IS NOT (CVL-25 / M3). The Map lives in ONE process. On a
 * multi-instance deployment each instance keeps its own counters, so N
 * instances mean N times the configured ceiling, and a restart resets every
 * window. That makes this a COST, not a cap: it raises the price of a flood
 * and buys time, and it is the only thing standing between an unauthenticated
 * endpoint and an unbounded write. Anywhere the ceiling has to actually hold —
 * a paid quota, a lockout — it must be backed by Redis or Postgres instead.
 * Said here rather than in a ticket, because every caller inherits it.
 */
const GLOBAL_KEY = '__convertlyftRate__';
const g = globalThis as Record<string, unknown>;

interface Rec { windowStart: number; count: number }

function store(): Map<string, Rec> {
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = new Map<string, Rec>();
  return g[GLOBAL_KEY] as Map<string, Rec>;
}

/** Test seam, same shape as setDbForTesting: the Map is process-wide, so
 *  without this one test's attempts spend the next test's budget. */
export function resetRateLimitsForTesting(): void {
  store().clear();
  sweptWindow = -1;
  sharedEpoch += 1;
}

/** Bumped by resetRateLimitsForTesting so a test's database counts start
 *  fresh too. Always 0 in production, so every instance shares one key. */
let sharedEpoch = 0;

export type LimitResult = { ok: true } | { ok: false; retryAfter: number; unavailable?: true };

/** H8: what a database that cannot answer reads as — a refusal, never a pass. */
const UNAVAILABLE = { ok: false, retryAfter: 30, unavailable: true } as const;

/**
 * `rateLimit` plus a row in api_quota that EVERY instance spends from. The Map
 * alone was per instance and forgot on a cold start, so a brute force spread
 * over instances never met the ceiling (audit 2026-10-10). The in-process
 * check runs first.
 *
 * H8 (SPEED-SCALE-BUILD): a database that cannot be reached FAILS CLOSED
 * (`unavailable: true`), which the auth doors answer with a 503. Failing open
 * turned a database blip into unlimited password guesses.
 */
export async function sharedRateLimit(
  key: string,
  limitPerMin: number,
  now: number = Date.now(),
): Promise<LimitResult> {
  const local = rateLimit(key, limitPerMin, now);
  if (!local.ok) return local;
  try {
    const spent = await spendQuota((await getDb()).rawDriver(), `rl:${sharedEpoch}:${key}`, [
      { scope: '', bucket: 'minute', limit: limitPerMin },
    ], new Date(now));
    return spent.ok ? { ok: true } : { ok: false, retryAfter: Math.max(1, spent.breach.retryAfter) };
  } catch {
    return UNAVAILABLE;
  }
}

/** One fixed window of `seconds`, as an api_quota credential. Windows align to
 *  UTC epoch slots, so none of these (15 min, 1 h, 1 day) straddles a UTC day
 *  and the row's `day` bucket never splits one. */
function windowCredential(key: string, seconds: number, now: number): string {
  return `win:${sharedEpoch}:${key}:${seconds}:${Math.floor(now / 1000 / seconds)}`;
}

function windowRetryAfter(seconds: number, now: number): number {
  const end = (Math.floor(now / 1000 / seconds) + 1) * seconds;
  return Math.max(1, end - Math.floor(now / 1000));
}

/**
 * H8: a shared ceiling over a window longer than a minute (an hour's reset
 * emails, say). Spends one, then refuses past `limit`. Fails closed.
 */
export async function sharedWindowLimit(key: string, limit: number, seconds: number, now: number = Date.now()): Promise<LimitResult> {
  try {
    const spent = await spendQuota((await getDb()).rawDriver(), windowCredential(key, seconds, now), [
      { scope: '', bucket: 'day', limit },
    ], new Date(now));
    return spent.ok ? { ok: true } : { ok: false, retryAfter: windowRetryAfter(seconds, now) };
  } catch {
    return UNAVAILABLE;
  }
}

/**
 * H8: wrong passwords per sign-in address. 5 in 15 minutes locks it until the
 * window ends; 10 in an hour and 20 in a day lock it longer — the backoff. At
 * 20 a day that is 7,300 guesses a year per address, where a bare 10/min
 * [removed when published: a note that named a real site or a private business detail]
 */
const LOCK_WINDOWS = [
  { seconds: 15 * 60, limit: 5 },
  { seconds: 60 * 60, limit: 10 },
  { seconds: 24 * 60 * 60, limit: 20 },
] as const;

/** Whether this address may try now; refused with the seconds to wait when locked. Fails closed. */
export async function signInLock(key: string, now: number = Date.now()): Promise<LimitResult> {
  try {
    const credentials = LOCK_WINDOWS.map((w) => windowCredential(key, w.seconds, now));
    const rows = await (await getDb()).rawDriver().query<{ credential: string; count: string | number }>(
      `select credential, count from api_quota
        where credential = any($1::text[]) and scope = '' and bucket = 'day'
          and bucket_start = date_trunc('day', $2::timestamptz)`,
      [credentials, new Date(now).toISOString()],
    );
    const counts = new Map(rows.map((r) => [r.credential, Number(r.count)]));
    const locked = LOCK_WINDOWS.filter((w, i) => (counts.get(credentials[i]!) ?? 0) >= w.limit);
    if (locked.length === 0) return { ok: true };
    return { ok: false, retryAfter: Math.max(...locked.map((w) => windowRetryAfter(w.seconds, now))) };
  } catch {
    return UNAVAILABLE;
  }
}

/** Count one wrong password against every lock window. Never throws: a failed
 *  write here must not turn a wrong password into a 500. */
/** H10: wrong passwords for this address in the last 15 minutes (H8's shortest window). 0 when unreadable. */
export async function recentSignInFailures(key: string, now: number = Date.now()): Promise<number> {
  try {
    const w = LOCK_WINDOWS[0];
    const rows = await (await getDb()).rawDriver().query<{ count: string | number }>(
      `select count from api_quota where credential = $1 and scope = '' and bucket = 'day'
          and bucket_start = date_trunc('day', $2::timestamptz)`,
      [windowCredential(key, w.seconds, now), new Date(now).toISOString()],
    );
    return Number(rows[0]?.count ?? 0);
  } catch {
    return 0;
  }
}

export async function recordSignInFailure(key: string, now: number = Date.now()): Promise<void> {
  try {
    await (await getDb()).rawDriver().query(
      `insert into api_quota (credential, scope, bucket, bucket_start, count)
       select c, '', 'day', date_trunc('day', $2::timestamptz), 1 from unnest($1::text[]) as c
       on conflict (credential, scope, bucket, bucket_start) do update set count = api_quota.count + 1`,
      [LOCK_WINDOWS.map((w) => windowCredential(key, w.seconds, now)), new Date(now).toISOString()],
    );
  } catch (error) {
    console.error('sign-in failure not counted:', error);
  }
}

/** The answer an auth door gives a refused limit: 503 when the limiter could not ask, else 429. */
export function limitResponse(limit: Exclude<LimitResult, { ok: true }>): Response {
  const headers = { 'retry-after': String(limit.retryAfter) };
  return limit.unavailable
    ? Response.json({ error: 'sign-in is unavailable for a moment — try again shortly' }, { status: 503, headers })
    : Response.json({ error: 'too many requests' }, { status: 429, headers });
}

/** Past this many keys, past windows are swept (once per window); at twice it, the oldest key goes. */
const SWEEP_AT = 10_000;
const MAX_KEYS = 2 * SWEEP_AT;
/** Longest key kept: a real one is a lane, a public key and an address. */
const MAX_KEY_LENGTH = 256;
let sweptWindow = -1;

export function rateLimit(key: string, limitPerMin: number, now: number = Date.now()): { ok: true } | { ok: false; retryAfter: number } {
  // CVL-462 row 23 (NV-14): the workspace key in most keys is the caller's choice; cut to a bounded length, so a
  // flood cannot park megabytes per entry. Keys that share 256 characters share a budget, costing only the sender.
  if (key.length > MAX_KEY_LENGTH) key = key.slice(0, MAX_KEY_LENGTH);
  const windowMs = 60_000;
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const m = store();
  // CVL-462 row 23 (NV-13): at most one sweep per window. A flood of fresh keys inside one window frees nothing, and
  // walking the map on every call made every later call, any tenant's, an O(n) walk.
  if (m.size > SWEEP_AT && sweptWindow !== windowStart) {
    sweptWindow = windowStart;
    for (const [k, r] of m) if (r.windowStart !== windowStart) m.delete(k);
  }
  const rec = m.get(key);
  if (!rec || rec.windowStart !== windowStart) {
    // The sweep frees nothing inside one window, so the map is capped too: the oldest key out (a Map keeps insertion
    // order), one delete per new key: bounded, not constant (V8's keys() walks the deleted slots ahead of the oldest live
    // [removed when published: a note that named a real site or a private business detail]
    // live counter and so reset it; the per-address bucket on the ingest lane bounds that flood. Edge rule if it matters.
    if (!rec && m.size >= MAX_KEYS) m.delete(m.keys().next().value!);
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
 * CVL-612 P-10: the key of a per-address MAIL budget — one mailbox, one budget. A `+tag` reaches the same inbox, and
 * a Unicode compatibility form or a combining mark (the dotted capital I lowercases to `i` plus a dot) is the same
 * [removed when published: a note that named a real site or a private business detail]
 * Gmail ignores dots and answers googlemail.com too (review of #1881: 256 dot forms of one 9-letter inbox), so for it
 * the dots go and the domain is gmail.com; any other domain's dots are other mailboxes. The domain is the one mail goes
 * to: its IDNA form, with no trailing dot (`ｇｍａｉｌ.com` and `gmail.com.` are gmail.com; review of #1881 round 2).
 * Only budgets fold: the account is still the address as typed.
 */
export function mailboxKey(email: string): string {
  const lower = email.toLowerCase();
  const at = lower.lastIndexOf('@');
  if (at <= 0) return lower;
  const typed = lower.slice(at + 1);
  const domain = (domainToASCII(typed) || typed).replace(/\.+$/, '');
  const gmail = domain === 'gmail.com' || domain === 'googlemail.com';
  const local = lower.slice(0, at).normalize('NFKD').replace(/\p{M}/gu, '').replace(/\+.*$/, '');
  return gmail ? `${local.replace(/\./g, '')}@gmail.com` : `${local}@${domain}`;
}

/**
 * The client's address, as the PLATFORM reports it — never the leftmost
 * X-Forwarded-For entry (CVL-25 / M3).
 *
 * The waitlist keyed on `x-forwarded-for.split(',')[0]`, which is the value
 * the CLIENT sent: rotating one header gave 25 of 25 accepted where a fixed
 * address gave 20 accepted and 5 refused. A per-request budget an attacker can
 * reset by editing a header is not a budget.
 *
 * `x-real-ip` (Vercel, nginx) and `cf-connecting-ip` (Cloudflare) are written
 * by the proxy in front of us, overwriting whatever the client claimed. Those
 * are the only headers read. X-Forwarded-For is NOT consulted at all, in any
 * position: every entry in it is forgeable unless you know exactly how many
 * trusted hops are in front of you, and a rule that is right on Vercel and
 * wrong behind a bare nginx is a rule nobody can check.
 *
 * With no proxy header the key is a CONSTANT, so the endpoint is throttled as
 * a whole. That over-throttles rather than under-throttles, which is the right
 * way for this to be wrong: it cannot be turned off by editing a request.
 */
export function clientIp(req: Request): string {
  const direct = req.headers.get('x-real-ip') ?? req.headers.get('cf-connecting-ip');
  return direct && direct.trim().length > 0 ? direct.trim() : 'unknown';
}
