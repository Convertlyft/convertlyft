// CVL-482 1.11 (owner Q8, Q17, 2026-10-24): "Usually about N min" on a long action's waiting card, from THIS site's own
// past runs (never a figure we made up, never another site's). Nothing is said until the site has MIN_RUNS of them.
//   brief      seo_briefs started_at → ready_at (0468): queued, then its suggestions written (it reads Ready)
//   Check now  seo_rank_intents a person's press (notify_requested_by, noted by notify-requests.mjs) → its last reading
//              landed (observed_at): one run = one day's press in one market
// The middle run of the last LAST_RUNS within WINDOW_DAYS, rounded UP to whole minutes ("about 4 min", never "0 min").
export const MIN_RUNS = 3;
const LAST_RUNS = 20;
const WINDOW_DAYS = 90;

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);

/** Hot read: Rankings and a brief being made (polled) ask on every read; the answer moves a few times a day at most,
 * so it is kept per site for an hour in this process. */
export const USUAL_CACHE_MS = 60 * 60 * 1000;
const kept = new Map();
/** Forgets every kept answer (tests). */
export function forgetUsualTimes() { kept.clear(); }
async function keptFor(key, read) {
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < USUAL_CACHE_MS) return hit.value;
  const value = await read();
  kept.set(key, { at: Date.now(), value });
  return value;
}

/** Seconds of the middle run and how many runs were read → minutes, or null under MIN_RUNS. Pure. */
export function usualMinutes(row) {
  const n = Number(row?.n ?? 0);
  const secs = Number(row?.p50);
  if (n < MIN_RUNS || !Number.isFinite(secs) || secs <= 0) return null;
  return Math.max(1, Math.ceil(secs / 60));
}

// Deploy gate: seo_briefs.started_at / ready_at are migration 0468; it must be applied before this code is live.
const BRIEF_SQL = `
  select percentile_cont(0.5) within group (order by secs) as p50, count(*)::int as n from (
    select extract(epoch from (ready_at - started_at)) as secs from seo_briefs
     where workspace_id = $1 and started_at is not null and ready_at > started_at and ready_at > now() - interval '${WINDOW_DAYS} days'
     order by ready_at desc limit ${LAST_RUNS}) x`;

const CHECK_SQL = `
  select percentile_cont(0.5) within group (order by secs) as p50, count(*)::int as n from (
    select extract(epoch from (max(observed_at) - min(post_attempted_at))) as secs from seo_rank_intents
     where workspace_id = $1 and run_date >= current_date - ${WINDOW_DAYS + 1}
       and notify_requested_by is not null and post_attempted_at > now() - interval '${WINDOW_DAYS} days'
       and status in ('ranked', 'not_seen') and observed_at is not null
     group by run_date, location_code, language_code, device
     order by min(post_attempted_at) desc limit ${LAST_RUNS}) x`;

/** How long this site's briefs usually take, in minutes, or null (fewer than MIN_RUNS, or the columns not there yet). */
export async function usualBriefMinutes(db, ws) {
  return keptFor(`brief:${ws}`, async () => usualMinutes((await Promise.resolve(db.query(BRIEF_SQL, [ws])).then(rowsOf, () => []))[0]));
}

/** How long this site's Check now presses usually take until their last position lands, in minutes, or null. */
export async function usualCheckMinutes(db, ws) {
  return keptFor(`check:${ws}`, async () => usualMinutes((await Promise.resolve(db.query(CHECK_SQL, [ws])).then(rowsOf, () => []))[0]));
}
