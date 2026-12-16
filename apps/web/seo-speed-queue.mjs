// SEO WAVE 4, UNIT E — THE SPEED QUEUE'S ONE PASS (migration 0232).
//
// The `seo-speed` cron (scripts/seo-speed-cron.ts, every five minutes, Railway's
// floor) works the batches the owner queued with "Test the top N pages"
// (seo-speed.mjs). Nothing here runs on a page open or a request: the room's
// read only reads what a pass stored.
//
// ONE PASS, BOUNDED AND FAIR ACROSS WORKSPACES.
//   - At most PASS_WORKSPACES workspaces are served per pass, the one served
//     longest ago first (`last_served_at`, never-served first), so a big batch
//     cannot hold the queue: every open batch moves up one place a pass.
//   - Each gets at most PER_WORKSPACE_PER_PASS tests a pass, and never past
//     QUEUE_PER_HOUR in the hour. That count is R3's (seo-audit-lighthouse.mjs
//     `lighthouseCallsThisHour`): the owner's presses and this queue spend one
//     LIGHTHOUSE_PER_HOUR, and the queue leaves OWNER_RESERVE of it for presses.
//   - Tests run PASS_CONCURRENCY at a time; a pass is at most
//     PASS_WORKSPACES × PER_WORKSPACE_PER_PASS tests.
//
// RESUMABLE. An item is claimed by one UPDATE (pending → running, attempts+1);
// a pass that dies leaves it running, and after STALE_MINUTES the next pass
// takes it again, at most MAX_ATTEMPTS times. Google's weather puts an item
// back; a page Lighthouse could not measure, or a refused key, fails it with
// the reason, and the screen says which. Never a zero score for a test that did
// not happen.
//
// R3'S 15-MINUTE CACHE. A page and device whose lab test is younger than
// LIGHTHOUSE_CACHE_MS (a press in the drawer, or a pass a moment ago) is not
// sent to Google again; the item is done from what is stored.
//
// FIELD DATA BESIDE THE LAB. For each page tested, Chrome's real-visitor data
// (CrUX p75 for that page on that device: PHONE or DESKTOP) is read with the
// facts job's own call (seo-google-calls.mjs `cruxRecord`). Where Chrome has
// none, the reason is stored, and the screen says "no field data", never 0.
//
// This module reaches no SEO data provider (seo-money-boundary.test.ts): its
// outbound hosts are googleapis.com (PageSpeed, CrUX) and nothing else.

import { AUDIT_OPERATION, LIGHTHOUSE_CACHE_MS, LIGHTHOUSE_PER_HOUR, askLighthouse, lighthouseKey } from './seo-audit-lighthouse.mjs';
import { cruxRecord } from './seo-google-calls.mjs';

export const PASS_WORKSPACES = 12;
export const PER_WORKSPACE_PER_PASS = 2;
export const PASS_CONCURRENCY = 6;
/** Tests an hour the owner's own presses keep, out of R3's LIGHTHOUSE_PER_HOUR. */
export const OWNER_RESERVE = 6;
export const QUEUE_PER_HOUR = LIGHTHOUSE_PER_HOUR - OWNER_RESERVE;
export const STALE_MINUTES = 10;
export const MAX_ATTEMPTS = 3;
const FORM_FACTOR = { mobile: 'PHONE', desktop: 'DESKTOP' };

const OPEN = `(i.status = 'pending' or (i.status = 'running' and i.picked_at < now() - interval '${STALE_MINUTES} minutes'))`;

/**
 * Claim this pass's items. One statement: each open batch's room this hour,
 * the served-longest-ago batches with room first, their top open items, and
 * the claim itself — which re-checks the status, so a second pass cannot take
 * an item twice.
 */
const CLAIM_SQL = `
  with batches as (
    select b.id, b.workspace_id, b.last_served_at, b.requested_at,
           greatest(0, least(${PER_WORKSPACE_PER_PASS}, ${QUEUE_PER_HOUR}
             - (select count(*) from api_audit a where a.workspace_id = b.workspace_id
                  and a.operation = '${AUDIT_OPERATION}' and a.at > now() - interval '1 hour')
             - (select count(*) from seo_speed_items c where c.workspace_id = b.workspace_id
                  and c.called_at > now() - interval '1 hour')))::int as room
      from seo_speed_batches b
     where b.status = 'queued'
  ), served as (
    select * from batches where room > 0
     order by last_served_at nulls first, requested_at
     limit ${PASS_WORKSPACES}
  ), picked as (
    select p.id from served s
    cross join lateral (
      select i.id from seo_speed_items i
       where i.batch_id = s.id and ${OPEN} and i.attempts < ${MAX_ATTEMPTS}
       order by i.position, i.strategy desc
       limit s.room) p
  )
  update seo_speed_items i set status = 'running', picked_at = now(), attempts = i.attempts + 1
   where i.id in (select id from picked) and ${OPEN}
  returning i.id, i.batch_id, i.workspace_id, i.url, i.strategy, i.attempts`;

const UPSERT_SQL = `
  insert into seo_speed_results (workspace_id, url, strategy, measured_at, performance, accessibility, best_practices,
         seo, lcp_ms, cls, tbt_ms, ttfb_ms, fcp_ms, lighthouse_version, final_url,
         field_lcp_ms, field_inp_ms, field_cls, field_reason, field_read_at, updated_at)
  values ($1, $2, $3, coalesce($4::timestamptz, now()), $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
          $16, $17, $18, $19, now(), now())
  on conflict (workspace_id, url, strategy) do update set
    measured_at = excluded.measured_at, performance = excluded.performance, accessibility = excluded.accessibility,
    best_practices = excluded.best_practices, seo = excluded.seo, lcp_ms = excluded.lcp_ms, cls = excluded.cls,
    tbt_ms = excluded.tbt_ms, ttfb_ms = excluded.ttfb_ms, fcp_ms = excluded.fcp_ms,
    lighthouse_version = excluded.lighthouse_version, final_url = excluded.final_url,
    field_lcp_ms = excluded.field_lcp_ms, field_inp_ms = excluded.field_inp_ms, field_cls = excluded.field_cls,
    field_reason = excluded.field_reason, field_read_at = excluded.field_read_at, updated_at = now()`;

const FIELD_SQL = `
  update seo_speed_results set field_lcp_ms = $4, field_inp_ms = $5, field_cls = $6, field_reason = $7,
         field_read_at = now(), updated_at = now()
   where workspace_id = $1 and url = $2 and strategy = $3`;

/** Run `fn` over `items`, `limit` at a time. */
async function inTurn(items, limit, fn) {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.all(lanes);
}

/**
 * ONE PASS.
 *
 * deps: { pool ({ query } -> { rows }), env, fetchFn, sleep, timeoutMs }
 * -> { claimed, measured, cached, failed, refused, retried, batchesClosed, stale }
 *    `refused` counts Google refusing this deployment's key: the cron marks that pass failed.
 */
export async function runSpeedPass({ pool, env, fetchFn = globalThis.fetch, sleep, timeoutMs }) {
  const key = lighthouseKey(env);
  const cruxKey = String(env?.GOOGLE_CRUX_API_KEY ?? env?.GOOGLE_PSI_API_KEY ?? '').trim();
  const out = { claimed: 0, measured: 0, cached: 0, failed: 0, refused: 0, retried: 0, batchesClosed: 0, stale: 0 };

  // A pass that died three times on the same item: closed with the reason.
  const { rows: stale } = await pool.query(
    `update seo_speed_items i set status = 'failed', reason = 'stopped', finished_at = now()
      where ${OPEN} and i.attempts >= ${MAX_ATTEMPTS} returning i.id`);
  out.stale = stale.length;

  const { rows: items } = await pool.query(CLAIM_SQL);
  out.claimed = items.length;
  const batchIds = [...new Set(items.map((i) => i.batch_id))];
  if (batchIds.length) {
    await pool.query(`update seo_speed_batches set last_served_at = now() where id = any($1::uuid[])`, [batchIds]);
  }

  const finish = (id, status, reason = null) => pool.query(
    `update seo_speed_items set status = $2, reason = $3, finished_at = case when $2 = 'pending' then null else now() end
      where id = $1`, [id, status, reason]);

  async function field(item) {
    if (!cruxKey) return { lcpP75Ms: null, inpP75Ms: null, clsP75: null, reason: 'crux-key-not-configured' };
    const target = { url: item.url, formFactor: FORM_FACTOR[item.strategy] };
    return (await cruxRecord(fetchFn, cruxKey, target, { sleep })).value;
  }

  await inTurn(items, PASS_CONCURRENCY, async (item) => {
    const { rows: [fresh] } = await pool.query(
      `select 1 from seo_speed_results where workspace_id = $1 and url = $2 and strategy = $3
          and performance is not null and measured_at > now() - ($4::int * interval '1 millisecond')`,
      [item.workspace_id, item.url, item.strategy, LIGHTHOUSE_CACHE_MS]);
    if (fresh) {
      const f = await field(item);
      await pool.query(FIELD_SQL, [item.workspace_id, item.url, item.strategy, f.lcpP75Ms, f.inpP75Ms, f.clsP75, f.reason]);
      await finish(item.id, 'done', 'cached');
      out.cached++;
      return;
    }
    await pool.query(`update seo_speed_items set called_at = now() where id = $1`, [item.id]);
    const google = await askLighthouse({ fetchFn, key, url: item.url, strategy: item.strategy, sleep, ...(timeoutMs ? { timeoutMs } : {}) });
    if (google.outcome === 'google_unavailable' && item.attempts < MAX_ATTEMPTS) {
      await finish(item.id, 'pending', google.outcome);
      out.retried++;
      return;
    }
    if (google.outcome !== 'ok') {
      await finish(item.id, 'failed', google.outcome);
      out.failed++;
      if (google.outcome === 'not_configured') out.refused++;
      return;
    }
    const a = google.answer;
    const f = await field(item);
    await pool.query(UPSERT_SQL, [item.workspace_id, a.url, a.strategy, a.fetchedAt, a.scores.performance,
      a.scores.accessibility, a.scores.bestPractices, a.scores.seo, a.lab.lcpMs, a.lab.cls, a.lab.tbtMs, a.lab.ttfbMs,
      a.lab.fcpMs, a.lighthouseVersion, a.finalUrl, f.lcpP75Ms, f.inpP75Ms, f.clsP75, f.reason]);
    await finish(item.id, 'done');
    out.measured++;
  });

  // A batch with nothing left open is done; the stale sweep above may close one too.
  const { rows: closed } = await pool.query(
    `update seo_speed_batches b set status = 'done', finished_at = now()
      where b.status = 'queued'
        and not exists (select 1 from seo_speed_items i where i.batch_id = b.id and i.status in ('pending', 'running'))
      returning b.id`);
  out.batchesClosed = closed.length;
  return out;
}
