import { gunzipSync } from 'node:zlib';
import pg from 'pg';
import { isPoolBusy, reportPoolBusy } from '../_lib/db.mjs';
import { json } from '../_lib/respond.mjs';
import { rateLimit as sharedRateLimit } from '../_lib/rate-limit.mjs';
import { findWorkspaceByPublicKey, ingestWritePool, isPublicKeyShape } from '../_lib/workspace-key.mjs';

// CVL-968 (a): this function's database waits count as '/api/heatmap/ingest' (pool-wait.mjs), from the route file, never the URL.
globalThis.__cvlPoolKind = '/api/heatmap/ingest';

/**
 * POST /api/heatmap/ingest — the pointer lane, on the deploy path.
 *
 * WHY THIS FILE EXISTS. The live handler is
 * `.archive/web/app/api/heatmap/ingest/route.ts`, which is read-only repo law
 * and is not in any current deploy target. It also carries a PRIVATE copy of
 * the point validator (`readPoint`), and that copy is the bug: CVL-317 added
 * `y_abs`, `x_pct_doc`, `target_fixed` and `element_text` to the table and to
 * the INSERT, and the archived copy projects a shape without them, so all four
 * would be written NULL by the very route the tracker sends them to. The
 * validator now lives beside the INSERT in `packages/db/src/heatmap-points.ts`
 * as `readHeatmapPoint`, and this route IMPORTS it. There is no second copy.
 *
 * CAN THIS AND THE ARCHIVED ROUTE BOTH BE LIVE? Yes, and it is safe, because a
 * page can only ever post to one of them. The tag derives this endpoint from
 * the origin that served `tracker.js`
 * (`packages/tracker/src/lanes.ts` — `scriptOrigin + '/api/heatmap/ingest'`),
 * there is exactly one such origin per page, and the lane has no
 * `data-endpoint` override — that attribute only redirects the EVENT ingest.
 * One batch, one host, one write. What the two routes DO share is the one
 * production database, so the thing to sequence is the SCHEMA, not the traffic:
 * see the not_migrated refusal below.
 *
 * PUBLIC KEY ONLY — a deliberate narrowing, argued in `_lib/workspace-key.mjs`.
 *
 * SEPARATE LANE, ON PURPOSE. Pointer samples are batched (the PRD exempts this
 * lane and replay from the no-batching rule), they never touch events_v2, and
 * they are rate-limited SEPARATELY from the event lane so a pointer flood can
 * never starve the ingest a customer's conversions ride on.
 */

/** Own budget, own key. 120 batches/min per workspace+sender is far more than
 *  a sampler flushing every 5s produces and far less than a flood needs. Keyed
 *  on the sender as well as the workspace because the public key is in every
 *  page's source: a per-workspace-only budget lets one reader spend a tenant's
 *  whole minute. */
export const HEATMAP_RATE_PER_MIN = 120;
/** CVL-462 row 23: one address across every key (a real sender writes to one site's key). */
export const HEATMAP_IP_RATE_PER_MIN = 2 * HEATMAP_RATE_PER_MIN;

/** A batch is at most 200 points of a few hundred bytes. This is the wall in
 *  front of the JSON parser, not a business rule. */
const MAX_BODY = 512 * 1024;

const CORS = { 'access-control-allow-origin': '*' };

// --- the runtime: the vendored half of packages/db ---------------------------

/**
 * `staging/` deploys as its own Vercel project and uploads only its own
 * directory, so it cannot import `../../packages/db/src/*.ts` at run time.
 * `scripts/build-staging.mjs` esbuild-bundles those modules into
 * `staging/vendor/db/` — the same mechanism that already vendors
 * connect-server — and this loads them lazily so a test can inject the real
 * source modules instead.
 */
let runtimeOverride = null;
let modules = null;

/** Test seam: inject { readHeatmapPoint, insertHeatmapPoints, admitHeatmapPoints,
 *  HEATMAP_MAX_BATCH_POINTS, isBotUserAgent, isDatacenterAddress, originAllowed, driver } — null to restore. */
export function setHeatmapRuntimeForTesting(injected) {
  runtimeOverride = injected;
}

async function loadRuntime() {
  if (runtimeOverride) return runtimeOverride;
  if (!modules) {
    const [points, ua, dc, origin, paths, errors] = await Promise.all([
      import('../../vendor/db/heatmap-points.mjs'),
      import('../../vendor/db/ua-denylist.mjs'),
      import('../../vendor/db/datacenter-ip.mjs'),
      import('../../vendor/db/ingest-origin.mjs'),
      import('../../vendor/db/recording-paths.mjs'),
      import('../../vendor/db/server-errors.mjs'),
    ]);
    modules = {
      readHeatmapPoint: points.readHeatmapPoint,
      insertHeatmapPoints: points.insertHeatmapPoints,
      admitHeatmapPoints: points.admitHeatmapPoints,
      HEATMAP_MAX_BATCH_POINTS: points.HEATMAP_MAX_BATCH_POINTS,
      isBotUserAgent: ua.isBotUserAgent,
      isDatacenterAddress: dc.isDatacenterAddress,
      originAllowed: origin.originAllowed,
      pathRulesFrom: paths.pathRulesFrom,
      signal: (name, context, warning) => errors.captureSignalThrottled('web', name, context, { warning }),
      refusedBodyFacts: errors.refusedBodyFacts,
    };
  }
  // The MODULES are cached; the driver is not. `workspacePool()` answers null
  // until CONVERTLYFT_DB_PASSWORD is set, and a driver captured over that null
  // would stay broken for the life of the instance even after the pool became
  // available. Rebuilding it is one object literal and closes that off.
  // CVL-462 (c1): the writes go on cvl_ingest's own pool once INGEST_DB_PASSWORD is set (workspace-key.mjs).
  return { ...modules, driver: pgDriver(ingestWritePool('heatmap')) };
}

/** The `PgDriver` shape `packages/db` writes against, over a `pg` pool. Only
 *  the three methods `insertHeatmapPoints` uses; `close()` is the pool's. */
export function pgDriver(pool) {
  const over = (client) => ({
    query: async (sql, params = []) => (await client.query(sql, params)).rows,
    exec: async (sql, params = []) => {
      await client.query(sql, params);
    },
    transaction: () => {
      throw new Error('nested transactions are not supported');
    },
  });
  return {
    ...over(pool),
    async transaction(fn) {
      const client = await pool.connect();
      let broken;
      try {
        // CVL-462 (b), CVA-60: READ WRITE, so a read-only default left on a pooled backend cannot refuse the insert.
        await client.query('BEGIN READ WRITE');
        const out = await fn(over(client));
        await client.query('COMMIT');
        return out;
      } catch (error) {
        // A failed transaction may leave the connection mid-transaction (a client-side
        // query_timeout does not end it): destroy it, never hand it back to the pool.
        // Incident 2026-10-16: a leftover READ ONLY transaction refused ingest INSERTs.
        broken = error;
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release(broken);
      }
    },
  };
}

// --- the guards --------------------------------------------------------------

/**
 * The sender, as the PLATFORM reports it — never the leftmost X-Forwarded-For
 * entry. Every entry in that header is written by the client unless you know
 * exactly how many trusted hops are in front of you, so a budget keyed on it is
 * a budget an attacker resets by editing a request. `x-real-ip` (Vercel) and
 * `cf-connecting-ip` (Cloudflare) are written by the proxy in front of us.
 *
 * With no proxy header the key is a CONSTANT, so the endpoint is throttled as a
 * whole. That over-throttles rather than under-throttles, which is the right
 * way for this to be wrong.
 */
function clientIp(req) {
  const h = req.headers ?? {};
  return String(h['x-real-ip'] ?? h['cf-connecting-ip'] ?? 'unknown');
}

const RATE_KEY = '__cvlStagingHeatmapRate__';
const g = globalThis;

export function resetHeatmapRateForTesting() {
  g[RATE_KEY] = new Map();
}

/**
 * Fixed one-minute window, in memory. This is a COST, not a cap: each
 * serverless instance keeps its own counters, so N instances mean N times the
 * ceiling and a cold start resets the window. It raises the price of a flood
 * and buys time. The bound that actually HOLDS is
 * `HEATMAP_MAX_POINTS_PER_SESSION`, enforced in Postgres under a per-session
 * advisory lock inside `insertHeatmapPoints`.
 * The limiter is _lib/rate-limit.mjs, on this lane's own map.
 */
const rateLimit = (key, limitPerMin, now = Date.now()) => sharedRateLimit(key, limitPerMin, now, RATE_KEY);

function readRawBody(req, max) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      size += buf.length;
      if (size > max) return finish(null);
      chunks.push(buf);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
}

// --- the route ---------------------------------------------------------------

export default async function handler(req, res) {
  const method = (req.method ?? 'POST').toUpperCase();

  // The tag posts a string body with no custom header, which is CORS-safelisted
  // and never preflighted. This answers anyway: a preflight that 405s is a lane
  // that goes completely silent the day somebody adds a header.
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      ...CORS,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    });
    return res.end();
  }
  if (method !== 'POST') {
    return json(res, 405, { error: 'this endpoint answers POST' }, { ...CORS, allow: 'POST, OPTIONS' });
  }

  const { readHeatmapPoint, insertHeatmapPoints, admitHeatmapPoints, HEATMAP_MAX_BATCH_POINTS, isBotUserAgent, isDatacenterAddress, originAllowed, driver, pathRulesFrom, signal, refusedBodyFacts } =
    await loadRuntime();

  // Bots never contribute a heatmap. Same 202-and-store-nothing shape the event
  // lane uses, so a crawler learns nothing from the difference. A cloud or hosting
  // address is a bot too, as on the replay lane (CVL-473).
  if (isBotUserAgent(String(req.headers?.['user-agent'] ?? '')) || isDatacenterAddress(clientIp(req))) {
    return json(res, 202, { ok: true }, CORS);
  }

  const raw = await readRawBody(req, MAX_BODY);
  let body;
  try {
    // CVL-499 S3: a batch may arrive gzipped. A gzip body starts 1f 8b, so the tag sends no header (one would cost a
    // CORS preflight per batch), and MAX_BODY bounds what it inflates to as it bounds a plain body.
    const text = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw, { maxOutputLength: MAX_BODY }) : raw;
    body = JSON.parse(text.toString('utf8'));
  } catch (err) {
    // CVL-882 (Orch, 12 Nov): counted, with what the body says about itself (server-errors.ts refusedBodyFacts), never
    // its content: whether Safari 16 cuts this gzip as it cut the recorder's is read from these rows before any tag fix.
    // A body past MAX_BODY is read as null (readRawBody): too_large, nothing more to say.
    // A gzip that inflates but is not JSON throws JSON.parse's SyntaxError (no code): "json", as on the main ingest.
    const zlib = !raw ? 'too_large' : err instanceof SyntaxError || !(raw[0] === 0x1f && raw[1] === 0x8b) ? 'json' : String(err?.code ?? 'gzip');
    signal?.('heatmap.rejected.malformed', { lane: 'heatmap', ...(raw ? refusedBodyFacts?.(raw, req.headers?.['user-agent'], zlib) : { zlib }) }, true);
    return json(res, 400, { error: 'invalid JSON body' }, CORS);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return json(res, 400, { error: 'invalid JSON body' }, CORS);
  }

  const key = typeof body.workspace_key === 'string' ? body.workspace_key : '';
  if (!isPublicKeyShape(key)) {
    return json(res, 401, { error: 'unknown workspace_key' }, CORS);
  }

  // Before the lookup, so a refused request costs no database round trip.
  // CVL-462 row 23 (NV-12): the key is the caller's choice, so a sender with fresh keys opened a fresh budget per key;
  // the address's own bucket, across keys, bounds the lookups one sender can cause.
  const ip = clientIp(req);
  const byIp = rateLimit(`heatmap-ip|${ip}`, HEATMAP_IP_RATE_PER_MIN);
  const rl = byIp.ok ? rateLimit(`heatmap|${key}|${ip}`, HEATMAP_RATE_PER_MIN) : byIp;
  if (!rl.ok) {
    return json(res, 429, { error: 'rate limited' }, { ...CORS, 'retry-after': String(rl.retryAfter) });
  }

  let workspace;
  try {
    workspace = await findWorkspaceByPublicKey(key);
  } catch (cause) {
    console.error('[cvl-heatmap-ingest] workspace lookup failed:', cause);
    return json(res, 503, { error: 'we could not read that workspace' }, CORS);
  }
  if (!workspace) return json(res, 401, { error: 'unknown workspace_key' }, CORS);
  if (workspace.public_key_revoked_at) {
    return json(res, 403, { error: 'workspace public key has been revoked' }, CORS);
  }
  // Audit 1.1: the event lane's rule — another site's page is refused; no Origin
  // or "null" passes (packages/db/src/ingest-origin.ts).
  if (!originAllowed(req.headers?.origin ?? null, workspace.site_url ?? null)) {
    return json(res, 403, { error: 'this key belongs to another site — points are taken only from pages on that site' }, CORS);
  }

  // Admin A7 (decisions §6.3 R16): the ingest pause (workspaces.ingest_disabled_at,
  // set by "Pause ingest" and by "Suspend + lock") stops this lane too, as it
  // stops the event lane (CVL-354): 202 so nothing retries, `disabled` so the tag stops.
  if (workspace.ingest_disabled_at) {
    return json(res, 202, { ok: true, stored: 0, disabled: true }, CORS);
  }

  // The kill switch, and the default. Server-side on purpose: flipping a
  // boolean stops a runaway lane for every page immediately, where a tracker
  // [removed when published: a note that named a real site or a private business detail]
  if (workspace.heatmap_enabled !== true) {
    return json(res, 202, { ok: true, stored: 0, reason: 'heatmap lane is off for this workspace' }, CORS);
  }

  const rawPoints = Array.isArray(body.points) ? body.points : null;
  if (!rawPoints) return json(res, 400, { error: 'points must be an array' }, CORS);
  if (rawPoints.length > HEATMAP_MAX_BATCH_POINTS) {
    return json(res, 413, { error: `at most ${HEATMAP_MAX_BATCH_POINTS} points per batch` }, CORS);
  }

  let points = rawPoints.map(readHeatmapPoint).filter((p) => p !== null);
  const malformed = rawPoints.length - points.length;
  if (points.length === 0) {
    return json(res, 202, { ok: true, stored: 0, dropped: 0, malformed }, CORS);
  }

  // One batch is one session by construction; anything else is a client bug and
  // is refused rather than split, because the per-session cap is what bounds
  // this lane and a mixed batch would walk around it.
  const session = points[0].session_id;
  if (points.some((p) => p.session_id !== session)) {
    return json(res, 400, { error: 'a batch carries exactly one session' }, CORS);
  }

  // CVL-462 part B: the site's "pages to skip / mask" rules, enforced here too (a stale or edited tag that sent
  // anyway). They ride the key lookup's row (workspace-key.mjs), so no query; null for a site without rules.
  const pathRules = pathRulesFrom?.({ skip_paths: workspace.skip_paths, mask_paths: workspace.mask_paths }) ?? null;
  if (pathRules) {
    // Skip is the tag's test on location.pathname: the part before any `#`. Mask uses the whole path, as the tag.
    points = points.filter((p) => !pathRules.skip(p.path.split('#')[0])).map((p) => ({ ...p, path: pathRules.mask(p.path) }));
    if (points.length === 0) return json(res, 202, { ok: true, stored: 0, dropped: 0, malformed, reason: 'skipped page' }, CORS);
  }

  // QA-105 (0400), as the .archive route: a hard per-site daily cap, and the day's sample rate for the map to say.
  // The tag sends its rate; an older tag sends none, which is every visitor (1).
  const rate = typeof body.sample_rate === 'number' && body.sample_rate >= 0 && body.sample_rate <= 1 ? body.sample_rate : 1;
  let result;
  try {
    const { admit } = await admitHeatmapPoints(driver, workspace.id, points.length, rate);
    if (admit === 0) return json(res, 202, { ok: true, stored: 0, dropped: points.length, malformed, reason: 'daily cap' }, CORS);
    result = await insertHeatmapPoints(driver, workspace.id, points.slice(0, admit));
  } catch (cause) {
    // 42703 undefined_column — migration 0116 has not been applied to this
    // database yet, so the four CVL-317 columns are not there. Said as itself
    // rather than as a 500: the tracker is not wrong, the batch is not
    // malformed, and the operator needs to read the word `not_migrated` and
    // apply the migration. Nothing was written; the transaction rolled back.
    // B2 (SPEED-SCALE-BUILD): the pool gave up inside its 3 s acquire timeout — busy, not broken.
    if (isPoolBusy(cause)) {
      reportPoolBusy('heatmap');
      return json(res, 503, { error: 'busy, try again shortly' }, { ...CORS, 'retry-after': '2' });
    }
    if (cause?.code === '42703') {
      console.error('[cvl-heatmap-ingest] heatmap_points is missing the CVL-317 columns (0116)');
      return json(res, 503, { ok: false, error: 'not_migrated' }, CORS);
    }
    console.error('[cvl-heatmap-ingest] insert failed:', cause);
    return json(res, 500, { error: 'we could not store that batch' }, CORS);
  }

  // Refusals are REPORTED. A silently dropped batch reads to the sender as a
  // successful write, and the first anyone hears of it is a heatmap quietly
  // missing half a page.
  return json(res, 202, { ok: true, ...result, malformed }, CORS);
}
