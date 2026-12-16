// #7 (app touch-ups 2026-10-11, READ FIRST #4) — STUCK BRIEFS, advanced by the 5-minute /api/seo-flow
// job (seo-flow-cron.mjs) with the chain's own brief maker. Until 2026-10-15 the Railway watch sweep
// ran this, without the model key, so every brief it moved ended with its suggestions 'failed'.
//
// Before this only the chain's own step advanced a brief, and only for the top 5 opportunities per
// market (seo-flow-chain.mjs AUTO_BRIEFS); a brief pressed for anything else sat at "Crawling…" until
// somebody pressed again seven days later (9 such briefs in production, 50 min – 3 d 8 h old).
//
//   - every queued or crawling brief touched in the last 24 hours is advanced one stage, through the
//     same brief maker and so the same spend block and per-site ceiling the chain uses;
//   - at most BRIEF_SWEEP_CAP a sweep, oldest first, so a backlog spends over several sweeps;
//   - a spend block (`error.cap`) is waiting, never a failure: the next sweep tries again;
//   - after the crawl wait (CRAWL_WAIT_MS) a brief that still cannot move becomes "didn't finish"
//     (status 'failed') with a plain reason, and one untouched for a day says so — the person who
//     pressed is then told, by the bell (notify-jobs.ts), instead of being left waiting.
//   - no crawler configured where the sweep runs (fix round 1): nothing is advanced — a brief whose
//     pages we cannot read would otherwise be saved as "not enough evidence (0 crawled)", blaming
//     the competitors' pages for our own setup and overwriting what it had; it waits, and the 24 h
//     expiry says it did not finish;
//   - one caller at a time: the brief maker's own lease (advance_claimed_at) refuses a second
//     caller, so overlapping sweeps, a press and the chain never pay twice;
//   - a deadline (BRIEF_SWEEP_DEADLINE_MS) stops advancing part-way through a slow sweep; the rest
//     wait for the next one;
//   - CVL-388 draft path B1: a brief somebody pressed (asked to be told, notify_requested_by) goes first, and
//     up to BRIEF_SWEEP_POOL sites' briefs advance at once — one finish takes 25–50 s, so one at a time inside the
//     30 s deadline left every second brief for the next tick (p90 18 min). The deadline gates starting one.
//   - CVL-388 draft path B3: /api/seo-briefs-tick runs this every minute with `pressedOnly`, for briefs somebody
//     pressed in the last PRESSED_WINDOW_MINUTES, so a press waits about a minute after its crawl, not for the
//     5-minute tick. Most minutes it finds none (PRESSED_WAITING_SQL, one SELECT on seo_briefs_unsettled_idx)
//     and does nothing else. Expiry and suggestion retries stay with the 5-minute sweep.
//   - CVL-626 (review #1805): a brief the free rebuild is making (free_build) is the rebuild's to move, never the
//     sweep's (its spend would bill the customer); only the day's expiry still applies to it. Every failure the sweep
//     writes is kept as a version, like any build that ends (0516).
// The reason is ours to say in plain words; the error itself (hosts, addresses) only reaches the log.
import { keepVersion } from './seo-brief-versions.mjs';
import { BRIEF_LEASE_MINUTES, CRAWL_WAIT_MS } from './seo-flow-briefs.mjs';
import { hasSpiderCredentials } from './seo-spider-client.mjs';
import { SUGGESTION_RETRIES } from './seo-brief-failure.mjs';

export const BRIEF_SWEEP_CAP = 10;
export const BRIEF_MAX_AGE_HOURS = 24;
export const BRIEF_SWEEP_DEADLINE_MS = 3 * 60_000;
/** Briefs advanced at once (each is its own lease, so they never pay twice). */
export const BRIEF_SWEEP_POOL = 3;
// Owner 2026-10-19: a failed suggestions pass is retried by the sweep SUGGESTION_RETRIES times, then waits for a press.
// CVL-790: defined beside the stored failure (seo-brief-failure.mjs), which says how many are left.
export { SUGGESTION_RETRIES };
/** B3: how long after its last change a pressed brief is moved by the 1-minute tick; older ones wait for the 5-minute one. */
export const PRESSED_WINDOW_MINUTES = 60;
// B3: somebody pressed it and has not been told. Implies seo_briefs_unsettled_idx's predicate, so the index serves it.
const PRESSED = `cardinality(notify_requested_by) > 0 and notified_at is null and updated_at > now() - interval '${PRESSED_WINDOW_MINUTES} minutes'`;
const MOVABLE = `(status in ('queued', 'crawling') or (status in ('ready', 'not-enough-evidence') and suggestions_status = 'pending'))`;
/** B3: the 1-minute tick's whole cost when nobody is waiting: is any pressed brief still moving? */
export const PRESSED_WAITING_SQL = `select 1 from seo_briefs where ${PRESSED} and ${MOVABLE} limit 1`;

/** Whether the sweep can read pages at all: without the crawler a brief can only wait. */
export function sweepCanAdvance(env) {
  return hasSpiderCredentials(env);
}

export const DIDNT_FINISH = {
  start: 'We could not start reading the top pages for this search.',
  finish: 'We could not finish reading the top pages for this search.',
  age: 'It waited more than a day without finishing.',
};

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);

/**
 * @param {{ pool: { query(sql: string, params?: unknown[]): Promise<unknown> },
 *           maker: { advance(ws: string, loc: number, keyword: string): Promise<string> },
 *           cap?: number, spiderReady?: boolean, deadlineMs?: number }} deps
 * @returns {Promise<{ advanced: number, waiting: number, busy: number, failed: number, expired: number }>}
 */
export async function sweepStuckBriefs({ pool, maker, cap = BRIEF_SWEEP_CAP, spiderReady = true, deadlineMs = BRIEF_SWEEP_DEADLINE_MS, pressedOnly = false }) {
  const q = async (sql, params) => rowsOf(await pool.query(sql, params));
  const out = { advanced: 0, waiting: 0, busy: 0, failed: 0, expired: 0, retried: 0, refunded: 0 };
  const began = Date.now();

  // A day without moving: no retry will make it a brief the person is still waiting for.
  const expired = pressedOnly ? [] : await q(
    `update seo_briefs set status = 'failed', reason = $1, updated_at = now()
      where status in ('queued', 'crawling') and updated_at <= now() - interval '${BRIEF_MAX_AGE_HOURS} hours'
      returning workspace_id, location_code, keyword, free_build`,
    [DIDNT_FINISH.age]);
  out.expired = expired.length;
  const kept = (b) => keepVersion(q, b.workspace_id, Number(b.location_code), b.keyword, b.free_build ? 'rebuild' : 'build');
  for (const b of expired) await kept(b);
  // CVL-506: a failed plan whose refund did not land (0485) is refunded here, BEFORE the retry below puts it back to
  // pending; a retry that then succeeds would otherwise leave the failed call charged.
  if (!pressedOnly) {
    try {
      out.refunded = Number((await q('select public.cvl_refund_failed_plans($1)::text as n', [cap]))[0]?.n ?? 0);
    } catch (error) {
      console.error('brief sweep: plan refunds could not run:', String(error?.message ?? error).slice(0, 200));
    }
  }

  const stuck = await q(
    `select workspace_id, location_code, keyword, status, updated_at from seo_briefs
      where (status in ('queued', 'crawling')
             -- Live baseline 2026-10-20: a brief that ended 'not-enough-evidence' (no pages / none read) or whose
             -- inline suggestions write was cut off sat at suggestions 'pending' with nobody to write them (18 on
             -- prod). The brief maker's lease accepts exactly this row; an unexpired lease means a write is running.
             or (status in ('ready', 'not-enough-evidence') and suggestions_status = 'pending'
                 and (advance_claimed_at is null or advance_claimed_at < now() - interval '${BRIEF_LEASE_MINUTES} minutes')))
        and not free_build and updated_at > now() - interval '${BRIEF_MAX_AGE_HOURS} hours'${pressedOnly ? ` and ${PRESSED}` : ''}
      order by cardinality(notify_requested_by) > 0 desc, updated_at, workspace_id, keyword
      limit $1`,
    [cap]);
  // Owner 2026-10-19: a brief whose suggestions failed (24 since 10-14/15, before the model write moved here) is
  // retried, at most SUGGESTION_RETRIES times, by putting its suggestions back to pending under the usual lease
  // (the advance below pays once). A brief judged off target never gets suggestions, so it is never retried.
  if (!pressedOnly && spiderReady && Date.now() - began <= deadlineMs) {
    const again = await q(
      `update seo_briefs b set suggestions_status = 'pending',
              suggestions = jsonb_set(coalesce(b.suggestions, '{}'::jsonb), '{retries}', to_jsonb(coalesce((b.suggestions->>'retries')::int, 0) + 1)),
              updated_at = now()
        where (b.workspace_id, b.location_code, b.keyword) in (
          select workspace_id, location_code, keyword from seo_briefs
           where status in ('ready', 'not-enough-evidence') and suggestions_status = 'failed' and not free_build
             and coalesce((suggestions->>'retries')::int, 0) < $1 and coalesce(relevance->>'offTarget', 'false') <> 'true'
           order by updated_at limit $2)
      returning b.workspace_id, b.location_code, b.keyword, b.status, b.updated_at`,
      [SUGGESTION_RETRIES, cap]);
    stuck.push(...again);
    out.retried = again.length;
  }
  const advanceOne = async (b) => {
    // No crawler here, or out of time this sweep: it waits (the expiry above speaks for it after a day).
    if (!spiderReady || Date.now() - began > deadlineMs) { out.waiting += 1; return; }
    try {
      let busy = false;
      await maker.advance(b.workspace_id, Number(b.location_code), b.keyword, { onBusy: () => { busy = true; } });
      // Another caller held the brief's lease: nothing moved here, so it is not counted as moved.
      if (busy) out.busy += 1;
      else out.advanced += 1;
    } catch (error) {
      if (error?.cap) { out.waiting += 1; return; }
      console.error(`brief sweep: ${b.workspace_id} "${b.keyword}" could not move:`, String(error?.message ?? error).slice(0, 200));
      // Inside the crawl wait the next sweep tries again; past it, the brief says it did not finish.
      if (Date.now() - new Date(b.updated_at).getTime() < CRAWL_WAIT_MS) return;
      const gave = await q(
        `update seo_briefs set status = 'failed', reason = $4, updated_at = now()
          where workspace_id = $1 and location_code = $2 and keyword = $3 and status in ('queued', 'crawling')
          returning workspace_id, location_code, keyword, free_build`,
        [b.workspace_id, b.location_code, b.keyword, b.status === 'queued' ? DIDNT_FINISH.start : DIDNT_FINISH.finish]);
      for (const g of gave) await kept(g);
      out.failed += 1;
    }
  };
  // A pool over SITES: one site's briefs go one after another, so two of its briefs never race its spend
  // ceiling; up to BRIEF_SWEEP_POOL sites move at once, in the order their first brief came (pressed first).
  const bySite = new Map();
  for (const b of stuck) bySite.set(b.workspace_id, [...(bySite.get(b.workspace_id) ?? []), b]);
  const sites = [...bySite.values()];
  let next = 0;
  const worker = async () => { while (next < sites.length) for (const b of sites[next++]) await advanceOne(b); };
  await Promise.all(Array.from({ length: Math.min(BRIEF_SWEEP_POOL, sites.length) }, worker));
  return out;
}
