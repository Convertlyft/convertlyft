import pg from 'pg';
import { makePool, makeRolePool } from './db.mjs';

/**
 * Public-key → workspace, for the two routes the TRACKER calls.
 *
 * PUBLIC KEY ONLY, and this is a deliberate narrowing of what the archived
 * Next route (`.archive/web/app/api/heatmap/ingest/route.ts`) accepted.
 * That handler took either key through `findWorkspaceByKey`. Three reasons it
 * does not here:
 *
 *  1. Nothing that calls these routes HOLDS a secret key. The tag reads
 *     `data-workspace-key` off its own script element and passes that one
 *     string to both lanes (packages/tracker/src/lanes.ts), and every archived
 *     test of the pointer lane authenticates with `ws.public_key`.
 *  2. Both routes answer `access-control-allow-origin: *` to pages on customer
 *     domains. A route that accepts a full-tenant credential over open CORS is
 *     a route inviting somebody to put that credential in a page.
 *  3. The secret key is stored as `sk_` + sha256 and compared in constant time
 *     (packages/db/src/keys.ts). Matching it here would mean a SECOND
 *     implementation of that comparison in a second runtime — which is exactly
 *     the duplication that let the archived `readPoint` drift away from the
 *     columns it was supposed to write.
 *
 * A secret-shaped key is refused BEFORE any query, so this file never holds a
 * credential it has no business seeing.
 */

/** Keys are minted as `pk_` + 32 hex (packages/db/src/keys.ts). The bound is
 *  generous rather than exact — the column is unique and the query is indexed,
 *  so this only exists to keep junk out of the database round-trip. */
export const PUBLIC_KEY_MAX = 128;

/** The stored form of a secret key carries this prefix, as does a presented
 *  one. Neither may ever resolve a workspace here. */
const SECRET_KEY_PREFIX = 'sk_';

/**
 * Is this string worth a query? Pure, and the only input validation these two
 * routes do on the key.
 */
export function isPublicKeyShape(key) {
  return (
    typeof key === 'string' &&
    key.length > 0 &&
    key.length <= PUBLIC_KEY_MAX &&
    !key.startsWith(SECRET_KEY_PREFIX)
  );
}

const POOL_KEY = '__cvlWorkspaceKeyPool__';
const g = globalThis;

/** Test seam: inject a fake pg pool ({ query }) — pass null to restore. */
export function setWorkspacePoolForTesting(pool) {
  if (pool) g[POOL_KEY] = pool;
  else delete g[POOL_KEY];
}

/** Lazy singleton — Supabase transaction pooler (:6543), max 1 connection,
 *  the same serverless shape `_lib/gate.mjs` uses. */
export function workspacePool() {
  if (!g[POOL_KEY]) {
    const password = process.env.CONVERTLYFT_DB_PASSWORD;
    if (!password) return null;
    g[POOL_KEY] = makePool(pg, password);
  }
  return g[POOL_KEY];
}

/**
 * CVL-462 (c1): the pool an ingest lane WRITES on. With INGEST_DB_PASSWORD set, `cvl_ingest`'s own (0542: exactly
 * the lanes' tables, its own pooler backends, CVA-60); unset, the shared pool as before. The key lookup above stays
 * on the shared pool. The first use per instance logs which user the lane writes as, so a 42501 after the password
 * is set names the role that was refused.
 */
const loggedLanes = new Set();
/** Owner Q79 (CVL-462): the lanes switch onto cvl_ingest one per night, named in INGEST_ROLE_LANES (comma list). Unset:
 *  every lane, as before; an empty or unknown name grants nothing. Still nothing without INGEST_DB_PASSWORD. */
const onRoleLane = (lane, env) => env.INGEST_ROLE_LANES === undefined
  || env.INGEST_ROLE_LANES.split(',').map((name) => name.trim()).includes(lane);
export function ingestWritePool(lane, env = process.env) {
  const password = onRoleLane(lane, env) ? env.INGEST_DB_PASSWORD : undefined;
  const pool = password ? makeRolePool(pg, 'cvl_ingest', password) : workspacePool();
  if (pool && !loggedLanes.has(lane)) {
    loggedLanes.add(lane);
    console.log(`[cvl-db] ${lane} writes as ${password ? 'cvl_ingest' : 'postgres'} (pooler user ${password ? 'cvl_ingest' : 'postgres'}.<project ref>)`);
  }
  return pool;
}

/**
 * The workspace that owns this public key, or null when there is no such row.
 *
 * THROWS when the database cannot answer. That distinction is the whole point:
 * "no such workspace" and "we could not ask" are different facts, and a caller
 * that folded them together would cache a 404 for a workspace that exists.
 */
export async function findWorkspaceByPublicKey(key) {
  if (!isPublicKeyShape(key)) return null;
  const pool = workspacePool();
  if (!pool) throw new Error('CONVERTLYFT_DB_PASSWORD unset');
  const result = await pool.query(
    `SELECT id, replay_enabled, replay_visual_enabled, heatmap_enabled, public_key_revoked_at, ingest_disabled_at, site_url,
            tracker_config->>'capture' AS capture,
            tracker_config->'skip_paths' AS skip_paths, tracker_config->'mask_paths' AS mask_paths,
            tracker_config->'rec_gap' AS rec_gap
       FROM workspaces
      WHERE public_key = $1
      LIMIT 1`,
    [key],
  );
  return result.rows?.[0] ?? null;
}
