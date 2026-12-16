import { timingSafeEqual } from 'node:crypto';
import { workspacePool } from './_lib/workspace-key.mjs';

/**
 * GET /api/health (CVL-372 S4) — what an outside monitor reads, as application/health+json.
 *
 *   GET /api/health                → {"status":"pass"}: the function answers. No database, nothing
 *                                    about the inside, so it is safe to leave public.
 *   GET /api/health?deep=1         → with `Authorization: Bearer $HEALTH_CHECK_TOKEN` only: the
 * [removed when published: a note that named a real site or a private business detail]
 *                                    the rollup's lag (packages/db/src/ops-health.ts deepHealth).
 *                                    Without the token, or with HEALTH_CHECK_TOKEN unset, it is a 404.
 *
 * pass and warn answer 200, fail answers 503, so a plain uptime monitor alerts on the status code.
 * The alerter runs on Vercel cron like this route; an OUTSIDE monitor is what notices both dying.
 */

let runtimeOverride = null;
/** Test seam: { heartbeats() → { dbOk, rows }, deepHealth } — null to restore. */
export function setHealthRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

function authorised(req) {
  const secret = process.env.HEALTH_CHECK_TOKEN ?? '';
  const given = String(req.headers?.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!secret || !given) return false;
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function answer(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/health+json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

async function liveRuntime() {
  const { deepHealth } = await import('../vendor/db/ops-health.mjs');
  return {
    deepHealth,
    async heartbeats() {
      const pool = workspacePool();
      if (!pool) return { dbOk: false, rows: [] };
      try {
        const { rows } = await pool.query(
          `select job,
                  max(ran_at) filter (where outcome = 'ok') as last_ok,
                  (array_agg(counts order by ran_at desc))[1] as last_counts
             from job_runs
            where job = any($1::text[]) and ran_at > now() - interval '1 day'
            group by job`,
          [['ops-alerter', 'ingest-canary', 'rollup']],
        );
        return {
          dbOk: true,
          rows: rows.map((r) => ({ job: r.job, lastOk: r.last_ok ? new Date(r.last_ok).toISOString() : null, lastCounts: r.last_counts ?? null })),
        };
      } catch (error) {
        console.error('[health] heartbeat read failed:', String(error?.message ?? error).slice(0, 200));
        return { dbOk: false, rows: [] };
      }
    },
  };
}

export default async function handler(req, res) {
  const method = (req.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') return answer(res, 405, { status: 'fail', output: 'GET only' });
  const deep = new URL(req.url ?? '/', 'http://health').searchParams.get('deep') === '1';
  if (!deep) return answer(res, 200, { status: 'pass' });
  if (!authorised(req)) return answer(res, 404, { error: 'not_found' });
  // CVL-645 (Ask S2): the deployed commit (health+json's releaseId), on the deep answer only, pass or fail. ask-worker
  // claims steps only while it runs the build the web serves. Never on the shallow, public answer.
  const releaseId = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || null;
  try {
    const runtime = runtimeOverride ?? (await liveRuntime());
    const { dbOk, rows } = await runtime.heartbeats();
    const body = runtime.deepHealth(dbOk, rows, new Date());
    return answer(res, body.status === 'fail' ? 503 : 200, { ...body, releaseId });
  } catch (error) {
    console.error('[health] deep check failed:', String(error?.message ?? error).slice(0, 200));
    return answer(res, 503, { status: 'fail', output: 'The health check itself failed.', releaseId });
  }
}
