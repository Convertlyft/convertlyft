/**
 * GET /api/seo-flow — the SEO room's automatic chain sweep (SEO room rebuild,
 * 2026-10-07). Run by Vercel's scheduler every 5 minutes with
 * `Authorization: Bearer $CRON_SECRET`; anything else is a 404, like
 * /api/crawl-webhooks. The work itself is apps/web/seo-flow-cron.mjs.
 */
import { timingSafeEqual } from 'node:crypto';
import { makePool } from './_lib/db.mjs';
import { isFlagOn } from './_lib/flags.mjs';

function authorised(req) {
  const secret = process.env.CRON_SECRET ?? '';
  const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!secret) return false;
  // BYTE lengths: timingSafeEqual throws on a byte-length mismatch, and a
  // multibyte header can match the secret's character count but not its bytes.
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

let pool = null;

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-type', 'application/json');
  if (!authorised(req)) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'not_found' }));
  }
  const [{ runFlowCron }, { resolveEnv }, pgModule] = await Promise.all([
    import('../vendor/web/seo-flow-cron.mjs'),
    import('../vendor/web/seo-guards.mjs'),
    import('pg'),
  ]);
  const env = resolveEnv();
  if (!pool) pool = makePool(pgModule.default, env.CONVERTLYFT_DB_PASSWORD);
  let out;
  try {
    out = await runFlowCron({ pool, env, isFlagOn }); // CVL-444 S2: seo_due_full_only
  } catch (error) {
    await recordFlowRun(pool, 'failed', {}, String(error?.message ?? error)).catch(() => {});
    throw error;
  }
  await recordFlowRun(pool, 'ok', { polled: out.polled, started: out.started, advanced: out.advanced?.length ?? 0 })
    .catch((error) => console.error('[seo-flow] run marker not recorded:', String(error).slice(0, 200)));
  res.statusCode = 200;
  return res.end(JSON.stringify(out));
}

/**
 * A8: one job_runs marker per pass under 'seo-flow' (the job registry,
 * packages/db/src/job-registry.mjs) — the same row recordJobRun writes, with
 * the commit Vercel deployed as its sha.
 */
export async function recordFlowRun(db, outcome, counts, detail = null) {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || 'unknown';
  await db.query(
    `insert into job_runs (job, outcome, counts, detail) values ($1, $2, $3::jsonb, $4)`,
    ['seo-flow', outcome, JSON.stringify({ ...counts, deployed_sha: sha }), detail ? String(detail).slice(0, 2000) : null],
  );
}
