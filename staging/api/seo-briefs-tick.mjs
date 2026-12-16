/**
 * GET /api/seo-briefs-tick — CVL-388 draft path B3: the brief sweep for briefs somebody pressed, every
 * minute, so a pressed brief moves about a minute after its crawl ends instead of at the 5-minute
 * /api/seo-flow tick. Behind `Authorization: Bearer $CRON_SECRET`; anything else is a 404, like
 * /api/seo-flow. Most minutes nobody is waiting: one SELECT on seo_briefs_unsettled_idx, under a 2 s
 * statement_timeout (SET LOCAL in its own transaction: Supavisor ignores it as a startup parameter,
 * see _lib/db.mjs), then the job_runs marker, and nothing else. The work is apps/web/seo-flow-cron.mjs
 * runBriefsTick; the brief maker's lease keeps it and /api/seo-flow from moving one brief twice.
 */
import { timingSafeEqual } from 'node:crypto';
import { makePool } from './_lib/db.mjs';
import { isFlagOn } from './_lib/flags.mjs';

function authorised(req) {
  const secret = process.env.CRON_SECRET ?? '';
  const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!secret) return false;
  // BYTE lengths: timingSafeEqual throws on a byte-length mismatch.
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The cheap check: is any pressed brief still moving? One SELECT, 2 s at most. */
export async function anyoneWaiting(pool, pressedBriefWaiting) {
  const client = await pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local statement_timeout = '2s'`);
    const waiting = await pressedBriefWaiting((sql) => client.query(sql));
    await client.query('commit');
    return waiting;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

let pool = null;

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-type', 'application/json');
  if (!authorised(req)) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'not_found' }));
  }
  const [{ pressedBriefWaiting, runBriefsTick }, { resolveEnv }, pgModule] = await Promise.all([
    import('../vendor/web/seo-flow-cron.mjs'),
    import('../vendor/web/seo-guards.mjs'),
    import('pg'),
  ]);
  const env = resolveEnv();
  if (!pool) pool = makePool(pgModule.default, env.CONVERTLYFT_DB_PASSWORD);
  let out = null;
  try {
    if (await anyoneWaiting(pool, pressedBriefWaiting)) out = await runBriefsTick({ pool, env, isFlagOn }); // CVL-461 S16/S8: seo_queue_lanes, seo_read_crawls
  } catch (error) {
    await recordTick(pool, 'failed', {}, String(error?.message ?? error)).catch(() => {});
    throw error;
  }
  await recordTick(pool, 'ok', out ?? { idle: true })
    .catch((error) => console.error('[seo-briefs-tick] run marker not recorded:', String(error).slice(0, 200)));
  res.statusCode = 200;
  return res.end(JSON.stringify(out ?? { idle: true }));
}

/** A8: one job_runs marker per pass under 'seo-briefs-tick' (packages/db/src/job-registry.mjs). */
export async function recordTick(db, outcome, counts, detail = null) {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || 'unknown';
  await db.query(
    `insert into job_runs (job, outcome, counts, detail) values ($1, $2, $3::jsonb, $4)`,
    ['seo-briefs-tick', outcome, JSON.stringify({ ...counts, deployed_sha: sha }), detail ? String(detail).slice(0, 2000) : null],
  );
}
