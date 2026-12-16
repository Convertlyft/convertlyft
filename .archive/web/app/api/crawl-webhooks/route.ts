/**
 * GET /api/crawl-webhooks — the crawl API's webhook sweep (2026-10-06). Run by
 * Vercel's scheduler every few minutes with `Authorization: Bearer
 * $CRON_SECRET`; anything else is a 404. It refreshes running crawls that
 * carry a webhook and POSTs each finished one's webhook once (crawl-jobs.ts).
 */
import { timingSafeEqual } from 'node:crypto';
import { getDb } from '@convertlyft/db';
import { sweepCrawlWebhooks } from '../../../../../packages/db/src/crawl-jobs';
import { recordJobRun } from '../../../../../packages/db/src/job-runs';
import type { SpiderEnv } from '../../../../../packages/db/src/spider-crawl';

function authorised(req: Request): boolean {
  const secret = process.env.CRON_SECRET ?? '';
  const given = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!secret) return false;
  // BYTE lengths: timingSafeEqual throws on a byte-length mismatch, and a
  // multibyte header can match the secret's character count but not its bytes.
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function GET(req: Request): Promise<Response> {
  if (!authorised(req)) return Response.json({ error: 'not_found' }, { status: 404, headers: { 'cache-control': 'no-store' } });
  const db = (await getDb()).rawDriver();
  // A8: one job_runs marker per pass (the job registry, packages/db/src/job-registry.mjs).
  let result: Awaited<ReturnType<typeof sweepCrawlWebhooks>>;
  try {
    result = await sweepCrawlWebhooks(db, process.env as SpiderEnv);
  } catch (error) {
    await recordJobRun(db, { job: 'crawl-webhooks', outcome: 'failed', detail: String((error as Error)?.message ?? error).slice(0, 2000) }).catch(() => {});
    throw error;
  }
  await recordJobRun(db, { job: 'crawl-webhooks', outcome: 'ok', counts: { ...result } })
    .catch((error: unknown) => console.error('[crawl-webhooks] run marker not recorded:', String(error).slice(0, 200)));
  return Response.json(result, { headers: { 'cache-control': 'no-store' } });
}
