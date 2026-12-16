import { SUPABASE_SSL } from './supabase-ca.mjs'; // pinned Supabase CA (CVL-SEC-01)
export const DEFAULT_WORKSPACE = '345c7895-cf73-45be-a501-8d65948b82fa'; // [removed when published: a note that named a real site or a private business detail]
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * B2 (SPEED-SCALE-BUILD): the request pool's shape, shared by every staging function.
 *  - max 3: a Fluid instance serves requests concurrently, and max 1 queued them all behind one
 *    connection. Several modules used to hold their own max-1 pool; they now share ONE pool per
 *    instance (makePool below), so the instance holds at most 3 pooler clients, not one per module.
 *    CVL-462 (c): an ingest instance with INGEST_DB_PASSWORD set holds up to 3 more as cvl_ingest (makeRolePool),
 *    and Supavisor pools that user apart: check the pool headroom before the flip.
 *    Budget (re-read 2026-10-18, CVL-388 S0): Medium compute, Postgres max_connections 120 and
 *    600 pooler clients, behind Supavisor transaction mode, which multiplexes clients; A2 measures
 *    the ceiling before any max goes up.
 *  - connectionTimeoutMillis 3000: waiting for a free client (or a connect) gives up in 3 s, and the
 *    ingest lanes answer a fast 503 with CORS headers (isPoolBusy) instead of hanging the tag.
 *    Same region as the pooler (fra1 → eu-central-1); the 10 s the TLS slice set was measured from
 *    outside the EU.
 *  - query_timeout 10000: a client-side cap per query. Supavisor ignores statement_timeout as a
 *    startup parameter (measured 2026-10-12: `show statement_timeout` stayed 2min), and the role's
 *    own default is shared with pg_cron, so the cap lives here.
 *  - idleTimeoutMillis 5000: idle clients close instead of riding a suspended instance.
 */
export const REQUEST_POOL = Object.freeze({ max: 3, connectionTimeoutMillis: 3_000, query_timeout: 10_000, idleTimeoutMillis: 5_000 });

const SHARED_POOL_KEY = '__cvlSharedRequestPool__';

/**
 * 2026-10-16: which project a pool dials, and the fail-closed rule keeping previews off production.
 * A copy of packages/db/src/prod-db-guard.ts (a function here cannot import that package); why it
 * exists is written there, and staging/tests/prod-db-guard.test.mjs holds the two to one answer.
 */
export const PROD_SUPABASE_REF = 'xxxxxxxxxxxxxxxxxxxx';
const PROD_POOLER_HOST = 'aws-0-eu-central-1.pooler.supabase.com';

export function refuseProdDbOutsideProduction(target, env = process.env) {
  const tier = env.VERCEL_ENV;
  if (!tier || tier === 'production') return;
  if (String(target ?? '').includes(PROD_SUPABASE_REF)) {
    throw new Error(
      `[cvl-db] refusing to connect: this is a ${tier} deployment and its database target is the PRODUCTION ` +
        `Supabase project (${PROD_SUPABASE_REF}). Set SUPABASE_PROJECT_REF / SUPABASE_POOLER_HOST / DATABASE_URL ` +
        'to the staging project.',
    );
  }
}

/** The pooler-user connection string for the configured project (production when unset): `postgres`, or a lane's
 *  own role (CVL-462: `cvl_ingest`, 0542). */
export function poolerConnectionString(password, port, env = process.env, user = 'postgres') {
  const ref = env.SUPABASE_PROJECT_REF?.trim() || PROD_SUPABASE_REF;
  const host = env.SUPABASE_POOLER_HOST?.trim() || PROD_POOLER_HOST;
  if (!/^[a-z]{20}$/.test(ref)) throw new Error('[cvl-db] SUPABASE_PROJECT_REF is not a Supabase project ref');
  if (!/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host)) throw new Error('[cvl-db] SUPABASE_POOLER_HOST is not a Supabase pooler host');
  if (!/^[a-z_]+$/.test(user)) throw new Error('[cvl-db] not a pooler user name');
  const url = `postgresql://${user}.${ref}:${encodeURIComponent(password)}@${host}:${port}/postgres`;
  refuseProdDbOutsideProduction(url, env);
  return url;
}

export function makePool(pgModule, password) {
  const g = globalThis;
  if (g[SHARED_POOL_KEY]) return g[SHARED_POOL_KEY];
  const pool = new pgModule.Pool({
    connectionString: poolerConnectionString(password, 6543),
    ssl: SUPABASE_SSL,
    ...REQUEST_POOL,
  });
  // An idle client whose connection drops makes the pool emit 'error'; unheard, that kills the warm
  // instance (CVL-221; scale review 2026-10-06). Log it; the pool reconnects by itself.
  pool.on('error', (error) => {
    console.error('[cvl-db] idle pool client failed — connection dropped, not a query:', error);
    poolSignal('db.pool.idle_client_error', {});
  });
  timePool(pool, 'shared');
  g[SHARED_POOL_KEY] = pool;
  return pool;
}

/**
 * CVL-968 (a): time this pool's connects (packages/db/src/pool-wait.mjs, which explains the rest). Lazy, like
 * realPoolSignal below: the vendored module exists only in the deployed bundle, and a missing one times nothing.
 * ponytail: the connects before the import resolves (an instance's first request) go untimed.
 */
const realPoolWait = () => import('../../vendor/db/pool-wait-flush.mjs');
let loadPoolWait = realPoolWait;
function timePool(pool, label, { write = true } = {}) {
  void loadPoolWait()
    .then((m) => (write ? m.timeAndWrite(pool, label) : m.timeConnects(pool, label)))
    .catch(() => { /* never the request's trouble */ });
}
/** Test seam: the module to time pools with; null restores the vendored one. */
export function setPoolWaitForTesting(load) {
  loadPoolWait = load ?? realPoolWait;
}

/**
 * CVL-462 (c1): a pool that connects as a lane's own role (`cvl_ingest`, 0542), one per instance per role, kept apart
 * from the shared `postgres` pool so the pooler gives it backends of its own.
 */
export function makeRolePool(pgModule, user, password) {
  const key = `__cvlRolePool_${user}__`;
  const g = globalThis;
  if (g[key]) return g[key];
  const pool = new pgModule.Pool({
    connectionString: poolerConnectionString(password, 6543, process.env, user),
    ssl: SUPABASE_SSL,
    ...REQUEST_POOL,
  });
  pool.on('error', (error) => {
    console.error('[cvl-db] idle pool client failed — connection dropped, not a query:', user, error); // the shared pool's line, pinned by pool-error-listeners
    poolSignal('db.pool.idle_client_error', { user });
  });
  timePool(pool, user, { write: false }); // a lane's role does not own db_pool_wait_daily: the shared pool writes it
  g[key] = pool;
  return pool;
}

/**
 * The spine, PR3: a dropped idle client and a busy pool's 503 reach the platform errors table, throttled to
 * one capture per instance per minute with a count (server-errors.ts captureSignalThrottled), so a
 * busy storm is two rows, not a flood. Lazy, like gate.mjs's alarm: the vendored module exists
 * only in the deployed bundle. Never throws.
 */
const realPoolSignal = (signal, context) => {
  void import('../../vendor/db/server-errors.mjs')
    .then(({ captureSignalThrottled }) =>
      captureSignalThrottled('web', signal, context, { key: context.lane ?? '', warning: signal !== 'db.pool.busy' }))
    .catch(() => { /* the reporter must never be the second outage */ });
};
let poolSignal = realPoolSignal;

/** Test seam: pass null to restore the real reporter. */
export function setPoolSignalForTesting(fake) {
  poolSignal = fake ?? realPoolSignal;
}

/** An ingest lane answered 503 because the pool was busy (isPoolBusy). `lane` names the route. */
export function reportPoolBusy(lane) {
  poolSignal('db.pool.busy', { lane });
}

/** Test seam: forget the shared pool. */
export function resetSharedPoolForTesting() {
  delete globalThis[SHARED_POOL_KEY];
}

/**
 * B2: whether an error is the pool giving up — no free client inside connectionTimeoutMillis, a
 * connect that timed out, or a query past query_timeout. Those are "busy, try again", never a 500.
 */
export function isPoolBusy(error) {
  const message = String(error?.message ?? '');
  return (
    message.includes('timeout exceeded when trying to connect') ||
    message.includes('Connection terminated due to connection timeout') ||
    message.includes('Query read timeout')
  );
}
