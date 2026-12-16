// CVL-537: one brief's place in the queue, shared by make-brief (in its allowance transaction) and advance().
import { allowanceRefusal, inTransaction, lockAllowance } from './seo-allowances.mjs';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs';
import { COMPLETE_REFRESH_DAYS } from './seo-flow-briefs-limits.mjs';

/**
 * A brief saved 'queued' for (site, market, keyword): new, or started over. From then on the allowance gate counts it as
 * being made, unless `free` (CVL-626: the owner-paid rebuild, free_build, which no allowance counts; a customer's press
 * passes false and so takes a free build over as its own paid one). `q` is any query function: make-brief runs it in its
 * allowance transaction (CVL-537), advance() on its own. False when the brief is locked to another page and nothing was
 * written (CVL-482 1.1).
 */
export async function startBriefRow(q, ws, loc, keyword, page = null, free = false) {
  const [opp] = await q(`select page_url from seo_opportunities where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
  const [map] = await q(`select coalesce(page_override, page_url) as page_url from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
  const up = await q(
    // CVL-482 1.11: started_at (0468) stamps each build, so the room can say how long this site's briefs usually take.
    // Deploy gate: locked_page (0467) and started_at / ready_at (0468) must be applied before this code is live.
    `insert into seo_briefs (workspace_id, location_code, keyword, page_url, status, build_id, locked_page, started_at, free_build) values ($1, $2, $3, $4, 'queued', gen_random_uuid(), $5, now(), $6)
     on conflict (workspace_id, location_code, keyword) do update set status = 'queued', crawl_job_id = null, updated_at = now(), started_at = now(), ready_at = null, free_build = excluded.free_build, -- CVL-626: the owner-paid rebuild counts toward no allowance; a normal build clears it
       page_url = case when excluded.locked_page or not seo_briefs.locked_page then excluded.page_url else seo_briefs.page_url end,
       locked_page = seo_briefs.locked_page or excluded.locked_page,
       build_id = gen_random_uuid(),
       notify_requested_by = case when seo_briefs.notified_at is null then seo_briefs.notify_requested_by else '{}' end, notified_at = null
     where not (seo_briefs.locked_page and excluded.locked_page and seo_briefs.page_url is distinct from excluded.page_url)
     returning id`,
    [ws, loc, keyword, page ?? opp?.page_url ?? map?.page_url ?? null, page != null, free]);
  return up.length > 0;
}

/**
 * Whether a press starts the brief over (advance()'s rule, CVL-537: make-brief's claim reads the same one): it is
 * missing, forced, named for another page, failed, or stale and not being read now. S1a: a list crawl is never "the
 * latest crawl", and a complete brief is not rebuilt by every new crawl (a rebuild can only lose what it has) until it is
 * a month old. Answers { brief, restart }.
 */
export async function briefRestarts(q, ws, loc, keyword, { force = false, page = null } = {}) {
  const [b] = await q(`select * from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
  const [crawl] = await q(`select finished_at from seo_audit_runs where workspace_id = $1 and ${FULL_CRAWL_SQL} order by finished_at desc nulls last limit 1`, [ws]);
  const complete = b?.status === 'ready' && b?.suggestions_status === 'ready';
  const aged = b?.generated_at && Date.now() - new Date(b.generated_at).getTime() > COMPLETE_REFRESH_DAYS * 86_400_000;
  const stale = b?.generated_at && crawl?.finished_at && new Date(b.generated_at) < new Date(crawl.finished_at) && (!complete || aged);
  const relock = page != null && (!b?.locked_page || b.page_url !== page);
  // CVL-788 (iv), Orch review of #2299: a queued brief waiting on its own build's results task is being read, as one that
  // is crawling: a restart gives it a new build, which no longer owns that task, and every tick would buy another. No
  // age limit here: start() buys the live page once the task outwaits SERP_TASK_WAIT_MS, and a restart then would buy anew.
  // CVL-813: and so is one waiting on its build's page two (relevance.serpDeep).
  const waiting = b?.status === 'queued' && [b.relevance?.serpTask, b.relevance?.serpDeep].some((t) => t?.build != null && t.build === b.build_id);
  return { brief: b, restart: Boolean(!b || force || relock || b.status === 'failed' || (stale && b.status !== 'crawling' && !waiting)) };
}

/** The brief as it is under the lock, and whether it already holds one of this month's places: building (queued or
 *  crawling), or Ready this month by the DATABASE's clock, as 0516's page_plans count reads it; never a free rebuild.
 *  $1..$3 = workspace, market, keyword. */
const BRIEF_UNDER_LOCK = `select id, status, free_build,
       not free_build and (status in ('queued', 'crawling') or (status = 'ready' and suggestions_status <> 'failed'
         and generated_at >= date_trunc('month', now() at time zone 'UTC') at time zone 'UTC')) as counted
  from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3 for update`;

/**
 * CVL-537: a customer's press takes its place in one transaction under the account's allowance lock: the lock FIRST, then
 * the brief as it is now (review of #1856, round 3: "counted" was read before the lock, from a snapshot and the app's
 * clock, so a second press of a building brief got the refusal, and a brief that stopped counting in between restarted
 * unchecked). A brief not counted yet is gated; then the rerun claim (`force`), and
 * the brief saved queued when advance() would start it over (which the next gate counts as being made). The paid work
 * after it runs outside the lock. Answers { over } (the refusal), the rerun claim's own answer (cooldown, running, none,
 * claimed), or {} (nothing more to take). `existing` (brief-retry): no brief answers { none }, never a
 * brief made anew.
 */
export async function takeBriefPlace({ pool, q }, ws, loc, keyword, page, { force, env, claimRerun, existing = false }) {
  return inTransaction(pool, q, async (tq) => {
    await lockAllowance(tq, ws, 'page_plans');
    const [b] = await tq(BRIEF_UNDER_LOCK, [ws, loc, keyword]);
    if (!b && existing) return { none: true };
    // A paid build already running counts, so it is never gated (a second press is not "all used"; review r4: no early
    // answer either, the press goes on to advance() and moves the build at once, as master did). A free rebuild being
    // made holds no place (#1805 r2): a customer's press on it would take it over as paid, so it is gated.
    const counted = b?.counted === true;
    if (!counted) {
      const over = await allowanceRefusal(async (sql, p) => (await tq(sql, p))[0] ?? null, ws, 'page_plans', 1, env);
      if (over) return { over };
    }
    const rerun = force ? await claimRerun(ws, loc, keyword, tq) : null;
    if (rerun?.cooldown || rerun?.running || (existing && rerun?.none)) return rerun;
    // Only a press that starts the brief over takes a place, as advance() decides; a counted brief holds its own already.
    if (!counted && (await briefRestarts(tq, ws, loc, keyword, { force, page })).restart) await startBriefRow(tq, ws, loc, keyword, page);
    return rerun ?? {};
  });
}
