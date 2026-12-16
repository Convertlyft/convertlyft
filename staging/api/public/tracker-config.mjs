import { clientIp, rateLimit } from '../_lib/rate-limit.mjs';
import { json } from '../_lib/respond.mjs';
import { findWorkspaceByPublicKey, isPublicKeyShape, workspacePool } from '../_lib/workspace-key.mjs';

/**
 * GET /api/public/tracker-config?k=<publicKey> — CVL-317.
 *
 * THE MISSING HALF. `workspaces.replay_visual_enabled` decided what the ingest
 * would ACCEPT and what the dashboard would DISPLAY, and nothing at all about
 * what the browser RECORDED — that came from `data-cvl-replay-visual` in the
 * customer's own markup. So flipping the switch inside Convertlyft changed
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * zero carried a stylesheet. This route is where the switch finally reaches a
 * page. The client half already exists and needs no further change
 * (packages/tracker/src/site-config.ts, cached per visitor, time-boxed).
 *
 * WHY IT LIVES HERE. The live tracker asks its own script origin, and that
 * origin is served by a deployment of this directory. It cannot live in
 * `apps/web/server.mjs` (read-only by construction, no auth, loopback) and it
 * cannot live in `.archive/web` (read-only repo law, not a deploy target). The
 * precedent is `staging/api/digest/unsubscribe.mjs`: a route file under
 * `staging/api/`, picked up by Vercel file-system routing, with
 * `staging/vercel.json` unchanged.
 *
 * THE ANSWER SHAPE IS A CONTRACT, not a convenience. `site-config.ts` reads
 * `body.replay.visual === true` strictly — not `"true"`, not `1`. Anything
 * else parses as OFF. A route that answered `{visual: true}` would be a 200
 * that keeps the feature dead forever, which is the failure this whole lane
 * exists to end, so `staging/tests/tracker-config.test.mjs` asserts the
 * round-trip through the real `parseConfig` rather than asserting the shape
 * twice.
 *
 * FAIL-SAFE, IN ONE DIRECTION ONLY. Every path that cannot answer honestly
 * returns a NON-2xx with `cache-control: no-store`. `resolveSiteConfig` turns
 * any non-ok response into null, and null means "keep doing what the markup
 * said" — never "yes". The tag therefore degrades to non-visual capture, which
 * is exactly what every site does today. Nothing here can turn capture on by
 * accident, and nothing here caches a failure: a route that does not exist yet
 * on a deployment answers 404, and caching that would make the switch dead for
 * a day after it starts working.
 *
 * NO CREDENTIALS, BY CONSTRUCTION. The tag sends `credentials: 'omit'` and the
 * only input is the public key already printed in the snippet on every page of
 * the site making the request. So this tells the server nothing it could not
 * read from the page, and tells the page nothing it could not read from its own
 * markup plus one boolean the owner set.
 */

/** How long a shared cache may hold an answer. The dominant term is the
 *  visitor-side cache in `site-config.ts` (24h), so this is only about how many
 *  cold visitors reach the database on a busy morning, not about how fast a
 *  flipped switch propagates. */
export const CONFIG_MAX_AGE_S = 300;


/** How long ONE serverless instance may reuse an answer it already fetched.
 *  Same reasoning, one layer lower: a warm instance serving a busy site would
 *  otherwise ask Postgres for the same boolean once per cold visitor. */
export const CONFIG_CACHE_TTL_MS = 60_000;

/** Bounded so a flood of invented keys cannot grow it; entries are one boolean
 *  each and a full sweep at this size costs nothing measurable. */
const CACHE_MAX_ENTRIES = 500;

const CACHE_KEY = '__cvlTrackerConfigCache__';
const g = globalThis;

function cache() {
  if (!g[CACHE_KEY]) g[CACHE_KEY] = new Map();
  return g[CACHE_KEY];
}

export function resetTrackerConfigCacheForTesting() {
  cache().clear();
  delete globalThis[CONFIG_RATE_STORE];
}

/** Read a still-fresh answer, or undefined. Never returns a cached FAILURE —
 *  failures are not put here in the first place. */
function cached(key, now) {
  const hit = cache().get(key);
  if (!hit || now - hit.at >= CONFIG_CACHE_TTL_MS) return undefined;
  return hit.replay;
}

function remember(key, replay, now) {
  const m = cache();
  if (m.size >= CACHE_MAX_ENTRIES) {
    for (const [k, v] of m) if (now - v.at >= CONFIG_CACHE_TTL_MS) m.delete(k);
    if (m.size >= CACHE_MAX_ENTRIES) m.clear();
  }
  m.set(key, { at: now, replay });
}

/** The tag runs on the customer's domain, so every answer is cross-origin.
 *  `*` and never credentialed — see the header. */
const CORS = { 'access-control-allow-origin': '*' };

const NO_STORE = { ...CORS, 'cache-control': 'no-store' };

export const CONFIG_LOOKUPS_PER_IP_PER_MIN = 600;
const CONFIG_RATE_STORE = '__cvlStagingTrackerConfigRate__';

export default async function handler(req, res) {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET') {
    return json(res, 405, { error: 'this endpoint answers GET' }, { ...NO_STORE, allow: 'GET' });
  }

  const url = new URL(req.url ?? '/', 'http://localhost');
  const key = url.searchParams.get('k');
  // Shape first, so junk and secret-shaped keys never reach the database.
  if (!isPublicKeyShape(key)) {
    return json(res, 400, { error: 'k must be a workspace public key' }, NO_STORE);
  }

  const now = Date.now();
  const hit = cached(key, now);
  if (hit !== undefined) return answer(res, hit);

  // CVL-462 row 23 (NV-18): an unknown key is never remembered, so random keys made every request a database lookup.
  // Each address gets this many lookups a minute; a real visitor's tag needs one per page view at most, and the CDN
  // and the memo above answer most of those.
  // On its own map (review of #1605): a rotating-address flood here must not evict the sign-in doors' counters.
  const rl = rateLimit(`tracker-config-ip|${clientIp(req)}`, CONFIG_LOOKUPS_PER_IP_PER_MIN, Date.now(), CONFIG_RATE_STORE);
  if (!rl.ok) return json(res, 429, { error: 'rate limited' }, { ...NO_STORE, 'retry-after': String(rl.retryAfter) });

  let workspace;
  try {
    workspace = await findWorkspaceByPublicKey(key);
  } catch (cause) {
    // Ours, not theirs, and never cached. The tag reads any non-ok as "we do
    // not know" and records exactly as it did before this route existed.
    console.error('[cvl-tracker-config] workspace lookup failed:', cause);
    return json(res, 503, { error: 'we could not read that configuration' }, NO_STORE);
  }

  // Unknown and revoked answer identically. A revoked key is not a workspace
  // any more, and saying which of the two it is would make this a place to
  // check whether a key is live.
  if (!workspace || workspace.public_key_revoked_at) {
    return json(res, 404, { error: 'unknown workspace key' }, NO_STORE);
  }

  const visual = workspace.replay_visual_enabled === true;
  // E2 (SPEED-SCALE-BUILD): the recording switch itself, so a site records with
  // the snippet it already has. Off while the workspace's ingest is paused.
  const on = workspace.replay_enabled === true && !workspace.ingest_disabled_at;
  // E4/E6: every site runs the new recorder (owner, 2026-10-13), proved first on convertlyft.example.
  // A site's old recordings keep playing in the old player until they age out (E11).
  const recorder = 'rec';
  // 0267: whether this site's visitors are recorded right now, and at what
  // share — Free's monthly spread, or a pause past the plan's limits — read
  // off the account's month. The replay door enforces the pause; this is what
  // lets the tag record the right share instead of uploading recordings the
  // door would refuse.
  const admission = await admissionFor(workspace.id);
  // Owner 2026-10-20 "Record every visit": on by default; 'problems_only' when the site turned it down (capture-store.ts).
  const capture = workspace.capture === 'problems' ? 'problems_only' : 'every_visit';
  const replay = { on, recorder, visual, state: admission.state, rate: admission.rate, capture };
  // Owner bug 10-19 (QA-105): the heatmap switch in Settings (workspaces.heatmap_enabled) reaches the tag, as the
  // replay switch does, so a site captures click positions with the snippet it already has.
  // OWNER DECISION 10-20 ("we track everything"): every visit's click positions, on every plan, at any volume; going
  // over the plan drives the scale-up prompt, never a cut in capture. The ingest's per-site daily cap
  // (HEATMAP_SITE_DAY_CAP) is only an abuse safety net.
  // KILL SWITCH (Orchestrator): CVL_HEATMAP_SERVER_ON=0 answers off for every site, so a bad night is stopped with an
  // env change and a redeploy of the current build, no code. A snippet's own data-cvl-heatmap="true" still records.
  const heatmapOn = process.env.CVL_HEATMAP_SERVER_ON !== '0' && workspace.heatmap_enabled === true && !workspace.ingest_disabled_at;
  const heatmap = { on: heatmapOn, rate: heatmapOn ? 1 : 0 };
  remember(key, { replay, heatmap }, now);
  return answer(res, { replay, heatmap });
}

/**
 * The admission read, through the same packages/db logic the replay door uses
 * (vendored at build time). FAIL-SAFE TOWARD RECORDING: a read that fails
 * answers 'on' at 1, which is exactly what the tag did before 0267 — the door
 * still enforces the pause server-side, so nothing is recorded that would be
 * refused; at worst a sampled site records more than its spread for a day.
 */
let admissionImpl = null;
export function setReplayAdmissionForTesting(fn) {
  admissionImpl = fn;
}
async function admissionFor(workspaceId) {
  try {
    if (admissionImpl) return await admissionImpl(workspaceId);
    const [{ replayAdmission }, { PAID_PLANS_OPEN }] = await Promise.all([
      import('../../vendor/db/usage-counters.mjs'),
      import('../../vendor/db/paid-plans.mjs'),
    ]);
    const pool = workspacePool();
    const driver = { query: async (sql, params = []) => (await pool.query(sql, params)).rows };
    return await replayAdmission(driver, workspaceId, { enforce: PAID_PLANS_OPEN });
  } catch (cause) {
    console.error('[cvl-tracker-config] replay admission read failed; answering on:', cause?.message ?? cause);
    return { state: 'on', rate: 1 };
  }
}

function answer(res, { replay, heatmap }) {
  return json(
    res,
    200,
    {
      replay: { on: replay.on, recorder: replay.recorder, visual: replay.visual, state: replay.state, rate: replay.rate, capture: replay.capture ?? 'every_visit' },
      heatmap: { on: heatmap.on, rate: heatmap.rate },
    },
    { ...CORS, 'cache-control': `public, max-age=${CONFIG_MAX_AGE_S}, s-maxage=${CONFIG_MAX_AGE_S}` },
  );
}
