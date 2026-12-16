// Live stats server for the dashboard preview.
// Binds 127.0.0.1 only; the Supabase credentials never reach the browser —
// the Vite dev server proxies these paths here. Read-only against prod.
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { CRED_FILE, credFileText } from './cred-file.mjs';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { timeConnects } from '../../packages/db/src/pool-wait.mjs'; // CVL-968 (a)
import { AsyncLocalStorage } from 'node:async_hooks';
import { ROOM_REFUSED, noteRoom, windowClass } from '../../packages/db/src/room-load.mjs'; // CVL-966
import {
  LIVE_SQL,
  SUMMARY_SQL,
  ANALYTICS_SQL,
  CONNECTIONS_SQL,
  INSIGHTS_SQL,
  INSTALL_VERIFY_SQL,
  WORKSPACES_SQL,
  summaryWindow,
  trafficWindow,
} from './live-sql.mjs';
import {
  SESSION_ARCHIVED_SQL,
  SESSION_EVENTS_SQL,
  EVENTS_RECENT_SQL,
  EVENTS_RECENT_TIERS,
  PATHS_SQL,
  HEATMAP_META_SQL,
  HEATMAP_SQL,
  REPLAYS_SQL,
  REPLAY_CHUNKS_SQL,
  TEAM_SQL,
  FLAGS_SQL,
  buildFunnelSql,
  buildFunnelStoppedSql,
} from './explore-sql.mjs';
import { DIGESTS_SQL, digestsParams } from './digests-sql.mjs';
import { brotliDecompressSync } from 'node:zlib';
import { refuseArchived } from './rollup-core-sql.mjs'; // CVL-582 S17c
import { REPLAY_LINK_SECONDS, assetTokenFor, packedReplayToResponse, readRecObjects, recUploadsToResponse, restoreRecBlobs, shotHeaders, signRecObjects, sqlAnswer } from './replay-object.mjs';
import { REC_BLOB_HASH } from './rec-assemble.mjs';
import { PICKS_READ_SQL, RECORDED_SHARE_SQL, REPLAY_STATE_SQL, REPLAY_WATCHED_SQL, replaysParams } from './replay-sql.mjs';
import { SESSIONS_DID_KEYS_SQL, SESSIONS_DID_SQL, SESSION_SEARCH_SQL, buildSessionsSql, sessionSearchParams } from './sessions-sql.mjs';
import { STOPPED_BUDGET_MS, readStopped } from './funnel-stopped.mjs';
import { ALERTS_SQL } from './alerts-sql.mjs';
import { WATCH_SQL } from './watch-sql.mjs';
import { SOURCES_SQL, LIKELY_BOTS_SQL } from './sources-sql.mjs';
import { ADVICE_SQL } from './advice-sql.mjs';
import { ERRORS_BADGE_SQL, ERRORS_ROOM_SQL, ERRORS_ROWS_SQL, errorsRowsParams } from './errors-sql.mjs';
import {
  PAGE_TYPES_BADGE_SQL, PAGE_TYPES_REPORT_SQL, PAGE_TYPES_ROOM_SQL, PAGE_TYPES_TAIL_STATE_SQL, TOP_PRODUCTS_SQL, reportWindow, roomTypeParam,
  topProductsParams, withTailBound,
} from './page-types-sql.mjs';
import { INSTALL_LIVE_SQL, LATEST_PAGE_VIEWS_SQL } from './events-recent-sql.mjs';
import { FUNNEL_KEYS_SQL, FUNNEL_LIVE_MAX_PAGEVIEWS, FUNNEL_SIZE_SQL, funnelSpan } from './funnel-keys-sql.mjs';
import { nightCount, readStoredFunnel } from './funnel-daily-sql.mjs';
import { FRICTION_SQL, frictionParams } from './friction-sql.mjs';
import { poolSnapshot, readContext, readRolledUp, readServedLine, rollupReadOn } from './rollup-read.mjs';
import { PAGE_FLOW_SQL, pageFlowSpan } from './page-flow-sql.mjs';
import { PAGE_DETAIL_SQL, PAGES_SQL } from './pages-sql.mjs';
import { HEATMAP_EVIDENCE_SQL, HEATMAP_LIST_SQL, heatmapPath, heatmapSearch } from './heatmap-sql.mjs';
import { HEAT_CLICK_SQL, HEAT_MARKERS_SQL, heatClickParams } from './heat-sql.mjs';
import { VISIT_RULE_NOTE_SQL, noteTtl } from './visit-rule-note-sql.mjs';
import { OVERVIEW_DEADLINE_MS, OVERVIEW_DAY_SQL, overviewWindows, readOverview } from './overview-read.mjs'; // CVL-889 S1
import { SOFTWARE_GRAPHICS_DAY } from './src/dashboard/internals/visitRuleNote.js';
import { REPORT_TZ, REPORT_ZONE_SQL, zoned } from './report-tz-sql.mjs';
import { SUPABASE_SSL } from './supabase-ca.mjs'; // pinned Supabase CA (CVL-SEC-01)
import { poolerConnectionString, refuseProdDbOutsideProduction } from './prod-db-guard.mjs';

// A request without ?ws still needs one workspace to answer about. This used to
// name a tenant, which meant the whole platform had a favourite customer: every
// unparameterised call, and every client that had not chosen yet, read one
// [removed when published: a note that named a real site or a private business detail]
// for the process — and overridable for a deployment that wants a fixed landing
// account. Null until something asks, so boot does not depend on the database.
const DEFAULT_WS_ENV = process.env.CVL_DEFAULT_WORKSPACE ?? null;
let defaultWsCache = null;
async function defaultWorkspace() {
  if (DEFAULT_WS_ENV) return DEFAULT_WS_ENV;
  if (defaultWsCache) return defaultWsCache;
  const { rows } = await pool.query(
    `select w.id from workspaces w
      order by (select count(*) from sessions s
                 where s.workspace_id = w.id and not s.is_internal) desc, w.name asc
      limit 1`,
  );
  defaultWsCache = rows[0]?.id ?? null;
  return defaultWsCache;
}
// The caller's identity for the tenant roster: `x-cvl-user-id` (the GoTrue
// user id) the wrapper resolved. `x-cvl-owner` used to say "OWNER_EMAIL, sees
// every workspace"; that read-all was removed (admin decisions §2, Q-A) and
// the header is no longer read here, only stripped by the wrapper.
//
// WHY THE DELEGATE CAN TRUST THEM, which is the only question that matters
// about a header:
//   - In staging/prod this module never listens on a socket. It is imported
//     IN-PROCESS by staging/api/stats/[[...path]].mjs, which verifies the
//     __Host-cvl_account JWT, DELETES any inbound copy of both headers off
//     req.headers, and only then sets x-cvl-user-id from the verified claims. Nothing
//     reaches this function without passing through that deletion, so a header
//     seen here was written by the wrapper — a client cannot forge one.
//   - Locally it binds 127.0.0.1 with no wrapper in front, so nothing sets
//     them at all. That is not an exemption: an absent identity is a REFUSAL
//     below, not a full roster. CVL_LOCAL_ROSTER_OWNER=1 is the explicit
//     developer opt-in for `npm run live`; without it /workspaces answers 403
//     and every other route is unchanged.
const LOCAL_ROSTER_OWNER = process.env.CVL_LOCAL_ROSTER_OWNER === '1';

/** The caller, read off the two headers above. Both roster-bearing routes
 *  (/workspaces and /summary, which embeds the same list) filter on this, and
 *  both put it in their cache key — a roster is per-person, so a key that is
 *  only per-workspace still crosses tenants between two members of one
 *  workspace. Absent identity is {null,false}: an empty roster, never a full
 *  one. */
function callerFrom(req) {
  // Admin A7: `x-cvl-view-ws` (set only by the wrapper, stripped inbound like the
  // others) = an admin's read-only view of ONE workspace; its roster is that one.
  const viewWs = req.headers['x-cvl-view-ws'] || null;
  return {
    viewWs: viewWs && UUID_RE.test(viewWs) ? viewWs : null,
    userId: viewWs ? null : req.headers['x-cvl-user-id'] || null,
    // x-cvl-owner is no longer read (admin decisions §2, Q-A): the wrapper
    // never sets it, and nobody but a local developer sees every workspace.
    owner: LOCAL_ROSTER_OWNER,
  };
}
/** A roster (an array, or /summary's `workspaces` key) narrowed to one workspace. */
function onlyWorkspace(body, id) {
  const parsed = JSON.parse(body);
  if (Array.isArray(parsed)) return JSON.stringify(parsed.filter((w) => w?.id === id));
  if (parsed && Array.isArray(parsed.workspaces)) parsed.workspaces = parsed.workspaces.filter((w) => w?.id === id);
  return JSON.stringify(parsed);
}
const SUPABASE_URL = 'https://xxxxxxxxxxxxxxxxxxxx.supabase.co';
// STATS_PORT: the perf stack (scripts/perf/local-stack.ts) runs a copy on a port of its own.
const PORT = Number(process.env.STATS_PORT) || 8787;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SESSION_RE = /^[\w.:-]{1,80}$/;

function readCred(name) {
  // process.env first (the staging wrappers / Vercel), local file second.
  const fromEnv = process.env[name];
  if (fromEnv) return fromEnv;
  // BOM stripped there; null under a test runner (CVL-1037) as for a missing file.
  const text = credFileText(CRED_FILE);
  if (text === null) throw new Error(`${name} not in process.env and credentials file unreadable`);
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith(`${name}=`)) return line.slice(name.length + 1).trim();
  }
  throw new Error(`${name} not found in credentials file`);
}

let serviceKey = null;
try {
  serviceKey = readCred('CONVERTLYFT_SUPABASE_SERVICE_KEY');
} catch {
  console.warn('no CONVERTLYFT_SUPABASE_SERVICE_KEY — heatmap screenshots disabled');
}

/**
 * Who this pool connects as. DASHBOARD_DATABASE_URL is the dashboard's own role
 * (`cvl_dashboard`, migration 0211), which carries statement_timeout = 8s, so a
 * slow read is cancelled by the database instead of running on after Vercel has
 * given up on the function. Without it: exactly the connection this pool always
 * made — the `postgres` pooler user, with the optional port override the staging
 * wrapper sets (6543, the transaction pooler; local default 5432, the session
 * pooler). This pool never read DATABASE_URL, so that is not the fallback.
 */
export function statsConnectionString(env = process.env) {
  if (env.DASHBOARD_DATABASE_URL) {
    refuseProdDbOutsideProduction(env.DASHBOARD_DATABASE_URL, env);
    return env.DASHBOARD_DATABASE_URL;
  }
  const password = env.CONVERTLYFT_DB_PASSWORD || readCred('CONVERTLYFT_DB_PASSWORD');
  const port = env.CONVERTLYFT_DB_POOLER_PORT || '5432';
  // Project from SUPABASE_PROJECT_REF / SUPABASE_POOLER_HOST (production when unset); a preview
  // naming production is refused (prod-db-guard.mjs, 2026-10-16).
  return poolerConnectionString(password, port, env);
}

/**
 * L2: TLS for every host but loopback. The CI timing harness's throwaway Postgres (scripts/perf/local-db.ts)
 * listens on 127.0.0.1 without a certificate; anything else, Supabase above all, keeps the pinned TLS it
 * always had — an unparsable URL included, so nothing is ever sent in plaintext by mistake.
 */
export function statsSsl(url) {
  try {
    return ['127.0.0.1', 'localhost'].includes(new URL(url).hostname) ? undefined : SUPABASE_SSL;
  } catch {
    return SUPABASE_SSL;
  }
}

/**
 * CVL-388 QA-106: three connections per instance, not one. With `max: 1`, after a deploy one slow read on a fresh
 * instance (a snapshot read holds its client for the whole transaction) kept the only connection, and every read
 * queued behind it on that instance — tiny sites' too — failed on connect at 10 s as a 502 (2026-10-19 10:04Z).
 * Budget: Supavisor, transaction mode, pool 15 per role for cvl_dashboard; DB max_connections 120. Past 15 busy
 * reads the pooler queues them, it does not open more on the database.
 * CVL-383 (10-20): 4, with per-site fairness (siteSlot): a site holds at most 3, so another site's read always has
 * one. Read-only samples 10-20 (01:27Z, 04:44Z): 21–41 of 120 backends, cvl_dashboard 1–7, so the pooler's 15 stay
 * the database-side bound; a fourth client per instance only queues at the pooler sooner.
 */
export const STATS_POOL_MAX = 4;
let pool = new pg.Pool({
  connectionString: statsConnectionString(),
  ssl: statsSsl(statsConnectionString()),
  connectionTimeoutMillis: 10_000,
  max: STATS_POOL_MAX,
});
// CVL-968 (a): the rooms' wait for a connection. cvl_dashboard does not own 0596's table, so this pool only
// records (and this file never imports the writer); the instance's shared staging pool (gate.mjs) writes it.
timeConnects(pool, 'stats');
// An idle client whose connection drops makes the pool emit 'error'; unheard, that kills the warm
// instance and every request on it (CVL-221; scale review 2026-10-06). Log it; the pool reconnects.
pool.on('error', (error) => console.error('[cvl-db] idle pool client failed — connection dropped, not a query:', error));

// ponytail: in-memory caches so a polling browser can't hammer prod
const cache = new Map(); // key -> {at, body}
const inflight = new Map(); // C24: key -> the one query running for it

/** Test seam: swap the pool for a fake ({ query }) — pass null to restore.
 *  Clearing the response cache is PART of the swap, not a convenience: an
 *  entry computed from one pool's rows must never answer a request served by
 *  another, which is the same rule the roster's per-identity key enforces. */
const realPool = pool;
export function setStatsPoolForTesting(fake) {
  pool = fake ?? realPool;
  cache.clear();
  inflight.clear();
}

// L14 (SPEED-SCALE-BUILD): CANCEL READS NOBODY WAITS FOR. The pool is `max: 1`, so a 30-day read the
// browser abandoned (a room or range switch aborts its fetch) used to hold the one connection while the
// next room's read queued behind it. Each statement a request runs carries a marker comment; when its
// last caller has gone, a short side connection cancels exactly that statement, found by its marker in
// pg_stat_activity (same role) — the transaction pooler hides backend pids, so a pid would not do. A read
// whose callers all left while it waited for the connection is never started.
// ponytail: one side connection per cancel (rare: a switch mid-read); a pooled one if they become common.
const cancelMarked = async (marker) => {
  const side = new pg.Client({ connectionString: statsConnectionString(), ssl: SUPABASE_SSL, connectionTimeoutMillis: 5_000 });
  try {
    await side.connect();
    const { rows } = await side.query(`select pg_cancel_backend(pid) ok from pg_stat_activity where state = 'active' and query like $1`, [`${marker}%`]);
    // The proof on prod (L14): one line per abandoned read, and whether it was still running.
    console.log(`[cvl-db] abandoned read ${rows.some((r) => r.ok) ? 'cancelled' : 'had already finished'}`);
  } catch (error) {
    console.error('[cvl-db] cancelling an abandoned read failed:', error.message);
  } finally {
    side.end().catch(() => {});
  }
};
let cancelRead = cancelMarked;
/** Test seam: the read cache's keys (CVL-442 S12: one /replay entry per recording). */
export function cacheKeysForTesting() {
  return [...cache.keys()];
}

export function setCancelForTesting(fake) {
  cancelRead = fake ?? cancelMarked;
}

const gone = () => Object.assign(new Error('every caller left'), { abandoned: true });

/** `sql` on the pool, run only while `signal` (all of its callers gone) has not fired, cancelled if it fires. */
async function readOnPool(sql, params, signal) {
  if (!signal || !pool.connect) return query(sql, params);
  if (signal.aborted) throw gone();
  // K2: the site's report zone in place, as query() does (looked up before the connection is taken).
  const text = sql.includes(REPORT_TZ) ? zoned(sql, await reportZone(params[0])) : sql;
  if (signal.aborted) throw gone();
  const client = await pool.connect();
  try {
    if (signal.aborted) throw gone();
    const marker = `/* cvl-read ${randomUUID()} */`;
    const onAbort = () => { cancelRead(marker); };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      return await client.query(`${marker} ${text}`, params);
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  } finally {
    client.release();
  }
}

/**
 * CVL-388 QA-094: a page-types read with its tail bound as a constant (page-types-sql.mjs TAIL_BOUND). The watermark
 * and the read run in ONE repeatable-read snapshot (poolSnapshot, as readRolledUp), so a writer commit between them
 * cannot put the same page views in both rollup_hour and the tail (Pane 5, PRE-PASS #1019). A test pool without
 * connect() reads the two statements in turn.
 */
async function readTailBound(sql, ws, params, zone) {
  const local = (text) => (text.includes(REPORT_TZ) ? zoned(text, zone) : text);
  const run = async (q) => {
    const [st] = await q(local(PAGE_TYPES_TAIL_STATE_SQL), [ws]);
    return (await q(local(withTailBound(sql, st?.w ?? null)), params))[0];
  };
  return pool.connect ? poolSnapshot(pool)(run) : run(async (text, p) => (await query(text, p)).rows);
}

/**
 * 0258 — where a failed query is reported (the platform errors table + Sentry). This
 * module cannot import packages/db (it is vendored into staging/vendor/web), so
 * the staging wrapper hands it `captureAndSend`. Unset locally: nothing sent.
 */
let reportError = null;
/**
 * CVL-388 QA-054: a read refused for time is a warning SIGNAL, not an error (CVA-7): the staging wrapper hands in
 * captureSignalThrottled, and the ops alerter pages when one room keeps refusing on one site (read_refused).
 */
let signalReporter = null;
export function setSignalReporter(fn) {
  signalReporter = fn;
}
/** pg-pool's own error when every connection stayed busy for connectionTimeoutMillis (QA-106). */
const poolBusy = (err) => /timeout exceeded when trying to connect/i.test(err?.message ?? '');

/**
 * CVL-388 QA-106: a read that could not get a connection in time is refused honestly: 503 with Retry-After, never a
 * 502, never a platform error (it is load, not a fault). Every room shows a non-200 read on its own error card
 * ("we couldn't load … just now; nothing you did caused it", with Try again), which is true here. Not the
 * time-boxed rooms' too_slow card: that names the site's visit count as the cause, false for a tiny site that only
 * waited behind another site's read (Pane 4, PRE-PASS #1066).
 */
function refuseBusy(res, url, ws) {
  console.info(JSON.stringify({ metric: 'read.refused', reason: 'pool_busy', route: url.pathname, ws }));
  res[ROOM_REFUSED] = 'busy'; // CVL-966: the room's load counts under the refusal it said
  res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Retry-After': '5' });
  res.end(JSON.stringify({ refused: 'busy' }));
}

// CVL-832: and the window and the read's own context (variant, fallback), so a refusal says which read and why.
const refusedSignal = (route, ws, more = {}) => {
  try {
    signalReporter?.(`read.refused.${route.replace(/^\//, '')}.${String(ws).slice(0, 8)}`, { route, ws, ...more });
  } catch { /* the reporter must never be the second outage */ }
};

export function setErrorReporter(fn) {
  reportError = fn;
}
async function report(error, route, context = {}) {
  try {
    // CVL-468: a read's failure carries its site, days, statement and flags (rollup-read.mjs readContext).
    if (reportError) await reportError(error, { route, ...context, ...(error?.readContext ?? {}) });
  } catch { /* the reporter must never be the second outage */ }
}

// `ttlFor(row)`, when a route gives one, sets this answer's own lifetime (C10:
// /install-verify keeps a "nothing yet" for seconds, a "sending" for a minute).
//
// C24: SINGLE-FLIGHT. The pool is `max: 1`, so identical misses used to queue and each ran the
// full query; now they share the first one's promise. A stale entry — past its lifetime but within
// one more — is answered at once while exactly one refresh runs behind it; anything older waits.
// The cache belongs to one function instance, so this removes duplicates within an instance only.
// L14: `signal` is the caller's (its request closed); the run is abandoned only when every caller that
// waits on it has gone. A caller without a signal, or a stale answer's refresh, keeps it running.
// CVL-388 CVA-8: on Vercel the function is frozen once its answer is sent, so a refresh left running behind a stale
// answer never finishes — its connect timer fires on the next thaw ("Connection terminated due to connection
// timeout"), and the entry is never refreshed. The serverless wrapper turns it off: a stale entry is then a miss.
let refreshBehind = true;
export function setRefreshBehind(on) {
  refreshBehind = on;
}

/**
 * CVL-383 (owner via the Orchestrator, 10-20): per-site fairness on this instance's stats pool. One site's reads hold at
 * most SITE_SLOTS of the STATS_POOL_MAX connections and the rest of its reads wait behind that site only, so a busy
 * [removed when published: a note that named a real site or a private business detail]
 * The site is the second field of every read's cache key (`route|ws|…`). ponytail: per instance, in memory; a site's
 * queue across instances is the pooler's.
 */
export const SITE_SLOTS = Math.max(1, STATS_POOL_MAX - 1);
/* [removed when published: a note that named a real site or a private business detail] */
export const SITE_WAIT_MS = 10_000;
const siteBusy = new Map(); // ws -> { n, queue }
export async function siteSlot(ws, fn) {
  if (!ws) return fn();
  let s = siteBusy.get(ws);
  if (!s) siteBusy.set(ws, (s = { n: 0, queue: [] }));
  // A finished read hands its slot straight to the next one waiting, so no newcomer can slip in between. A read that
  // waits longer than the pool's own connect timeout is refused the way the pool refuses one (poolBusy: an honest 503
  // busy, never a hung request).
  if (s.n >= SITE_SLOTS) {
    await new Promise((resolve, reject) => {
      const waiter = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        s.queue.splice(s.queue.indexOf(waiter), 1);
        reject(new Error('timeout exceeded when trying to connect (waiting behind this site\'s own reads)'));
      }, SITE_WAIT_MS);
      s.queue.push(waiter);
    });
  } else s.n += 1;
  try {
    return await fn();
  } finally {
    const next = s.queue.shift();
    if (next) next();
    else if (--s.n === 0) siteBusy.delete(ws);
  }
}

async function cached(key, ttlMs, sql, params, load = async (signal) => (await readOnPool(sql, params, signal)).rows[0], ttlFor = null, signal = null) {
  const hit = cache.get(key);
  const life = hit?.ttl ?? ttlMs;
  const counts = roomRequest.getStore(); // CVL-966: a request answered only from the cache counts as 'cached'
  if (hit && Date.now() - hit.at < life) {
    if (counts) counts.hit += 1;
    return hit.body;
  }
  if (counts) counts.miss += 1;
  let run = inflight.get(key);
  if (!run) {
    const left = new AbortController();
    run = (async () => {
      // Cancellable only when its first caller can leave: one that cannot keeps it running anyway.
      const row = await siteSlot(key.split('|')[1], () => load(signal ? left.signal : undefined));
      const body = JSON.stringify(row.blob ?? row);
      cache.set(key, { at: Date.now(), body, ttl: ttlFor ? ttlFor(row) : ttlMs });
      return body;
    })().finally(() => { if (inflight.get(key) === mine) inflight.delete(key); });
    run.waiting = 0;
    run.kept = false;
    const mine = run;
    // Abandoned: out of the in-flight map at once, so a caller who comes next starts a fresh read, and its
    // rejection (the cancel) has a handler — nobody is left to answer.
    run.abandon = () => {
      if (inflight.get(key) === mine) inflight.delete(key);
      mine.catch(() => {});
      left.abort();
    };
    inflight.set(key, run);
  }
  if (refreshBehind && hit && Date.now() - hit.at < 2 * life) {
    // The refresh's failure has no caller to answer; it is reported, and the next miss tries again.
    run.kept = true;
    run.catch((err) => report(err, key.split('|')[0]));
    return hit.body;
  }
  if (!signal) {
    run.kept = true;
    return run;
  }
  run.waiting += 1;
  signal.addEventListener('abort', () => {
    run.waiting -= 1;
    if (run.waiting === 0 && !run.kept) run.abandon();
  }, { once: true });
  return run;
}

// K2: the zone the site's report days are counted in (0323), kept a minute like every read here. An
// unknown workspace reads UTC (its reads find no rows anyway).
async function siteZone(ws) {
  const body = await cached(`zone|${ws}`, 60_000, null, null, async () => {
    const row = (await pool.query(REPORT_ZONE_SQL, [ws])).rows[0];
    return { tz: row?.tz ?? 'UTC', created: row?.created ?? null };
  });
  return JSON.parse(body);
}
async function reportZone(ws) {
  return (await siteZone(ws)).tz;
}

// K2: every report statement carries its zone as a placeholder (report-tz-sql.mjs: a literal keeps its day
// bounds index conditions). Its $1 is the workspace, so the zone is that workspace's; a statement without the
// placeholder costs no lookup.
async function query(sql, params) {
  return pool.query(sql.includes(REPORT_TZ) ? zoned(sql, await reportZone(params[0])) : sql, params);
}

// path → [ttlMs, sql, extraParams(url, caller, reportZone) | throws on bad input]
// `caller` is the identity from callerFrom() above. Only /summary reads it —
// it is the one route whose payload is not purely a function of (path, ws),
// because it embeds the tenant roster. Every other extra ignores the argument,
// and every other route's cache key is unchanged.
// A missing ?from used to fall back to 2026-08-08 — the day ONE workspace
// started tracking, which for every other tenant is an arbitrary date that
// silently widens or truncates their window. A trailing 30 days belongs to
// nobody in particular, which is the point.
const DEFAULT_WINDOW_DAYS = 30;
const isoDaysAgo = (n) =>
  new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
/** QA-012: the reads whose rooms say a refusal for time instead of failing. QA-097: Heatmaps' evidence read too. */
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
/** The refusal every route answers: 200, the months, and the one sentence the rooms show (rollup-core-sql.mjs). */
const archivedReply = (res, err, from, to) => {
  res[ROOM_REFUSED] = 'archived';
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ refused: 'archived', months: err.months, from, to, line: err.message }));
};
/** Answers the refusal and returns true when [from, to] (a null from: all time) reaches an archived month of ws. */
async function answeredArchived(res, ws, [from, to]) {
  try {
    await refuseArchived(async (sql, p) => (await query(sql, p)).rows, ws, from, to);
    return false;
  } catch (err) {
    if (err?.code !== 'archived') throw err;
    archivedReply(res, err, from, to);
    return true;
  }
}
const dated = (url) => dateWindow(url);
const firstTwo = (_url, extra) => [extra[0], extra[1]];
/** CVL-582 S17c: the routes that read raw events over the window a request names, and that window, refused over an
 *  archived month (review #1836 r2: /friction and /funnel-keys; r3 GATE: /errors and /errors-rows, all time with no
 *  dates, and the rooms CVL_ROLLUP_READS leaves raw; /funnel checks its raw branch, /sessions and /sessions-did their
 *  own). A room that reads the rollups is not checked here: readRolledUp checks its own raw fallback. */
export const ARCHIVE_WINDOW = {
  '/page-flow': dated, '/heatmap-list': dated, '/heatmap-evidence': dated, '/friction': dated, '/funnel-keys': dated,
  '/errors': firstTwo, '/errors-rows': firstTwo,
  '/analytics': firstTwo, '/paths': firstTwo, '/pages': firstTwo, '/page-detail': firstTwo,
  // and the previous window of the same length it compares with (SUMMARY_SQL)
  '/summary': (_url, [, , from, to]) => [new Date(2 * Date.parse(from) - Date.parse(to) - 86_400_000).toISOString().slice(0, 10), to],
  // CVL-889 S1: both windows it reads raw (extra: from, to, the window before's from and to or '').
  '/overview': (_url, [from, to, bFrom]) => [bFrom || from, to],
};
/** CVL-832 (Orch 8 Nov): how old the last good /analytics answer may be and still stand in for a read refused too_slow. */
// ponytail: one route, one fixed age; widen to the other TIME_BOXED rooms only with their own "as of" in the UI.
export const ANALYTICS_STALE_MAX_MS = 30 * 60_000;
// [removed when published: a note that named a real site or a private business detail]
const TIME_BOXED = new Set(['/summary', '/analytics', '/bots', '/sources', '/sessions', '/heatmap-list', '/heatmap', '/heatmap-evidence', '/errors', '/errors-rows', '/page-flow', '/pages', '/page-detail',
  // CVL-921 S16: these too (their rooms say the refusal, or treat it as "not known"). /overview names slow days itself.
  '/paths', '/friction', '/funnel-keys']);
/** CVL-388 S15b: ?path= of /page-detail — a path on the site; anything else is the route's 400. */
const pageParam = (url) => {
  const p = url.searchParams.get('path') ?? '';
  if (!p.startsWith('/') || p.length > 1024) throw new Error('bad path');
  return p;
};
const dateWindow = (url) => {
  const rawFrom = url.searchParams.get('from');
  const rawTo = url.searchParams.get('to');
  // `from` alone still means that single day — the digest deep links depend on
  // it. Only when NEITHER is given does the trailing window apply.
  const from = rawFrom ?? isoDaysAgo(DEFAULT_WINDOW_DAYS);
  const to = rawTo ?? rawFrom ?? isoDaysAgo(0);
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) throw new Error('bad dates');
  return [from, to];
};
// /funnel and /funnel-keys: the same window, refused past 90 days or reversed.
const funnelDates = (url) => funnelSpan(...dateWindow(url));
// Same, but back-compat: no from → [null, null] and the SQL skips the filter.
const dateWindowOpt = (url) => {
  const from = url.searchParams.get('from');
  if (from == null) return [null, null];
  const to = url.searchParams.get('to') ?? from;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) throw new Error('bad dates');
  return [from, to];
};
const sessionId = (url) => {
  const id = url.searchParams.get('id') ?? '';
  if (!SESSION_RE.test(id)) throw new Error('bad session id');
  return [id];
};

/**
 * CVL-480 item 2: the paths handleRequest answers itself, beside ROUTES — together, every stats read (the signed-in
 * sweep reads them all; scripts/tests/signed-in-sweep.test.ts holds this list to the `pathname === '…'` checks below).
 */
export const DIRECT_PATHS = ['/workspaces', '/screenshot', '/replay', '/funnel', '/funnel-stopped', '/sessions', '/sessions-did', '/events-recent', '/connections'];

export const ROUTES = {
  '/live': { ttl: 10_000, sql: LIVE_SQL, extra: () => [] },
  // The caller rides in `extra`, which means the existing key builder
  // (`path|ws|extra.join('|')`) becomes per-identity for free — `/summary|<ws>`
  // was per-WORKSPACE, and per-workspace is not enough: two members of the same
  // workspace with different memberships shared that entry and one saw the
  // other's roster.
  //
  // ?from/?to are the range picked on Home; neither = the last 60 days. The
  // window is validated and clamped in summaryWindow (live-sql.mjs) — a bad or
  // reversed range throws, which is the 400 below — and rides in the key too.
  '/summary': {
    ttl: 60_000,
    sql: SUMMARY_SQL,
    // K2: its default window ends on today in the site's report zone (`tz`, read for every route).
    extra: (url, caller, tz) => [
      caller.userId,
      // A view-as roster is read whole and narrowed to one site (onlyWorkspace).
      caller.owner || Boolean(caller.viewWs),
      ...summaryWindow(url.searchParams.get('from'), url.searchParams.get('to'), Date.now(), tz),
    ],
  },
  '/analytics': { ttl: 60_000, sql: ANALYTICS_SQL, extra: (url, _caller, zone, created) => trafficWindow(dateWindow(url), zone, created) },
  // CVL-388 S15a: Traffic › Sources — 9 sources and each one's landing pages, Traffic's window (sources-sql.mjs; rollup + tail
  // at FLIP 2, raw before).
  '/sources': { ttl: 60_000, sql: SOURCES_SQL, extra: (url, _caller, zone, created) => trafficWindow(dateWindow(url), zone, created) },
  // CVL-921 S11: the likely-bot visits left out of Home's and Traffic's days (sources-sql.mjs LIKELY_BOTS_SQL), read beside them.
  '/bots': { ttl: 60_000, sql: LIKELY_BOTS_SQL, extra: (url, _caller, zone, created) => trafficWindow(dateWindow(url), zone, created) },
  // /sessions is sessions() below. The header Search's visit lookup, typed input only:
  '/session-search': { ttl: 30_000, sql: SESSION_SEARCH_SQL, extra: (url) => sessionSearchParams(url.searchParams.get('q')) },
  '/session': { ttl: 60_000, sql: SESSION_EVENTS_SQL, extra: sessionId, load: (params, signal) => sessionLoad(params, signal) },
  // /events-recent is not in this table: it widens its window tier by tier
  // (eventsRecent below), which one cached statement cannot do.
  // The Errors room reads the stored columns (errors-sql.mjs). No `from` = all time.
  '/errors': { ttl: 60_000, sql: ERRORS_ROOM_SQL, extra: dateWindowOpt },
  // The sidebar's "needs you" (Q9) — one count off issue_groups, not the whole room.
  '/errors-badge': { ttl: 60_000, sql: ERRORS_BADGE_SQL, extra: () => [] },
  // One more page of one group of the room (errors-sql.mjs ERRORS_ROWS_SQL): "Show 25 more".
  '/errors-rows': { ttl: 60_000, sql: ERRORS_ROWS_SQL, extra: errorsRowsParams },
  // The Page types room (PT8, page-types-sql.mjs): its own fixed 30 days, so no dates; ?type= is one
  // card's table. Fifteen seconds: the owner sorts a page and reads straight back.
  '/page-types': { ttl: 15_000, sql: PAGE_TYPES_ROOM_SQL, extra: roomTypeParam, tailBound: true },
  // The sidebar's Page types count — Needs-you pages a visitor reached — not the whole room.
  '/page-types-badge': { ttl: 15_000, sql: PAGE_TYPES_BADGE_SQL, extra: () => [], tailBound: true },
  // Paths grouped by page type (PT11): the picked dates, and the room's coverage line beside them.
  // Fifteen seconds, like the room: a page sorted there shows under its new type on the next read.
  '/page-types-report': { ttl: 15_000, sql: PAGE_TYPES_REPORT_SQL, extra: reportWindow, tailBound: true },
  // Top products and top category pages (PT12): ?kind=product|category; the room's 30 days unless dates
  // are given. Fifteen seconds, like the room: a page confirmed there joins the list on the next read.
  '/top-products': { ttl: 15_000, sql: TOP_PRODUCTS_SQL, extra: topProductsParams, tailBound: true },
  '/paths': { ttl: 60_000, sql: PATHS_SQL, extra: dateWindow },
  '/pages': { ttl: 60_000, sql: PAGES_SQL, extra: dateWindow }, // CVL-388 S15b: Traffic › Pages (pages-sql.mjs)
  // CVL-388 S15b: one page's detail (?path=, a path on the site), from anywhere a page is named.
  '/page-detail': { ttl: 60_000, sql: PAGE_DETAIL_SQL, extra: (url) => [...dateWindow(url), pageParam(url)] },
  '/page-flow': { ttl: 60_000, sql: PAGE_FLOW_SQL, extra: (url) => pageFlowSpan(...dateWindow(url)) }, // Paths' one read
  // The picker is scoped to the range on screen (OBS-22). Same nullable-date
  // shape as /heatmap below, so a caller that sends no dates still gets the
  // whole history and the cache key stays a function of (path, ws, dates).
  '/heatmap-pages': { ttl: 300_000, sql: HEATMAP_META_SQL, extra: dateWindowOpt },
  '/heatmap': {
    ttl: 300_000,
    sql: HEATMAP_SQL,
    extra: (url) => {
      const path = url.searchParams.get('path') ?? '/';
      const device = url.searchParams.get('device') ?? 'desktop';
      if (path.length > 300 || !/^[\w-]{1,20}$/.test(device)) throw new Error('bad heatmap params');
      return [path, device, ...dateWindowOpt(url)];
    },
  },
  // Heatmaps' visit reads (heatmap-sql.mjs): the busiest pages, and one page's reach and taps.
  '/heatmap-list': { ttl: 300_000, sql: HEATMAP_LIST_SQL, extra: (url) => [...dateWindow(url), heatmapSearch(url.searchParams.get('q'))] },
  '/heatmap-evidence': { ttl: 300_000, sql: HEATMAP_EVIDENCE_SQL, extra: (url) => [heatmapPath(url.searchParams.get('path')), ...dateWindow(url)] },
  // F3: the click map — clicks and sessions from the rollup, elements and bins, recordings to draw on.
  '/heat-click': { ttl: 300_000, sql: HEAT_CLICK_SQL, extra: (url) => heatClickParams(url, dateWindow(url)) },
  // F7: the last ten change markers, for comparing before and after one.
  '/heat-markers': { ttl: 60_000, sql: HEAT_MARKERS_SQL, extra: () => [] },
  // CVL-523: whether the site had visits the software-graphics rule takes out; asked only when the dates cross its day.
  '/visit-rule-note': { ttl: 3_600_000, sql: VISIT_RULE_NOTE_SQL, extra: () => [SOFTWARE_GRAPHICS_DAY], ttlFor: (row) => noteTtl(row, SOFTWARE_GRAPHICS_DAY) },
  // E7: segments, filters, keyset pages and the per-person "not watched" view; the person is in the key.
  '/replays': { ttl: 60_000, sql: REPLAYS_SQL, extra: replaysParams },
  // E9: "What to watch", rewritten once a day by the replay-picks job.
  '/replay-picks': { ttl: 300_000, sql: PICKS_READ_SQL, extra: () => [] },
  // [removed when published: a note that named a real site or a private business detail]
  '/recorded-share': { ttl: 300_000, sql: RECORDED_SHARE_SQL, extra: () => [] },
  // '/replay' is handled by `replay()` above the table (0269): the same SQL and
  // cache, then the Storage object when the rows have been packed away.
  '/team': { ttl: 300_000, sql: TEAM_SQL, extra: () => [] },
  '/flags': { ttl: 60_000, sql: FLAGS_SQL, extra: () => [] },
  '/digests': { ttl: 300_000, sql: DIGESTS_SQL, extra: digestsParams }, // dateless; ?before= pages older days
  // CVL-889 S1: the overview table, day by day from sessions (overview-read.mjs); a day not read in time is named in `unread`.
  '/overview': {
    ttl: 60_000,
    sql: OVERVIEW_DAY_SQL,
    extra: (url, _caller, zone, created) => {
      const w = overviewWindows(url.searchParams.get('from'), url.searchParams.get('to'), zone, created);
      return [w.now.from, w.now.to, w.before?.from ?? '', w.before?.to ?? ''];
    },
    load: ([ws, from, to, bFrom, bTo], signal) => readOverview(async (sql, p) => (await readOnPool(sql, p, signal)).rows, ws,
      { now: { from, to }, before: bFrom ? { from: bFrom, to: bTo } : null }, { deadline: Date.now() + OVERVIEW_DEADLINE_MS }),
  },
  // The insight register is rewritten once a week, but the owner writes to it
  // (Mark done, Dismiss, Put back) and reads straight back: five minutes let a
  // reload bring a dismissed finding back. Thirty seconds, like /alerts — the
  // [removed when published: a note that named a real site or a private business detail]
  '/insights': { ttl: 30_000, sql: INSIGHTS_SQL, extra: () => [] },
  // Alert rules and their check history. Thirty seconds rather than five
  // minutes: this is the one page where somebody changes a setting and looks
  // straight back at it, and a stale read there reads as a lost change.
  '/alerts': { ttl: 30_000, sql: ALERTS_SQL, extra: () => [] },
  // What the watcher flagged and has not seen fixed. Thirty seconds: the
  // sweep runs every five minutes, so a longer cache would show a fixed
  // form as still broken for most of the window in which somebody fixed it.
  '/watch': { ttl: 30_000, sql: WATCH_SQL, extra: () => [] },
  // The recommendation lane (D17). Five minutes, not thirty seconds: this
  // one scans a month of clicks against a month of scroll readings, and
  // what it finds is a property of the page rather than of this morning.
  '/advice': { ttl: 300_000, sql: ADVICE_SQL, extra: () => [] },
  // Is the snippet actually sending? Answered from events RECEIVED, never from
  // the connection row that says we pushed a file — same query the MCP tool
  // `cvl_install_verify` answers from, so the dashboard and an assistant cannot
  // disagree. Sixty seconds: it is read beside a zero somebody is trying to
  // explain, and a fresh install should show up while they are still looking.
  // C10 (SPEED-SCALE-BUILD): while nothing has arrived in a day the answer is
  // kept 5 seconds, so a tag pasted a moment ago shows up on the Install page's
  // next 10-second look rather than up to a minute later. One index read.
  '/install-verify': { ttl: 60_000, sql: INSTALL_VERIFY_SQL, extra: () => [], ttlFor: (row) => (row?.events_24h > 0 ? 60_000 : 5_000) },
  // The Setup wizard's "First visit": the five newest real page views, off the
  // (workspace, key, received_at) index (events-recent-sql.mjs). Ten seconds:
  // the wizard re-reads it every ten seconds only while none has arrived.
  '/latest-page-views': { ttl: 10_000, sql: LATEST_PAGE_VIEWS_SQL, extra: () => [] },
  // Home's "Tag is live" switch: polled every 2 s only while its card is on screen.
  // One second, so many open tabs on one workspace make one read.
  '/install-live': { ttl: 1_000, sql: INSTALL_LIVE_SQL, extra: () => [] },
  // The Funnels page's event names: two skip scans over one index
  // (funnel-keys-sql.mjs). The SQL reads only the range start; `to` is checked.
  '/funnel-keys': { ttl: 300_000, sql: FUNNEL_KEYS_SQL, extra: (url) => funnelDates(url).slice(0, 1) },
  // The Friction page's one read (friction-sql.mjs): reach, one row per page, the
  // per-day series. ?event narrows the list to one kind; ?limit asks for more rows.
  '/friction': {
    ttl: 60_000,
    sql: FRICTION_SQL,
    // CVL-388 QA-084: its page views read the rollup + a tail bounded by the watermark (readTailBound).
    tailBound: true,
    extra: (url) => [...dateWindow(url), ...frictionParams(url.searchParams.get('event'), url.searchParams.get('limit'))],
  },
};

async function screenshot(req, res, url, ws) {
  if (!serviceKey) {
    res.writeHead(404).end();
    return;
  }
  const path = url.searchParams.get('path') ?? '/';
  const device = url.searchParams.get('device') ?? 'desktop';
  const { rows } = await pool.query(
    `select storage_path, coalesce(extract(epoch from captured_at), 0)::bigint::text v from screenshots
     where workspace_id = $1 and path = $2 and device = $3 and storage_path is not null
     order by captured_at desc nulls last limit 1`,
    [ws, path, device],
  );
  const storagePath = rows[0]?.storage_path;
  if (!storagePath) {
    res.writeHead(404).end();
    return;
  }
  // F9: the fallback photo is cached by the browser, not in this process (the unbounded Map is
  // gone). A request carrying the photo's version (&v=, from the /heatmap read) may be kept for a
  // year — a new photo is a new URL; without it, five minutes. The ETag is the object and its
  // capture time, so a repeat view answers 304 without reading Storage.
  const headers = shotHeaders(storagePath, rows[0].v, url.searchParams.has('v'));
  if (req.headers['if-none-match'] === headers.ETag) {
    res.writeHead(304, headers).end();
    return;
  }
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/screenshots/${storagePath}`, {
    signal: AbortSignal.timeout(30_000), // CVL-400: a hung Storage never holds a dashboard read
    headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
  });
  if (!r.ok) {
    res.writeHead(404).end();
    return;
  }
  const buf = Buffer.from(await r.arrayBuffer());
  res.writeHead(200, { ...headers, 'Content-Type': r.headers.get('content-type') ?? 'image/png' });
  res.end(buf);
}

/**
 * E4 + CVL-582 S4: the ReplayObjectStore /replay reads a rec1 recording through (replay-object.mjs readRecObjects).
 * This module cannot import packages/db (it is vendored into staging/vendor/web, and scripts/verify-deploy.mjs loads
 * it under plain node), so the staging wrapper hands in the store, built as /api/replay/rec builds its own
 * (replayStoreFromEnv). Unset (locally): a rec1 recording is answered from SQL and says why.
 */
let recStore = null;
/** CVL-582 S18: (ws, db) => whether this site's recordings are answered as signed links (the runtime flags). */
let recSignedFor = null;
/** @param {any} store @param {{ signedFor?: ((ws: string, db: unknown) => Promise<boolean>) | null }} [opts] */
export function setRecStore(store, { signedFor = null } = {}) {
  recStore = store;
  recSignedFor = signedFor;
}

/**
 * CVL-582 S17c (owner B2): a visit whose month of events was dropped (S17b) still opens. /session finds no events for
 * it in Postgres, so it reads them from the cold archive (only the chunks whose time and bloom can hold this visit) and
 * runs the same statement over them (explore-sql.mjs SESSION_ARCHIVED_SQL): the same answer either way. The staging
 * wrapper hands in the reader (events-read.ts readEvents with the replay store); unset (locally) it is Postgres only.
 * A month in neither (ArchiveGap) or an archive that will not read is logged, and the visit opens as Postgres has it.
 */
let eventsArchive = null;
/** @param {((db: { query: (sql: string, p?: unknown[]) => Promise<any[]> }, ws: string, session: string, from: string, to: string) => Promise<unknown[]>) | null} fn */
export function setEventsArchive(fn) {
  eventsArchive = fn;
}
const DAY_MS_ = 86_400_000;
async function sessionLoad(params, signal) {
  const row = (await readOnPool(SESSION_EVENTS_SQL, params, signal)).rows[0];
  if (!eventsArchive || !row?.blob?.session || row.blob.events?.length) return row;
  const [s] = (await readOnPool('select started_at, last_at from sessions where workspace_id = $1 and session_id = $2', params.slice(0, 2), signal)).rows;
  if (!s) return row;
  // Events reach Postgres up to a day around the visit's own times (late uploads, clock skew): the bloom keeps it cheap.
  const from = new Date(new Date(s.started_at).getTime() - DAY_MS_).toISOString();
  const to = new Date(new Date(s.last_at ?? s.started_at).getTime() + DAY_MS_).toISOString();
  const db = { query: async (sql, p) => (await readOnPool(sql, p, signal)).rows };
  const rows = await eventsArchive(db, params[0], params[1], from, to).catch((err) => {
    console.error(`/session: archived events not read for ${params[0]}: ${err.message}`);
    return [];
  });
  return rows.length ? (await readOnPool(SESSION_ARCHIVED_SQL, [...params, JSON.stringify(rows)], signal)).rows[0] : row;
}

/**
 * CVL-582 S18: links, not bytes, only when the dashboard asks (`links=1`: a tab still running the bundle from before
 * cannot play links, so it never gets them), the store can sign, and the flag is on for this site. A flag that cannot
 * be read is off.
 */
async function linksWanted(url, ws) {
  if (url.searchParams.get('links') !== '1' || !recStore?.sign || !recSignedFor) return false;
  return Promise.resolve().then(() => recSignedFor(ws, pool)).catch(() => false);
}
/** A signed link is a bearer link for 15 minutes: never kept by any cache, never sent on as a referrer. */
const LINK_HEADERS = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };

/**
 * CVL-384 S3: one workspace's stored stylesheet by hash, from a per-process cache. Blobs are
 * immutable (the name is the content's sha256), so a cached one is always right. The cache keeps
 * the newest ~64 MB of sheets; past that the oldest go first.
 */
const recCss = new Map();
let recCssBytes = 0;
const REC_CSS_CACHE_BYTES = 64 * 1024 * 1024;
async function recBlobCss(ws, hash) {
  const key = `${ws}/${hash}`;
  const hit = recCss.get(key);
  if (hit !== undefined) return hit;
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/replays/assets/${ws}/blob/${hash}.css.br`, {
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
  });
  if (!r.ok) return null;
  const css = brotliDecompressSync(Buffer.from(await r.arrayBuffer())).toString('utf8');
  recCss.set(key, css);
  recCssBytes += css.length;
  for (const [k, v] of recCss) {
    if (recCssBytes <= REC_CSS_CACHE_BYTES) break;
    recCss.delete(k);
    recCssBytes -= v.length;
  }
  return css;
}

/**
 * 0269 — ONE RECORDING'S CHUNKS: the rows while they exist, the Storage object
 * once the nightly pack has moved them (replay_recordings.object_path), and
 * BOTH when a chunk arrived after the pack — the object's chunks first, then
 * the rows, in the same shape (replay-object.mjs), capped like the SQL path
 * and saying so. With no object the SQL answer is served as before. An object
 * that cannot be read serves the SQL answer with `from_storage: false` and
 * the reason; `meta.object_path` says what was looked for.
 */
async function replay(req, res, url, ws, caller = {}) {
  // CVL-582 S18: one of this site's stored stylesheets, for the dashboard's signed-link player (rec-signed.js). It is
  // named by its sha256, so it never changes: the browser keeps it for good; here it comes through the per-process cache.
  const cssHash = url.searchParams.get('css');
  if (cssHash !== null) {
    const css = REC_BLOB_HASH.test(cssHash) && serviceKey ? await recBlobCss(ws, cssHash).catch(() => null) : null;
    if (css == null) {
      res.writeHead(404, { 'Cache-Control': 'private, no-store' }).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'private, max-age=31536000, immutable' });
    res.end(css);
    return;
  }
  let session;
  try {
    [session] = sessionId(url);
  } catch {
    res.writeHead(400).end();
    return;
  }
  // E7: opening a recording marks it watched for this person. Best effort: a failed write
  // costs the "not watched" view one row, never the playback.
  const userId = caller.userId;
  if (userId && UUID_RE.test(userId)) query(REPLAY_WATCHED_SQL, [ws, userId, session]).catch((err) => console.error(`/replay: watched not recorded: ${err.message}`));
  // CVL-442 S12: a repeat view is a 304 — no Storage reads, no body — while the recording's row says
  // nothing changed. The row is read fresh every time (the browser revalidates every time, no-cache),
  // so an erased recording (row gone) never gets a 304: it has no tag and is answered as before. The
  // tag is weak — the answer is the same recording, not promised byte for byte (the platform may
  // re-encode it) — and carries the 10-minute window the asset token is signed in, so the browser's
  // copy always holds a token with 50+ minutes left. Only a SETTLED recording is tagged (REPLAY_STATE_SQL):
  // ingest counts an upload before it stores it, so one still taking uploads may lack its newest.
  const [row] = (await query(REPLAY_STATE_SQL, [ws, session])).rows;
  const signedAt = Math.floor(Date.now() / 600_000) * 600;
  const state = row ? `${row.upload_count}.${row.chunk_count}.${row.packed}` : 'none';
  const tag = row?.settled ? `W/"${createHash('sha1').update(`${ws}|${session}|${state}|${signedAt}`).digest('base64url')}"` : null;
  const tagged = tag && { ETag: tag, 'Cache-Control': 'private, no-cache' };
  if (tag && req.headers['if-none-match'] === tag) {
    res.writeHead(304, tagged).end();
    return;
  }
  // One entry per recording, holding the state it was read at: a new upload or a pack replaces it rather
  // than serving it up to 5 minutes later (review S12 #2: never a new key per state or window).
  const key = `/replay|${ws}|${session}`;
  if (cache.get(key) && cache.get(key).state !== state) cache.delete(key);
  const body = await cached(key, 300_000, REPLAY_CHUNKS_SQL, [ws, session]);
  if (cache.get(key)) cache.get(key).state ??= state;
  const parsed = JSON.parse(body);
  const objectPath = parsed?.meta?.object_path;
  // Only a full answer is tagged: a fallback (sqlAnswer) is never pinned in the browser.
  const answer = (out, headers = null) => {
    res.writeHead(200, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(out));
  };
  if (!objectPath) {
    res.writeHead(200, { 'Content-Type': 'application/json', ...tagged });
    res.end(body);
    return;
  }
  if (!serviceKey) {
    answer(sqlAnswer(parsed, 'no service key to read the object'));
    return;
  }
  if (parsed.meta.format === 'rec1') {
    if (!recStore) {
      answer(sqlAnswer(parsed, 'no replay store to read the objects'));
      return;
    }
    if (objectPath.startsWith(`rec/${ws}/`) && (await linksWanted(url, ws))) {
      const links = await signRecObjects(recStore, objectPath).catch((err) => {
        console.error(`/replay: ${objectPath}: not signed (${err.message}); serving the bytes`);
        return null;
      });
      if (links) {
        answer({ format: 'rec1', chunks: [], signed: links, meta: parsed.meta, assetToken: assetTokenFor(ws, process.env.CONVERTLYFT_SESSION_SECRET, signedAt) }, LINK_HEADERS);
        return;
      }
    }
    try {
      // E12: the player fetches this recording's images and stylesheets through our proxy with this.
      const { objects, pack, packName, packFailed } = await readRecObjects(recStore, objectPath);
      const out = recUploadsToResponse(objects, parsed.meta, pack, packName);
      if (out.meta.pack_error) console.error(`/replay: ${objectPath}${packName}: ${out.meta.pack_error}; served its loose chunks`);
      const css = await restoreRecBlobs(out.uploads, (hash) => recBlobCss(ws, hash));
      if (css.missing.length > 0) {
        // Said, not hidden: the player tells the viewer the page may look unstyled.
        out.meta.missing_stylesheets = css.missing.length;
        console.error(`/replay: ${objectPath}: ${css.missing.length} stylesheet(s) missing (${css.missing.slice(0, 3).join(', ')})`);
      }
      const whole = !packFailed && !out.meta.pack_error && css.missing.length === 0;
      answer({ ...out, assetToken: assetTokenFor(ws, process.env.CONVERTLYFT_SESSION_SECRET, signedAt) }, whole && tagged);
    } catch (err) {
      console.error(`/replay: rec1 objects under ${objectPath} unreadable: ${err.message}`);
      answer(sqlAnswer(parsed, `objects unreadable: ${err.message}`));
    }
    return;
  }
  if (objectPath.startsWith(`${ws}/`) && (await linksWanted(url, ws))) {
    const [one] = await recStore.sign([objectPath], REPLAY_LINK_SECONDS).catch((err) => {
      console.error(`/replay: ${objectPath}: not signed (${err.message}); serving the bytes`);
      return [];
    });
    if (one?.url && one.path === objectPath) {
      const expiresAt = new Date(Date.now() + REPLAY_LINK_SECONDS * 1000).toISOString();
      answer({ chunks: [], rows: parsed.chunks ?? [], signed: { object: one.url, expiresAt }, meta: parsed.meta }, LINK_HEADERS);
      return;
    }
  }
  const r = await fetch(`${SUPABASE_URL}/storage/v1/object/replays/${objectPath}`, {
    signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Bearer ${serviceKey}`, apikey: serviceKey },
  });
  if (!r.ok) {
    console.error(`/replay: object ${objectPath} answered ${r.status}`);
    answer(sqlAnswer(parsed, `object answered ${r.status}`));
    return;
  }
  let out;
  try {
    out = packedReplayToResponse(new Uint8Array(await r.arrayBuffer()), parsed.meta, parsed.chunks ?? []);
  } catch (err) {
    // A corrupt object is a reason to serve the rows, not a 500: the SQL answer, said to be that.
    console.error(`/replay: object ${objectPath} unreadable: ${err.message}`);
    answer(sqlAnswer(parsed, `object unreadable: ${err.message}`));
    return;
  }
  answer(out, tagged);
}

// WHICH `connections.environment` ROWS THIS READ IS ABOUT. Same rule, same
// default, same variable as the service that WRITES them —
// `connectConfig` in apps/connect-server/lib/config.ts. Two processes reading
// one table have to agree about this or the dashboard reads rows nobody writes:
// that is OBS-38(a), where a workspace held both a production and a
// development `github` row and the card picked whichever the tie-break landed
// on. apps/web/tests/connections-environment.test.ts pins the two together.
const CONNECT_ENVIRONMENT =
  process.env.CONNECT_ENVIRONMENT === 'development' ? 'development' : 'production';

// Read-only: the workspace's connection rows (connect-server's write side
// lives on :8788). Same TTL-cache posture as the route table, but the query
// returns rows, not one blob.
//
// The environment is in the key as well as the query — a key of
// `connections|<ws>` would serve one environment's rows to a process reading
// the other for a whole TTL.
async function connections(req, res, ws) {
  const key = `connections|${ws}|${CONNECT_ENVIRONMENT}`;
  const hit = cache.get(key);
  if (!hit || Date.now() - hit.at >= 30_000) {
    const { rows } = await query(CONNECTIONS_SQL, [ws, CONNECT_ENVIRONMENT]);
    cache.set(key, { at: Date.now(), body: JSON.stringify(rows) });
  }
  sendRead(req, res, cache.get(key).body);
}

// L4 / L6: every JSON read carries a hash of its body as an ETag, so a poll of a quiet site, and a
// reload whose figures have not changed, is answered 304 with no body (`/summary` alone is ~25 KB).
// The reply is `private, no-cache` (C23): only the person's own browser keeps it, and asks again
// every time. Hashed per reply, not stored: the cache entry stays as it is.
function sendRead(req, res, body) {
  const etag = `"${createHash('sha1').update(body).digest('base64url')}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag }).end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag });
  res.end(body);
}

// Live's stream, polled every 10 seconds (L4). Asks for the newest 60 among events
// received in the last day first, and only widens when the SQL says that tier
// cannot be the answer (`complete`, explore-sql.mjs) — so a busy site reads
// one recent partition and a quiet site still gets its last 60, however old.
// The last tier is unbounded, so the loop always ends with a body.
async function eventsRecent(req, res, ws) {
  const key = `/events-recent|${ws}|`;
  const hit = cache.get(key);
  let body = hit && Date.now() - hit.at < 10_000 ? hit.body : null;
  if (body === null) {
    for (const tier of EVENTS_RECENT_TIERS) {
      const { rows } = await query(EVENTS_RECENT_SQL, [ws, tier]);
      if (rows[0].complete) {
        body = JSON.stringify(rows[0].blob);
        break;
      }
    }
    cache.set(key, { at: Date.now(), body });
  }
  sendRead(req, res, body);
}

async function funnel(req, res, url, ws) {
  let from, to, sql, stepParams, steps, device;
  try {
    [from, to] = funnelDates(url);
    steps = JSON.parse(url.searchParams.get('steps') ?? '[]');
    device = url.searchParams.get('device') ?? undefined;
    ({ sql, stepParams } = buildFunnelSql(steps, device)); // validates shape + device, throws on junk
  } catch {
    res.writeHead(400).end();
    return;
  }
  // CVL-388 S16: a site too big to count live is refused before events_v2 is read, with yesterday
  // offered when one day fits; a count the database cancels for time is a refusal too, never a 502.
  const refuse = (body) => {
    console.info(JSON.stringify({ metric: 'read.refused', reason: body.refused, route: '/funnel', ws, from, to }));
    res[ROOM_REFUSED] = body.refused;
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const zone = await reportZone(ws);
  // CVL-388 S17: a window whose closed days are all stored (funnel_daily) is answered from them, today live.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date());
  const stored = await readStoredFunnel((q, p) => query(q, p).then((r) => r.rows), { ws, steps, from, to, today, device });
  if (stored) return sendRead(req, res, JSON.stringify(stored));
  // CVL-582 S17c (review #1836 r2): the count below reads events_v2: over an archived month it refuses, naming it.
  try {
    await refuseArchived((q, p) => query(q, p).then((r) => r.rows), ws, from, to);
  } catch (err) {
    if (err?.code !== 'archived') throw err;
    return archivedReply(res, err, from, to);
  }
  // Yesterday in the site's report zone, the day the page's "Show yesterday" asks for.
  const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date(Date.now() - 86_400_000));
  const size = (await query(FUNNEL_SIZE_SQL, [ws, from, to, yesterday])).rows[0] ?? {};
  if (Number(size.win ?? 0) > FUNNEL_LIVE_MAX_PAGEVIEWS) {
    const dayFits = !(from === yesterday && to === yesterday) && Number(size.on_day ?? 0) <= FUNNEL_LIVE_MAX_PAGEVIEWS;
    // CVL-769: days the night run stores (not all stored yet, or they would have answered above): when it next starts.
    const pending = nightCount({ from, to, today, device, now: Date.now(), zone });
    refuse({ refused: 'too_big', from, to, yesterday: dayFits ? yesterday : null, ...(pending ? { pending } : {}) });
    return;
  }
  const key = `funnel|${ws}|${from}|${to}|${device ?? ''}|${JSON.stringify(steps)}`;
  let body;
  try {
    body = await cached(key, 60_000, sql, [ws, from, to, ...stepParams]);
  } catch (err) {
    if (err.code === '57014' || /statement timeout/.test(err.message ?? '')) return refuse({ refused: 'too_slow', from, to });
    throw err;
  }
  sendRead(req, res, body);
}

export { STOPPED_BUDGET_MS };

// CVL-889 S5, "Who stopped here?": one page of the visits behind a funnel step's "Did not go on" (funnel-stopped.mjs),
// for Visits to list. The same window rule and funnel checks as /funnel; the count is /funnel's own, read by the page.
async function funnelStopped(req, res, url, ws) {
  let from, to, steps, at;
  const device = url.searchParams.get('device') ?? undefined;
  const cursor = url.searchParams.get('cursor');
  try {
    [from, to] = funnelDates(url);
    steps = JSON.parse(url.searchParams.get('steps') ?? '[]');
    at = Number(url.searchParams.get('at'));
    buildFunnelStoppedSql(steps, device, at); // throws on a funnel, step or device /funnel would refuse
  } catch {
    res.writeHead(400).end();
    return;
  }
  // CVL-582 S17c GATE: the chain reads raw events, as /funnel's live count does: over an archived month it refuses.
  if (await answeredArchived(res, ws, [from, to])) return;
  const key = `funnel-stopped|${ws}|${from}|${to}|${device ?? ''}|${at}|${cursor ?? ''}|${JSON.stringify(steps)}`;
  const load = async () => readStopped(async (q, p) => (await query(q, p)).rows,
    { ws, from, to, steps, device, at, cursor, deadline: Date.now() + STOPPED_BUDGET_MS });
  let body;
  try {
    body = await cached(key, 60_000, null, null, load);
  } catch (err) {
    if (/^bad /.test(err?.message ?? '')) {
      res.writeHead(400).end();
      return;
    }
    throw err;
  }
  sendRead(req, res, body);
}

// The Sessions list, one keyset page at a time (sessions-sql.mjs); 400 and cache as the route table.
async function sessions(req, res, url, ws) {
  let win, q;
  try {
    win = dateWindow(url);
    q = buildSessionsSql(url.searchParams);
  } catch {
    res.writeHead(400).end();
    return;
  }
  // CVL-582 S17c GATE: each listed visit's counts come from its events (KEY_COUNTS); over an archived month they refuse.
  if (await answeredArchived(res, ws, win)) return;
  sendRead(req, res, await cached(`/sessions|${ws}|${win.join('|')}|${q.key}`, 60_000, q.sql, [ws, ...win, ...q.params]));
}

/**
 * CVL-388 QA-013: the "what they did" picker's counts (sessions-sql.mjs SESSIONS_DID_SQL), per range. A read the
 * database cancels for time falls back to the steps seen in the range, uncounted (`counted: false`), so the
 * [removed when published: a note that named a real site or a private business detail]
 */
/** QA-098: the counted "what they did" read's own time box. */
export const DID_BOX_MS = 5_000;
async function sessionsDid(req, res, url, ws) {
  let win;
  try {
    win = dateWindow(url);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const key = `/sessions-did|${ws}|${win.join('|')}`;
  const params = [ws, ...win];
  // [removed when published: a note that named a real site or a private business detail]
  // big for 5 s gets its uncounted steps at ~5.5 s instead of 10. The real count on any size is a V389 grain.
  // QA-098 (flip 2): on a site rebuilt with the `key_sessions` grain, the count comes from the rollup (rollup-read.mjs
  // READS 'sessions-did', which reads raw itself on any other site), inside the same box.
  const boxed = (fn) => poolSnapshot(pool)(async (q) => {
    await q(`set local statement_timeout = '${DID_BOX_MS}ms'`);
    return fn(q);
  });
  const load = !pool.connect ? undefined
    // [removed when published: a note that named a real site or a private business detail]
    : rollupReadOn('sessions-did') ? async () => {
      // The zone first: ms times the read alone, as the other rooms' lines do (BL #2737 INFO).
      const zone = await reportZone(ws);
      const t0 = Date.now();
      const info = {};
      const row = await readRolledUp(boxed, 'sessions-did', params, zone, info);
      const line = readServedLine('/sessions-did', info, Date.now() - t0);
      if (line) console.info(JSON.stringify(line));
      return row;
    }
    : async () => boxed(async (q) => (await q(zoned(SESSIONS_DID_SQL, await reportZone(ws)), params))[0]);
  // CVL-582 S17c GATE: the raw count, and the raw keys below, over an archived month refuse (the rollups keep it).
  if (!rollupReadOn('sessions-did') && await answeredArchived(res, ws, win)) return;
  try {
    sendRead(req, res, await cached(key, 300_000, SESSIONS_DID_SQL, params, load));
  } catch (err) {
    if (!(err.code === '57014' || /statement timeout/.test(err.message))) throw err;
    if (await answeredArchived(res, ws, win)) return;
    // CVL-832: which read was refused (the rollup read's context when it ran, else the raw one).
    const read = { variant: err.readContext?.variant ?? 'raw', fallback: err.readContext?.reason ?? null };
    console.info(JSON.stringify({ metric: 'read.refused', reason: 'too_slow', route: '/sessions-did', ws, from: win[0], to: win[1], ...read }));
    refusedSignal('/sessions-did', ws, { from: win[0], to: win[1], ...read });
    res[ROOM_REFUSED] = 'too_slow'; // answered with the keys only: the counts were refused
    sendRead(req, res, await cached(`${key}|keys`, 300_000, SESSIONS_DID_KEYS_SQL, [ws, ...win]));
  }
}

// Exported for the staging wrapper (staging/api/stats) — the whole per-request
// behavior, minus the socket. Local behavior is unchanged: main() below binds
// this same function to 127.0.0.1:8787.
/**
 * CVL-966: every request's load time, per room (room-load.mjs). One clock read before and after the request, the
 * outcome from the status and the refusal mark (ROOM_REFUSED, set where each refusal is written) and whether only the
 * cache answered; no await and no I/O added, and a throw in the noting never reaches the request.
 */
const roomRequest = new AsyncLocalStorage();
let rooms = null;
/** The room a path counts under: a path this file answers (DIRECT_PATHS, ROUTES), else 'other'. Never the URL. */
export const roomOf = (path) => ((rooms ??= new Set([...DIRECT_PATHS, ...Object.keys(ROUTES)])).has(path) ? path : 'other');
/** The outcome a finished request counts under. */
export function roomOutcome(res, counts, leftEarly) {
  if (leftEarly) return 'left';
  if (res[ROOM_REFUSED]) return res[ROOM_REFUSED];
  const status = res.statusCode ?? 200;
  if (status >= 500) return 'error';
  if (status >= 400) return 'client';
  return counts.hit > 0 && counts.miss === 0 ? 'cached' : 'ok';
}
let noteRoomLoad = noteRoom;
/** Test seam: replace the noting (null restores it). */
export function setRoomNoteForTesting(fn) {
  noteRoomLoad = fn ?? noteRoom;
}

export async function handleRequest(req, res) {
  const t0 = performance.now();
  const counts = { hit: 0, miss: 0 };
  let threw = false;
  try {
    return await roomRequest.run(counts, () => serveRequest(req, res));
  } catch (err) {
    threw = true;
    throw err;
  } finally {
    try {
      const url = new URL(req.url, 'http://localhost');
      const p = url.searchParams;
      const room = roomOf(url.pathname);
      // BL #2651 LOW-1: /workspaces is the one path the wrapper's membership door does not check (the bootstrap
      // circle), so its ?ws is whatever the caller typed: it is never a key ('-'), or one caller could mint rows.
      noteRoomLoad(room, room === '/workspaces' ? null : p.get('ws'), windowClass(p.get('from'), p.get('to')),
        threw ? 'error' : roomOutcome(res, counts, req.destroyed && !res.writableEnded), performance.now() - t0);
    } catch { /* the speed watch must never be the request's failure */ }
  }
}

async function serveRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const caller = callerFrom(req);
  // L14: the request closing before its answer is written means the browser stopped waiting. A request
  // that cannot say so (no events) is read as before.
  const left = typeof req.on === 'function' ? new AbortController() : null;
  req.on?.('close', () => { if (!res.writableEnded) left.abort(); });
  try {
    // Answered before the workspace gate, because it is what a client calls to
    // find out which workspaces IT has. Requiring ?ws here would be the same
    // bootstrap circle that put a hardcoded roster in the browser. Answered
    // before it, not without it: the roster is filtered to the caller.
    if (url.pathname === '/workspaces') {
      const { userId, owner, viewWs } = caller;
      if (viewWs) {
        sendRead(req, res, onlyWorkspace(await cached('/workspaces|*', 60_000, WORKSPACES_SQL, [null, true]), viewWs));
        return;
      }
      // Fail closed. No identity means there is nobody to filter for, and an
      // unfiltered roster is the disclosure this route was fixed for — so it
      // is a refusal, never a full or partial list. (A query error below is
      // the 502 in the catch, for the same reason.)
      if (!owner && !userId) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }
      // PER-IDENTITY CACHE KEY. The key used to be the literal '/workspaces' —
      // one global 60-second entry over per-user data, so the first caller's
      // roster answered every other caller for a minute. That is the same
      // cross-tenant disclosure as the missing WHERE clause, arriving through
      // memory instead of SQL, and a filtered query behind a global key would
      // still leak. Owners share one entry ('*') because the owner rule is one
      // email; everyone else is keyed by their own user id.
      const key = `/workspaces|${owner ? '*' : userId}`;
      // ?want=<id>: the link names this site. A site created a moment ago is not
      // in a roster cached before it (the create runs in another function, which
      // cannot clear this cache), so a cached roster without it is read again
      // rather than answering "you don't have access" for a minute. The read is
      // still filtered to the caller: a want that is not theirs changes nothing.
      const want = url.searchParams.get('want');
      // ponytail: a want that is never theirs re-reads on each request (one filtered query, as an uncached read); rate-limit per identity if it is ever abused.
      if (want && UUID_RE.test(want) && cache.get(key) && !cache.get(key).body.includes(want)) cache.delete(key);
      const body = await cached(
        key,
        60_000,
        WORKSPACES_SQL,
        [userId, owner],
      );
      sendRead(req, res, body);
      return;
    }
  } catch (err) {
    if (poolBusy(err)) return refuseBusy(res, url, null);
    console.error('/workspaces query failed:', err.message);
    await report(err, '/workspaces');
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'query failed' }));
    return;
  }
  const ws = url.searchParams.get('ws') ?? (await defaultWorkspace());
  if (!ws || !UUID_RE.test(ws)) {
    res.writeHead(400).end();
    return;
  }
  let readCtx = { ws };
  let cacheKey = null; // CVL-832: the read's own cache key, so a too_slow refusal can find the same window's last answer
  try {
    if (url.pathname === '/screenshot') {
      await screenshot(req, res, url, ws);
      return;
    }
    if (url.pathname === '/replay') {
      await replay(req, res, url, ws, callerFrom(req));
      return;
    }
    if (url.pathname === '/funnel') {
      await funnel(req, res, url, ws);
      return;
    }
    if (url.pathname === '/funnel-stopped') {
      await funnelStopped(req, res, url, ws);
      return;
    }
    if (url.pathname === '/sessions') {
      await sessions(req, res, url, ws);
      return;
    }
    if (url.pathname === '/sessions-did') {
      await sessionsDid(req, res, url, ws);
      return;
    }
    if (url.pathname === '/events-recent') {
      await eventsRecent(req, res, ws);
      return;
    }
    if (url.pathname === '/connections') {
      await connections(req, res, ws);
      return;
    }
    const route = ROUTES[url.pathname];
    if (!route) {
      res.writeHead(404).end();
      return;
    }
    // Outside the 400 below: a failed lookup is the database failing (502), not the request. Every route
    // reads it (K3): it is in the cache key, so after the owner changes the zone no answer counted in the
    // old one is served once the lookup's minute is up, however long the route caches.
    const { tz: zone, created } = await siteZone(ws);
    let extra;
    try {
      extra = route.extra(url, caller, zone, created);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const params = [ws, ...extra];
    readCtx = readContext(params, null, route.tailBound ? 'tail_bound' : 'raw', null);
    // /summary /analytics /paths /pages /heatmap-pages /live may read the daily rollups when
    // CVL_ROLLUP_READS names them (rollup-read.mjs); unset, every one (DEFAULT_ROLLUP_READS).
    const name = url.pathname.slice(1);
    // CVL-582 S17c (review #1836): read raw over a month this site's events were dropped from (archived), that month
    // would read as zero, so these refuse and name it, as a too-slow read does.
    const archived = ARCHIVE_WINDOW[url.pathname];
    if (archived && !rollupReadOn(name) && await answeredArchived(res, ws, archived(url, extra))) return;
    // CVL-388 QA-094: a route whose tail is bounded by the rollup watermark reads the watermark first and runs
    // with it as a constant (page-types-sql.mjs TAIL_BOUND), so the planner can use the received_at index.
    // [removed when published: a note that named a real site or a private business detail]
    const load = rollupReadOn(name) ? async () => {
      const t0 = Date.now();
      const info = {};
      const row = await readRolledUp(poolSnapshot(pool), name, params, zone, info);
      const line = readServedLine(url.pathname, info, Date.now() - t0);
      if (line) console.info(JSON.stringify(line));
      return row;
    }
      : route.tailBound ? async () => readTailBound(route.sql, ws, params, zone)
      : route.load ? (signal) => route.load(params, signal)
      : undefined;
    cacheKey = `${url.pathname}|${ws}|${zone}|${extra.join('|')}`;
    const body = await cached(cacheKey, route.ttl, route.sql, params, load, route.ttlFor, left?.signal ?? null);
    sendRead(req, res, caller.viewWs && url.pathname === '/summary' ? onlyWorkspace(body, caller.viewWs) : body);
  } catch (err) {
    // A caller who left is not answered, and its cancelled read is not a failure.
    if (left?.signal.aborted) return;
    // CVL-582 S17c: a window over an archived month (a raw-only route, or a rollup room that fell back to raw), said.
    if (err?.code === 'archived') {
      let w = [null, null];
      try { w = dateWindow(url); } catch { /* a route with no dates: the months say it */ }
      return archivedReply(res, err, ...w);
    }
    // CVL-388 QA-012: a read cancelled by the role's statement_timeout is a window too big to read in time,
    // not a broken site: an honest refusal the Traffic, Site health and Recordings rooms say. Not cached, and
    // not a platform error (it alerted as CVA-7): one structured log line, counted from the logs.
    if (TIME_BOXED.has(url.pathname) && (err.code === '57014' || /statement timeout/.test(err.message))) {
      // CVL-832: which read was refused: the rollup read's own context when it ran (readRolledUp sets it), else this
      // route's (raw or tail-bound). `fallback` is why the rollups were not read; null when they were, or never tried.
      const ctx = err.readContext ?? readCtx;
      // CVL-863: /summary's window is its own (summaryWindow: 60 days in the site's zone by default), as its read had it.
      const [from, to] = url.pathname === '/summary' && ctx?.from && ctx?.to ? [ctx.from, ctx.to] : dateWindow(url);
      const read = { variant: ctx?.variant ?? null, fallback: ctx?.reason ?? null };
      // CVL-832 (Orch 8 Nov): /analytics serves the last good answer of the SAME key (route, site, zone, window) when it
      // is at most ANALYTICS_STALE_MAX_MS old, marked stale with the time it was read: never presented as fresh. Env flags
      // that shape the answer are fixed for the process, and a deploy starts with an empty cache.
      // Only a request of exactly ws, from and to (what the key holds): any other parameter, a filter a later change might
      // add, stands the stale path aside rather than answer it with an unfiltered read.
      const plain = [...url.searchParams.keys()].every((k) => k === 'ws' || k === 'from' || k === 'to');
      const kept = url.pathname === '/analytics' && cacheKey && plain ? cache.get(cacheKey) : null;
      const stale = kept && Date.now() - kept.at <= ANALYTICS_STALE_MAX_MS ? kept : null;
      const served = stale ? { served: 'stale', stale_age_s: Math.round((Date.now() - stale.at) / 1000) } : {};
      console.info(JSON.stringify({ metric: 'read.refused', reason: 'too_slow', route: url.pathname, ws, from, to, ...read, ...served }));
      refusedSignal(url.pathname, ws, { from, to, ...read });
      res[ROOM_REFUSED] = 'too_slow'; // a stale answer too: the read itself was refused
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(stale
        ? JSON.stringify({ ...JSON.parse(stale.body), stale: true, asOf: new Date(stale.at).toISOString() })
        : JSON.stringify({ refused: 'too_slow', from, to }));
      return;
    }
    if (poolBusy(err)) return refuseBusy(res, url, ws);
    console.error(`${url.pathname} query failed:`, err.message);
    await report(err, url.pathname, readCtx);
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'query failed' }));
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  http.createServer(handleRequest).listen(PORT, '127.0.0.1', () => {
    console.log(`live server on http://127.0.0.1:${PORT}/live`);
  });
}
