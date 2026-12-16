// SEO room rebuild (PRD 2026-10-07) — the 5-minute sweep behind the room's
// "runs by itself" spine. Served at /api/seo-flow by Vercel's scheduler.
//   1. finish crawls nobody is watching (the completion write starts a chain run);
//   2. start scheduled re-crawls that are due (schedule from SEO setup / Settings);
//   3. advance queued chain runs (owner-requested first, then oldest automatic);
//   4. move stuck briefs (seo-brief-sweep.mjs) — here, not in the Railway watch sweep, because a
//      brief's last stage is the paid model write and only this job holds every key it needs
//      (2026-10-15: the watch sweep had no OPENROUTER_API_KEY, so every brief it moved ended with
//      suggestions 'failed' and no model call);
//   5. once a night: the directory aggregate and the 90-day sightings retention.
//   CVL-482: after the poll, the published-brief read-back for crawls the finish callback landed (catchUpBriefTicks).
import { createAuditPoll } from './seo-audit-poll.mjs';
import { createAuditActions } from './seo-actions-audit.mjs';
import { GSC_RERUN_BY, createFlowChain, nightly } from './seo-flow-chain.mjs';
import { DFS_BASE, hasDataForSeoCredentials } from './seo-client.mjs';
import { PRESSED_WAITING_SQL, sweepCanAdvance, sweepStuckBriefs } from './seo-brief-sweep.mjs';
import { CRAWL_DEFAULT } from './seo-crawl-defaults.mjs';
import { scheduledCrawlPages } from './seo-crawl-guard.mjs';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs';
import { spiderPageFacts } from './seo-spider-client.mjs';
import { pollRankChecks } from './seo-rank-poll.mjs';
import { tickPublishedBriefs } from './seo-brief-live.mjs';
import { judgeEndedBriefs } from './seo-brief-jev.mjs';
import { catchUpBusinessFacts } from './business-facts-fill.mjs';

/** CVL-626: the chain's share of one run (runFlowCron's budgetMs), named so the writer's time budget is sized against it. */
export const FLOW_CHAIN_BUDGET_MS = 40_000;
/** Kept inside the function's time, after the chain's own tick. */
export const FLOW_BRIEF_SWEEP_DEADLINE_MS = 30_000;
/** CVL-482 2.1: every published-brief read-back of one sweep (all the crawls it lands) shares this much of its time. */
export const FLOW_BRIEF_TICK_MS = 10_000;
/** CVL-482: sites the sweep's read-back catch-up looks at, at most, per run (oldest read first). */
export const FLOW_BRIEF_CATCH_UP_SITES = 20;

const PERIOD_DAYS = { daily: 1, weekly: 7, monthly: 30 };
const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);

/**
 * Which workspaces are due a scheduled crawl now (no crawl in flight, last start older than the period).
 * QA-096: a site with an address and a past crawl but no saved schedule runs the default Settings shows.
 * CVL-444 S2 (`fullOnly`): the period counts from the site's own crawls only, so a list re-check ("Check
 * again", a page-types job's list crawl) never pushes the next scheduled scan back. A failed or empty crawl
 * of the site still counts as the attempt, so a site that never crawls is not retried every sweep.
 */
export async function dueCrawls(pool, { fullOnly = false } = {}) {
  return rowsOf(await pool.query(
    `select * from (
       select w.id as workspace_id,
              coalesce(c.crawl_schedule, $1) as crawl_schedule,
              coalesce(c.crawl_max_pages, $2) as max_pages
         from workspaces w
         left join seo_site_context c on c.workspace_id = w.id
        where c.crawl_schedule is not null
           or (coalesce(trim(w.site_url), '') <> '' and exists (select 1 from seo_audit_runs a where a.workspace_id = w.id))
     ) s
      where s.crawl_schedule in ('daily', 'weekly', 'monthly')
        and not exists (select 1 from seo_audit_runs a where a.workspace_id = s.workspace_id and a.status = 'posted'
                          and coalesce(a.task_id, '') not like 'recheck-%') -- CVL-461 S9: a re-check press holds no crawl back
        and coalesce((select max(started_at) from seo_audit_runs a
                        where a.workspace_id = s.workspace_id and ($3::boolean is not true or coalesce(a.source, 'app') <> 'list')), 'epoch'::timestamptz)
            < now() - (case s.crawl_schedule when 'daily' then 1 when 'weekly' then 7 else 30 end) * interval '1 day' + interval '30 minutes'`,
    [CRAWL_DEFAULT.schedule, CRAWL_DEFAULT.maxPages, fullOnly]));
}

/** Without a flag reader every runtime flag reads OFF (this module is vendored as plain ESM: it cannot import
 *  packages/db/src/runtime-flags.ts; the door that runs it passes that reader in). */
/** @type {(db: any, name: string) => Promise<boolean>} */
const flagsOff = async () => false;

/** CVL-444 S2: the sweep's due list, with `seo_due_full_only` read at run time (runtime flag, default OFF). */
export async function dueNow(pool, isFlagOn = flagsOff) {
  return dueCrawls(pool, { fullOnly: await isFlagOn(pool, 'seo_due_full_only') });
}

/** CVL-534: the operator_runs rows that say a connect's re-run was taken: run_type is this plus the property's hash
 *  (a property change on the same connection is its own connect), run_date the connect's day. */
export const GSC_RERUN_TYPE = 'seo_gsc_rerun';
/** CVL-534: a connect whose chain cannot run yet (no full crawl) is tried again this often, this many times. */
export const GSC_RERUN_RETRY_HOURS = 6;
export const GSC_RERUN_MAX_TRIES = 5;
/** CVL-534: a connect older than this is never looked at (its searches arrived long ago; the scan stays small). */
export const GSC_RERUN_LOOKBACK_DAYS = 30;
/** CVL-534: a marker waiting on a busy chain, or one a sweep died holding, is tried again after this. */
export const GSC_RERUN_SOON_MINUTES = 10;
/** CVL-534: the property's query history must reach this close to today (gsc-capture settles 4 days back) before the
 *  re-run: a backfill still under way (a closed window left it half done) is never read half, as a published marker
 *  is final. */
export const GSC_RERUN_CAUGHT_UP_DAYS = 7;
/** CVL-534: a chain still busy this long after the marker was first taken is not waited on any more. */
export const GSC_RERUN_BUSY_DAYS = 3;

const markerType = (siteSql) => `'${GSC_RERUN_TYPE}:' || left(md5(${siteSql}), 12)`;
/** A 'scheduled' marker whose next try is due: soon for a busy chain or a dead sweep, else every RETRY_HOURS. */
const RETRY_DUE = (o) => `(${o}.status = 'scheduled' and ${o}.attempt < ${GSC_RERUN_MAX_TRIES} and ${o}.updated_at < now() - case
  when ${o}.error in ('busy', 'taking') then interval '${GSC_RERUN_SOON_MINUTES} minutes' else interval '${GSC_RERUN_RETRY_HOURS} hours' end
  and (${o}.error is distinct from 'busy' or ${o}.created_at > now() - interval '${GSC_RERUN_BUSY_DAYS} days'))`;

/**
 * CVL-534 (owner 2026-10-27, runtime flag `seo_gsc_connect_rerun`, default OFF): when a site's Search Console
 * searches first arrive, its chain re-runs at once (through briefs), not at the next crawl. Not on connect: the
 * searches come with the capture (gsc-capture, its --new-only run for a new property), and a run before them reads
 * nothing new.
 *
 * DUE: a usable connection (connected, a property, an account: gsc-capture's own test) made in the last
 * GSC_RERUN_LOOKBACK_DAYS, with no settled marker for (site, property, connect day), whose property has searches
 * fetched since it connected. Only those are scanned for the first fetch, so a marked connect is never read again.
 *
 * ONE MARKER, STEPS IN ORDER: taken as 'scheduled' ('taking') in one statement, so two sweeps never both start it;
 *  - a chain run that started after the first of those searches read them: 'skipped', nothing runs;
 *  - a chain run still going (it started before them, so it will not read them): left 'scheduled' ('busy'), tried
 *    again in GSC_RERUN_SOON_MINUTES, never counted as a try, until the chain is free;
 *  - the run queued: 'published';
 *  - the chain cannot run (no full crawl yet, a list crawl): the try is counted, tried again every
 *    GSC_RERUN_RETRY_HOURS, GSC_RERUN_MAX_TRIES times at most (logged on the first and the last);
 *  - a sweep that died after taking it leaves 'taking': tried again in GSC_RERUN_SOON_MINUTES.
 * Every paid step stays behind the chain's own spend() (the site's day cap, the platform ceiling) and briefs behind
 * the month's page_plans allowance.
 */
export async function startGscReruns({ pool, chain, isFlagOn = flagsOff }) {
  const out = { started: 0, skipped: 0, retry: 0, busy: 0 };
  if (!(await isFlagOn(pool, 'seo_gsc_connect_rerun'))) return out;
  // A connect that leaves the lookback with no settled marker never got its re-run: marked 'missed' once, and said.
  // Read as the due list reads connects (a usable connection, the site's latest), so it is one row per site: two
  // rows for one connect (a development and a production one) never touch one marker twice, and a connect the due
  // list would never run (unbound, or replaced by a newer one) is never called missed.
  // CVL-1034: a connect whose property had no search fetched since it connected (the due list's own test) had nothing
  // to re-run: 'skipped' ('no-searches'), and nothing is said. Only a connect not settled yet is read, and the read is
  // materialized, so a property's searches are looked at once here, not at every sweep of its two days at this edge.
  const aged = rowsOf(await pool.query(
    `with a as materialized (
       select c.workspace_id, ${markerType('c.asset_ref')} as run_type, c.connected_at::date as run_date,
              exists (select 1 from seo_gsc_query_day d where d.workspace_id = c.workspace_id
                        and d.site_url = c.asset_ref and d.fetched_at >= c.connected_at) as searches
         from (select distinct on (workspace_id) workspace_id, asset_ref, connected_at from connections
                where provider = 'google_search_console' and status = 'connected'
                  and asset_ref is not null and pipedream_account_id is not null
                order by workspace_id, connected_at desc) c
        where c.connected_at <= now() - interval '${GSC_RERUN_LOOKBACK_DAYS} days'
          and c.connected_at > now() - interval '${GSC_RERUN_LOOKBACK_DAYS + 2} days'
          and not exists (select 1 from operator_runs o where o.workspace_id = c.workspace_id
                            and o.run_type = ${markerType('c.asset_ref')} and o.run_date = c.connected_at::date
                            and o.status <> 'scheduled'))
     insert into operator_runs (workspace_id, run_type, run_date, status, error)
     select a.workspace_id, a.run_type, a.run_date,
            case when a.searches then 'missed' else 'skipped' end, case when a.searches then 'aged-out' else 'no-searches' end
       from a
     on conflict (workspace_id, run_type, run_date) do update set status = 'missed', error = 'aged-out', updated_at = now()
       where operator_runs.status = 'scheduled'
     returning workspace_id, status`, []));
  for (const a of aged) if (a.status === 'missed') console.error(`[seo-flow] gsc re-run: ${a.workspace_id}'s Search Console connect left the ${GSC_RERUN_LOOKBACK_DAYS}-day lookback without a re-run`);
  const due = rowsOf(await pool.query(
    `with c as materialized (
       select c.workspace_id, c.asset_ref, c.connected_at, ${markerType('c.asset_ref')} as run_type
         from (select distinct on (workspace_id) workspace_id, asset_ref, connected_at from connections
                where provider = 'google_search_console' and status = 'connected'
                  and asset_ref is not null and pipedream_account_id is not null
                  and connected_at > now() - interval '${GSC_RERUN_LOOKBACK_DAYS} days'
                order by workspace_id, connected_at desc) c
        -- Only once a query capture has run for this property since it connected and its history has caught up (one
        -- coverage row, by its key): a reconnect with a long history is never scanned for nothing, and a backfill
        -- still under way is never read half.
        where exists (select 1 from gsc_capture_coverage g where g.workspace_id = c.workspace_id and g.site_url = c.asset_ref
                        and g.search_type = 'query' and g.last_attempt_at >= c.connected_at
                        and g.covered_through >= current_date - ${GSC_RERUN_CAUGHT_UP_DAYS}
                        -- a capture since the connect that failed has not fetched the new searches: not yet
                        and g.last_error is null)
          and not exists (select 1 from operator_runs o where o.workspace_id = c.workspace_id
                            and o.run_type = ${markerType('c.asset_ref')} and o.run_date = c.connected_at::date
                            and not ${RETRY_DUE('o')}))
     select c.workspace_id, c.run_type, c.connected_at::date::text as connect_day, f.first_fetch,
            exists (select 1 from seo_flow_runs r where r.workspace_id = c.workspace_id and r.created_at > f.first_fetch
                      and r.status <> 'superseded') as chain_read_them,
            exists (select 1 from seo_flow_runs r where r.workspace_id = c.workspace_id and r.status = 'running') as chain_busy
       from c
       cross join lateral (select min(d.fetched_at) as first_fetch from seo_gsc_query_day d
                            where d.workspace_id = c.workspace_id and d.site_url = c.asset_ref and d.fetched_at >= c.connected_at) f
      where f.first_fetch is not null`, []));
  const mark = (id, status, error, attempt = null) => pool.query(
    `update operator_runs set status = $2, error = $3, attempt = coalesce($4, attempt), updated_at = now() where id = $1`,
    [id, status, error, attempt]);
  for (const d of due) {
    const took = rowsOf(await pool.query(
      `insert into operator_runs (workspace_id, run_type, run_date, status, error) values ($1, $2, $3::date, 'scheduled', 'taking')
       on conflict (workspace_id, run_type, run_date) do update set error = 'taking', updated_at = now()
         where ${RETRY_DUE('operator_runs')}
       returning id, attempt`, [d.workspace_id, d.run_type, d.connect_day]));
    if (!took.length) continue;
    const { id } = took[0];
    if (d.chain_read_them) { await mark(id, 'skipped', null); out.skipped++; continue; }
    if (d.chain_busy) { await mark(id, 'scheduled', 'busy'); out.busy++; continue; }
    const r = await chain.enqueue(d.workspace_id, { requestedBy: GSC_RERUN_BY, fromStep: 'enrich' }).catch((e) => ({ error: e.message }));
    if (r?.runId) { await mark(id, 'published', null); out.started++; continue; }
    const why = String(r?.error ?? r?.skipped ?? 'not started').slice(0, 200);
    const tries = Number(took[0].attempt) + 1;
    await mark(id, 'scheduled', why, tries);
    if (tries === 1 || tries >= GSC_RERUN_MAX_TRIES) {
      console.log(`[seo-flow] gsc re-run for ${d.workspace_id} not started (${why}); ${tries >= GSC_RERUN_MAX_TRIES ? 'giving up' : `retry in ${GSC_RERUN_RETRY_HOURS} h`}`);
    }
    out.retry++;
  }
  return out;
}

/** The sweep's poll and the chain it starts, built once; CVL-461 S15's finish callback runs the same poll for one workspace. */
export function flowPoll({ pool, env, isFlagOn = flagsOff, briefTickUntil = Date.now() + FLOW_BRIEF_TICK_MS }) {
  const dfsCtx = { env, baseUrl: env.DATAFORSEO_BASE_URL ?? DFS_BASE };
  const configured = hasDataForSeoCredentials(env);
  // CVL-461 S16/S8: the brief maker reads seo_queue_lanes through the same reader.
  const chain = createFlowChain({ pool, env, dfsCtx, configured, isFlagOn });
  const bust = () => {};
  const { pollAudit } = createAuditPoll({ pool, env, dfsCtx, configured, bust, isFlagOn, onCrawlDone: (ws, crawlId) => chain.enqueue(ws, { crawlId }),
    briefTickUntil }); // CVL-482 Slice 2: one deadline for every crawl one sweep (or callback) lands
  return { pollAudit, chain };
}

/**
 * CVL-482 (review of #1596): the finish callback lands a crawl with no read-back budget (the crawler gives up on it
 * after 5 s), and the poll only reads runs still 'posted', so the sweep catches those crawls up here: the sites whose
 * published brief pages were last read (seo_drafts.brief_read_at, never = oldest) before their newest FULL crawl
 * finished, oldest read first, at most `limit`, each read back from that crawl by tickPublishedBriefs (its address
 * guard, rotation and time box), all inside the sweep's shared deadline `until`. A site the poll just read in this
 * sweep is stamped after its crawl finished, so it is not read twice. `readFacts(ws, runId, url)` is spiderPageFacts.
 */
export async function catchUpBriefTicks({ pool, readFacts, until = Infinity, limit = FLOW_BRIEF_CATCH_UP_SITES, now = Date.now }) {
  const out = { sites: 0, read: 0, confirmed: 0 };
  if (now() >= until) return { ...out, stopped: true };
  // Deploy gate: brief_read_at is migration 0474.
  const due = rowsOf(await pool.query(
    `select d.workspace_id, c.task_id
       from (select workspace_id, min(coalesce(brief_read_at, '-infinity'::timestamptz)) as oldest from seo_drafts
              where source_kind = 'brief' and status = 'published' and published_url is not null group by workspace_id) d
       join lateral (select task_id, finished_at from seo_audit_runs
                      where workspace_id = d.workspace_id and provider = 'spider' and task_id is not null and ${FULL_CRAWL_SQL}
                      order by finished_at desc nulls last limit 1) c on c.finished_at > d.oldest
      order by d.oldest, d.workspace_id
      limit $1`, [Number(limit)]));
  const q = async (sql, params) => rowsOf(await pool.query(sql, params));
  for (const r of due) {
    if (now() >= until) return { ...out, stopped: true };
    const t = await tickPublishedBriefs(q, r.workspace_id, r.task_id, (url) => readFacts(r.workspace_id, r.task_id, url), { until, now });
    out.sites++;
    out.read += t.read;
    out.confirmed += t.confirmed;
    if (t.stopped) return { ...out, stopped: true };
  }
  return out;
}

/**
 * @param {{ pool: any, env: Record<string, string | undefined>, now?: Date, budgetMs?: number,
 *          maker?: { advance(ws: string, loc: number, keyword: string, opts?: object): Promise<string> } | null,
 *          isFlagOn?: (db: any, name: string) => Promise<boolean>,
 *          readFacts?: (ws: string, runId: string, url: string) => Promise<any> }} deps  CVL-444 S2: the runtime flag reader (S51);
 *          CVL-482: readFacts is the catch-up's page read (spiderPageFacts)
 */
export async function runFlowCron({ pool, env, now = new Date(), budgetMs = FLOW_CHAIN_BUDGET_MS, maker = null, isFlagOn = flagsOff,
  readFacts = (ws, runId, url) => spiderPageFacts(env, { ws, runId, url }) }) {
  // CVL-482: one read-back deadline for the crawls the poll lands and the catch-up after it.
  const briefTickUntil = Date.now() + FLOW_BRIEF_TICK_MS;
  const { pollAudit, chain } = flowPoll({ pool, env, isFlagOn, briefTickUntil });
  const out = { polled: 0, started: 0, rankCollected: 0, briefTicks: null, facts: null, gscReruns: null, advanced: [], briefs: null, judged: null, nightly: false };

  for (const r of rowsOf(await pool.query(`select distinct workspace_id from seo_audit_runs where status = 'posted'`, []))) {
    await pollAudit(r.workspace_id).catch((e) => console.error('[seo-flow] poll', e.message));
    out.polled++;
  }
  out.briefTicks = await catchUpBriefTicks({ pool, readFacts, until: briefTickUntil })
    .catch((e) => { console.error('[seo-flow] brief read-back catch-up', e.message); return null; });
  // CVL-750 (3 Nov): a business-facts fill the landing poll's deadline stopped resumes here, in its own slice.
  out.facts = await catchUpBusinessFacts({ q: async (sql, params) => rowsOf(await pool.query(sql, params)), env, isFlagOn, pool })
    .catch((e) => { console.error('[seo-flow] business-facts catch-up', e.message); return null; });
  // CVL-538: a rank check sent by Check now (an agent's included) is read back here too, not only when the dashboard's
  // Rank tab is read: the MCP rank read is plain SQL and never collected, so it showed "checking" until 02:00. Reading a
  // posted task is free (task_get) and each reading claims its row (RETURNING), so the tab and this tick store it once.
  // Only already-paid tasks are read, so no flag. After the brief catch-up, inside its own budget, and never fatal.
  out.rankCollected = await collectPostedRanks(pool, env, { until: Date.now() + RANK_COLLECT_BUDGET_MS })
    .catch((e) => { console.error('[seo-flow] rank collect', e.message); return 0; });
  const audit = createAuditActions({ pool, bust: () => {}, env, primaryRankMarket: async () => null, isFlagOn }); // S18
  for (const d of await dueNow(pool, isFlagOn)) {
    if (!PERIOD_DAYS[d.crawl_schedule]) continue;
    // CVL-872 (owner Q-872cap 2): never past the pages left this month (seo-crawl-guard.mjs); a failed read holds it too.
    const size = await scheduledCrawlPages(pool, d.workspace_id, Number(d.max_pages))
      .catch((e) => { console.error('[seo-flow] crawl size', e.message); return { skip: 'error' }; });
    if (!size.pages) { console.log('[seo-flow] scheduled crawl held:', size.skip); continue; }
    const r = await audit['run-audit'](d.workspace_id, { max_crawl_pages: size.pages }).catch((e) => ({ status: 'error', reason: e.message }));
    if (r?.status === 'started') out.started++;
  }
  out.gscReruns = await startGscReruns({ pool, chain, isFlagOn }).catch((e) => { console.error('[seo-flow] gsc re-run', e.message); return null; });
  out.advanced = (await chain.tick({ budgetMs })).advanced;
  out.briefs = await sweepStuckBriefs({
    pool, maker: maker ?? chain.briefs, spiderReady: sweepCanAdvance(env), deadlineMs: FLOW_BRIEF_SWEEP_DEADLINE_MS,
  }).catch((e) => { console.error('[seo-flow] briefs', e.message); return null; });
  // CVL-626 B3: Jev's check of the briefs that ended, on this cron's database user (never on a press or a rebuild); its own budget.
  out.judged = await judgeEndedBriefs({ q: async (sql, params) => rowsOf(await pool.query(sql, params)), env, until: Date.now() + JEV_SWEEP_MS });
  if (now.getUTCHours() === 3 && now.getUTCMinutes() < 5) {
    await nightly(pool);
    out.nightly = true;
  }
  return out;
}

/** CVL-626 B3: the tick's budget for Jev's brief sweep (judgeEndedBriefs). */
export const JEV_SWEEP_MS = 10_000;
/** CVL-538: sites per tick whose posted rank checks are read back (each reads at most MAX_TASKS_PER_POLL tasks). */
export const RANK_COLLECT_SITES = 20;
/** CVL-538: the tick's whole budget for reading rank checks back, and one read's timeout (task_get's default is 120 s). */
export const RANK_COLLECT_BUDGET_MS = 8_000;
export const RANK_GET_TIMEOUT_MS = 5_000;
/** CVL-998: how long a 'running' nightly rank pass keeps this job off its site. The rank job's own limit (720 min):
 *  no live pass is older, and a row a killed job left 'running' stops blocking after it. */
export const RANK_PASS_BOUND_MINUTES = 720;

/** Posted rank tasks older than 2 minutes (the vendor's queue) and under a day (older is a lost reading), oldest first. */
export async function collectPostedRanks(pool, env, { until = Date.now() + RANK_COLLECT_BUDGET_MS } = {}) {
  // A check the provider has not answered in a day never will: it is marked missing ("not measured"), so it stops
  // reading as "checking" and stops holding one of pollRankChecks' oldest-first places; the next scheduled run checks again.
  await pool.query(`update seo_rank_intents set status = 'missing', observed_at = now()
                     where status = 'posted' and post_attempted_at < now() - interval '1 day'`, []);
  const configured = hasDataForSeoCredentials(env);
  if (!configured) return 0;
  // CVL-998: not a site whose nightly rank pass is running (claimed inside RANK_PASS_BOUND_MINUTES). The pass collects
  // its own tasks and applies checks this job does not (market, keyword); reading them here took them off the vendor's
  // ready-list and held the pass for 90 minutes. Per site, because a Check now writes the same rows and no column says
  // which made them: a Check now on that site is collected after the pass ends (the Rank tab's own read still collects).
  const sites = rowsOf(await pool.query(
    `select workspace_id from seo_rank_intents
      where status = 'posted' and task_id is not null
        and post_attempted_at < now() - interval '2 minutes' and post_attempted_at > now() - interval '1 day'
        and not exists (select 1 from operator_runs r
                          where r.workspace_id = seo_rank_intents.workspace_id and r.run_type = 'seo_rank_batch'
                            and r.status = 'running' and r.claimed_at > now() - interval '${RANK_PASS_BOUND_MINUTES} minutes')
      group by workspace_id order by min(post_attempted_at) limit ${RANK_COLLECT_SITES}`, []));
  let landed = 0;
  const dfsCtx = { env, baseUrl: env.DATAFORSEO_BASE_URL ?? DFS_BASE, timeoutMs: RANK_GET_TIMEOUT_MS };
  for (const r of sites) {
    if (Date.now() + RANK_GET_TIMEOUT_MS > until) break; // the next site could overrun the tick: it waits for the next one
    landed += await pollRankChecks({ pool, dfsCtx, configured, bust: () => {} }, r.workspace_id)
      .catch((e) => { console.error('[seo-flow] rank collect', e.message); return 0; });
  }
  return landed;
}

/** B3: the 1-minute tick's deadline for STARTING a brief (one finish takes 25–50 s), as the 5-minute sweep's. */
export const BRIEFS_TICK_DEADLINE_MS = FLOW_BRIEF_SWEEP_DEADLINE_MS;

/** B3: whether any pressed brief is still moving (PRESSED_WAITING_SQL); `q` runs it under the caller's timeout. */
export async function pressedBriefWaiting(q) {
  return rowsOf(await q(PRESSED_WAITING_SQL)).length > 0;
}

/**
 * B3 (/api/seo-briefs-tick, every minute): the brief sweep for pressed briefs only, with the same chain
 * brief maker as runFlowCron, so the same lease, spend block and model key. The caller checks
 * pressedBriefWaiting first, so a minute with nobody waiting builds nothing.
 */
export async function runBriefsTick({ pool, env, maker = null, isFlagOn = flagsOff }) {
  const chain = maker ? null : createFlowChain({ pool, env, dfsCtx: { env, baseUrl: env.DATAFORSEO_BASE_URL ?? DFS_BASE }, configured: hasDataForSeoCredentials(env), isFlagOn });
  return sweepStuckBriefs({
    pool, maker: maker ?? chain.briefs, spiderReady: sweepCanAdvance(env), deadlineMs: BRIEFS_TICK_DEADLINE_MS, pressedOnly: true,
  });
}
