/**
 * POST /api/seo-spider-finished — CVL-461 S15: the crawler says a run just ended, and this reads it now instead of at
 * the next 5-minute poll (apps/web/seo-finish-callback.mjs decides; the poll is the cron's own). Signed by the crawler
 * with SPIDER_FINISH_CALLBACK_SECRET; with none set here it is a 404, as before. Rotation: set the new secret here and
 * on every crawler service; while they differ the callbacks are refused and the cron finishes runs.
 */
import { makePool } from './_lib/db.mjs';
import { isFlagOn } from './_lib/flags.mjs';

let pool = null;

async function rawBody(req, max) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > max) return null;
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-type', 'application/json');
  const [{ handleFinish, MAX_BODY_BYTES }, { resolveEnv }, { flowPoll }, pgModule] = await Promise.all([
    import('../vendor/web/seo-finish-callback.mjs'),
    import('../vendor/web/seo-guards.mjs'),
    import('../vendor/web/seo-flow-cron.mjs'),
    import('pg'),
  ]);
  const env = resolveEnv();
  const secret = String(env.SPIDER_FINISH_CALLBACK_SECRET ?? '').trim();
  if (req.method !== 'POST' || !secret) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'not_found' }));
  }
  const body = await rawBody(req, MAX_BODY_BYTES);
  if (!pool) pool = makePool(pgModule.default, env.CONVERTLYFT_DB_PASSWORD);
  // The cron's own poll (seo-flow-cron.mjs flowPoll), for the one workspace the crawler named. CVL-482: with no
  // published-brief read-back budget — the crawler gives up on this request after 5 s, and the read-back can take 10;
  // the 5-minute sweep reads the crawl back (catchUpBriefTicks).
  const { pollAudit } = flowPoll({ pool, env, isFlagOn, briefTickUntil: Date.now() });
  const [status, out] = await handleFinish({ secret, header: req.headers['convertlyft-signature'], body, pool, pollAudit });
  res.statusCode = status;
  if (status === 204) return res.end();
  return res.end(JSON.stringify(out));
}
