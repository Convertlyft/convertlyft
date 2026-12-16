// S20 — GOOGLE DATA PER RUN: THE SEEDS A CRAWL STARTS FROM, AND THE FACTS
// POSTED TO THE SPIDER ONCE IT IS DONE.
//
// THE SPIDER STAYS CREDENTIAL-FREE. Everything Google says about a crawl is
// read HERE, with Convertlyft's own Google integration, and handed over:
//
//   SEEDS, when the crawl starts (seo-actions-audit.mjs `run-audit`): the pages
//   Search Console reports impressions for, most impressions first, read from
//   the stored capture `gsc_page_day` (0175) — never a live call. A page with
//   search traffic that nothing on the site links to is the page a crawl can
//   only reach this way, and the spider records each one as "found from GSC".
//
//   FACTS, after the crawl (scripts/seo-google-facts.ts, a cron): click weights
//   from the same capture, URL Inspection on a random 10% slice of the crawl's
//   own rows inside Google's 2,000 calls per property per day, and CrUX p75.
//   Posted once; the spider refuses a second post, so a later inspection never
//   rescores a run.
//
// ONE WINDOW FOR BOTH. Seeds and weights read the same 28 Search Console days:
// the last 28 the capture COVERS for web search (gsc_capture_coverage), ending
// at its newest finalised day. A missing row is a zero only inside that
// coverage, so the window never reaches past it.
//
// ABSTENTION IS NAMED. A workspace with no Search Console connection, or one
// the capture has not covered yet, or no CrUX key on this deployment, posts
// that — with the reason — and the spider reads every check that needs it back
// as abstained. Nothing is ever posted as false for want of a source.

import { cruxRecord, inspectUrl, underProperty } from './seo-google-calls.mjs';
import { AUDIT_STUCK_AFTER_MS } from './seo-audit-poll.mjs';
import { pathKey } from './seo-speed.mjs';
// CVL-461 S18: the Search Console seed read lives in seo-gsc-seeds.mjs (no heavy imports), for every crawl door.
import { GSC_WINDOW_DAYS, GSC_SEED_LIMIT, connectEnvironment, gscDay, gscConnection, gscWindow, sameSite, gscSitePages, clickWeights, gscSeedsFor, VERIFIED_PACE_FLAG, ownsSite } from './seo-gsc-seeds.mjs';
export { GSC_WINDOW_DAYS, GSC_SEED_LIMIT, connectEnvironment, gscDay, gscConnection, gscWindow, sameSite, gscSitePages, clickWeights, gscSeedsFor, VERIFIED_PACE_FLAG, ownsSite };

/** The epic's slice: 10% of the crawl's rows (the pages people land on most first, drawLandedFirst; the rest at random). */
export const INSPECTION_RATE = 0.1;
/** developers.google.com/webmaster-tools/limits — per-site quota, 2000 QPD. */
export const INSPECTION_DAILY_QUOTA = 2_000;
/** The spider's own bound on weighted pages in one post. */
export const GSC_FACT_LIMIT = 10_000;
/** 600 calls per minute per site is Google's ceiling; one every 120 ms stays
 *  under it with room for a neighbour's call. */
export const INSPECT_GAP_MS = 120;
/** 150 CrUX queries per minute per project; one every 400 ms is exactly that. */
export const CRUX_GAP_MS = 400;
/** A run older than this when the cron first sees it is not assessed: what
 *  Google says now is not what it said about that crawl. */
export const ASSESS_WITHIN_DAYS = 3;


/** A random `rate` of `population` (at least one when there is any), drawn
 *  without replacement — a partial Fisher–Yates over a copy. */
export function drawSlice(population, rate, random = Math.random) {
  return drawN(population, sliceSize(population.length, rate), random);
}

const sliceSize = (size, rate) => (size === 0 ? 0 : Math.min(size, Math.max(1, Math.round(size * rate))));

function drawN(population, n, random) {
  const pool = [...population];
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(random() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, n);
}

/**
 * CVL-463 (#13): the slice, the pages people land on most first. A random 10% alone inspected /demo and /app on
 * convertlyft.example and none of the pages that earn, so "is my pricing page indexed?" had no answer. The same count as
 * drawSlice, so the same calls against the quota. At most half of it is landed pages (LANDED_SHARE, rounded down, so a
 * one-page slice stays random): the rest is drawn at random, so a page nobody lands on, the likeliest to be missing
 * from Google, keeps its chance every crawl (review of #1870). "Most" is 28 whole days of the site's own landing
 * visits (rollup_daily_paths, the read behind Site audit's top pages), by pathKey on both sides (no trailing slash, the
 * twins summed, as seo-speed.mjs reads them); a path this crawl did not read as a 200 document is skipped. Search
 * Console's own pages are not the order: a page Google shows is already known to be indexed. With no visits counted
 * it is drawSlice exactly.
 */
const LANDED_SHARE = 0.5;
const PATH_KEY_SQL = `case when length(path) > 1 then coalesce(nullif(rtrim(path, '/'), ''), '/') else path end`;
export async function drawLandedFirst(pool, ws, population, rate, now, random = Math.random) {
  const n = sliceSize(population.length, rate);
  const byPath = new Map();
  for (const url of population) {
    const key = pathKey(url);
    if (key !== null && !byPath.has(key)) byPath.set(key, url);
  }
  // The order is a nicety: a failed read logs and draws at random, never costs the run its facts.
  const { rows } = n === 0 ? { rows: [] } : await pool.query(
    `select ${PATH_KEY_SQL} as path from rollup_daily_paths
      where workspace_id = $1 and day between $2::date - 28 and $2::date - 1
      group by 1 order by sum(sessions) desc, 1 limit $3`,
    [ws, now.toISOString().slice(0, 10), n * 4 + 20]).catch((err) => {
    console.error('seo-google-facts: landing visits read failed, drawing at random:', err?.message ?? err);
    return { rows: [] };
  });
  const first = [...new Set(rows.map((r) => byPath.get(r.path)).filter(Boolean))].slice(0, Math.floor(n * LANDED_SHARE));
  const taken = new Set(first);
  return [...first, ...drawN(population.filter((u) => !taken.has(u)), n - first.length, random)];
}

/** Calls already spent today against this property, by every workspace. */
export async function inspectionCallsToday(pool, siteUrl, day) {
  const { rows } = await pool.query(
    `select coalesce(sum(calls), 0)::int as n from gsc_url_inspections where site_url = $1 and gsc_day = $2::date`,
    [siteUrl, day],
  );
  return Number(rows[0]?.n ?? 0);
}

const unconnected = (reason) => ({ state: 'unconnected', reason });

/**
 * ASSESS ONE DONE RUN: the payload the spider takes, built from the crawl's
 * own rows and Google's answers. Spends Inspection quota, so the caller stores
 * the payload before posting it and never assesses the same run twice.
 *
 * deps: { pool, environment, transportFor(ws, accountId), cruxKey, fetchFn,
 *         spiderRows(ws, runId) -> rows, random, now, sleep }
 * run:  { workspace_id, task_id, start_url }
 *
 * @param {any} deps
 * @param {{ workspace_id: string, task_id: string, start_url: string }} run
 * @returns {Promise<{ runId: string, gsc: any, inspection: any, crux: any }>}
 */
export async function assessRun(deps, run) {
  const { pool, environment, random = Math.random, now = new Date(), sleep } = deps;
  const wait = sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const ws = run.workspace_id;
  const rows = await deps.spiderRows(ws, run.task_id);
  // The population: the crawl's own documents that answered 200 — the URLs a
  // search engine can index. Redirects, errors and files are the crawl's rows
  // too, and Google has nothing to say about them as pages.
  // Only URLs the spider's facts door takes (http(s), at most 2,048
  // characters): one URL it refuses would refuse the whole post, every pass.
  const population = [...new Set(rows
    .filter((r) => r?.resourceType === 'document' && r?.statusCode === 200 && typeof r?.url === 'string'
      && /^https?:\/\//i.test(r.url) && r.url.length <= 2048)
    .map((r) => r.url))];
  const drawn = await drawLandedFirst(pool, ws, population, INSPECTION_RATE, now, random);

  let gsc = unconnected('search-console-not-connected');
  let inspection = unconnected('search-console-not-connected');
  const conn = await gscConnection(pool, ws, environment);
  if (conn) {
    const win = await gscWindow(pool, ws, conn.siteUrl);
    if (!win) gsc = unconnected('search-console-not-captured');
    else {
      const { pages, totalClicks } = await gscSitePages(pool, ws, conn.siteUrl, win, run.start_url);
      gsc = { state: 'connected', property: conn.siteUrl, window: win,
        pages: clickWeights(pages, totalClicks).slice(0, GSC_FACT_LIMIT) };
    }
    inspection = await inspectSlice(deps, run, conn, drawn, population.length, now, wait);
  }

  let crux = unconnected('crux-key-not-configured');
  if (deps.cruxKey) {
    const callOpts = { sleep, ...(deps.callTimeoutMs ? { timeoutMs: deps.callTimeoutMs } : {}) };
    const origin = (await cruxRecord(deps.fetchFn, deps.cruxKey, { origin: new URL(run.start_url).origin }, callOpts)).value;
    // The same stop as the Inspection slice: once a call has failed past its
    // retries, the next ones would only wait out the same outage.
    let stopped = stopAfter(origin.reason);
    const results = [];
    for (const url of drawn) {
      if (stopped) { results.push({ url, lcpP75Ms: null, inpP75Ms: null, clsP75: null, reason: stopped }); continue; }
      await wait(CRUX_GAP_MS);
      const value = (await cruxRecord(deps.fetchFn, deps.cruxKey, { url }, callOpts)).value;
      results.push({ url, ...value });
      stopped = stopAfter(value.reason);
    }
    crux = { state: 'connected', formFactor: 'ALL', origin, results };
  }
  return { runId: run.task_id, gsc, inspection, crux };
}

/**
 * THE STOP. A call that still timed out, was rate-limited or answered 5xx after
 * its retries says the service is down or full right now: the rest of the
 * slice would spend three calls each (against a quota other workspaces on the
 * property share) and up to a minute each, and learn the same thing. So the
 * rest are not asked — null, `stopped-after-<why>` — rather than retried into
 * the outage. A 4xx refusal is about that one URL and stops nothing.
 */
const STOPS = { 'rate-limited': 'stopped-after-rate-limit', timeout: 'stopped-after-timeout', 'server-error': 'stopped-after-server-error' };
const stopAfter = (reason) => STOPS[reason] ?? null;

/** The slice, inspected within what is left of today's quota for the
 *  property. Past the quota a URL is not asked about — null, 'quota'. After a
 *  call that failed past its retries, the rest of the slice is not asked
 *  either (see STOPS). */
async function inspectSlice(deps, run, conn, drawn, population, now, wait) {
  const day = gscDay(now);
  let left = INSPECTION_DAILY_QUOTA - (await inspectionCallsToday(deps.pool, conn.siteUrl, day));
  const transport = deps.transportFor(run.workspace_id, conn.accountId);
  const results = [];
  let stopped = null;
  for (const url of drawn) {
    const outside = !underProperty(conn.siteUrl, url);
    if (!outside && (stopped || left < 1)) {
      results.push({ url, verdict: null, coverageState: null, googleCanonical: null, userCanonical: null,
        reason: stopped ?? 'quota' });
      continue;
    }
    // A retry is another call against the quota, so the last calls of the day
    // get fewer retries rather than overrunning it.
    const { result, calls } = await inspectUrl(transport, conn.siteUrl, url,
      { retries: Math.min(2, Math.max(0, left - 1)), sleep: deps.sleep,
        ...(deps.callTimeoutMs ? { timeoutMs: deps.callTimeoutMs } : {}) });
    results.push(result);
    if (calls > 0) {
      left -= calls;
      await deps.pool.query(
        `insert into gsc_url_inspections (workspace_id, site_url, gsc_day, task_id, url, calls, outcome)
         values ($1, $2, $3::date, $4, $5, $6, $7)`,
        [run.workspace_id, conn.siteUrl, day, run.task_id, url, calls, result.verdict ?? result.reason],
      );
      stopped = stopAfter(result.reason);
      await wait(INSPECT_GAP_MS);
    }
  }
  return { state: 'connected', property: conn.siteUrl, day, population, rate: INSPECTION_RATE,
    drawn: drawn.length, results };
}

/** Finished crawls of the app's own lane with no facts delivered yet, NEWEST
 *  first, so a run that keeps failing can never hold a fresh crawl's facts
 *  back. A claimed free scan is excluded: its run lives under the public scan
 *  tenant on the spider, not this workspace. The age bound applies only to a
 *  run not yet ASSESSED: a payload already stored cost its quota and is
 *  delivered however long the spider takes to come back. */
export async function pendingRuns(pool, limit = 10) {
  const { rows } = await pool.query(
    `select id, workspace_id, task_id, google_facts, summary->'run'->>'startUrl' as start_url
       from seo_audit_runs
      where provider = 'spider' and source = 'app' and status = 'done' and google_facts_at is null
        and task_id is not null
        and (google_facts is not null or finished_at > now() - make_interval(days => $2))
      order by finished_at desc
      limit $1`,
    [limit, ASSESS_WITHIN_DAYS],
  );
  return rows;
}

/**
 * THE CRAWLS NOBODY HAS OPENED YET. A run only becomes `done` here when the
 * room's read polls it (seo-audit-poll.mjs), so a crawl the owner has not
 * looked at would sit at `posted` and never be assessed while its crawl is
 * fresh. The cron polls them itself, with the room's own function — the same
 * contract, the same writes — so `finished_at` is within a pass of the crawl's
 * real end and the facts are read about a crawl that has just finished.
 *
 * NEWEST FIRST, AND ONLY WHAT THE ROOM WOULD STILL POLL. A row older than the
 * room's own stuck bound belongs to the room's stuck sweep, not to this: a run
 * the spider lost answers 404, which the poll leaves `posted`, and twenty of
 * those polled oldest-first would starve every fresh crawl behind them.
 */
export async function advancePosted(pool, pollSpiderAudit, limit = 20) {
  const { rows } = await pool.query(
    `select id, workspace_id, task_id, provider from seo_audit_runs
      where provider = 'spider' and status = 'posted' and task_id is not null
        and started_at > now() - make_interval(secs => $2)
      order by started_at desc limit $1`,
    [limit, AUDIT_STUCK_AFTER_MS / 1000],
  );
  for (const run of rows) await pollSpiderAudit(run.workspace_id, run);
  return rows.length;
}

/** What the room keeps from the facts: each source's state and the orphans
 *  with search traffic, as the spider read them back. Short on purpose — the
 *  facts live in the spider, beside the run. */
export function roomSummary(payload, facts) {
  const section = (s) => ({ state: s.state, reason: s.state === 'unconnected' ? s.reason : null });
  const results = payload.inspection.state === 'connected' ? payload.inspection.results : [];
  return {
    receivedAt: facts?.receivedAt ?? null,
    gsc: { ...section(payload.gsc), window: payload.gsc.state === 'connected' ? payload.gsc.window : null },
    inspection: { ...section(payload.inspection), drawn: results.length,
      answered: results.filter((r) => r.verdict !== null).length },
    crux: section(payload.crux),
    orphansWithTraffic: facts?.orphansWithTraffic ?? null,
  };
}

/**
 * ONE PASS of the cron: assess every pending run, store the payload, post it,
 * and stamp the run once the spider has it. A run whose payload is already
 * stored is re-posted as stored — never re-assessed, so a failed post costs no
 * second Inspection slice. Returns counts for the job record.
 *
 * deps: assessRun's, plus postFacts(ws, payload) -> { status, body },
 *       readFacts(ws, runId) -> the spider's GET, and readScore(ws, runId) ->
 *       the run's score as the spider now holds it, or null (crawler S21).
 */
export async function deliverPending(deps, limit = 10) {
  const counts = { runs: 0, delivered: 0, abandoned: 0, failed: 0 };
  for (const run of await pendingRuns(deps.pool, limit)) {
    counts.runs += 1;
    try {
      let payload = run.google_facts;
      if (!payload) {
        if (!run.start_url) throw new Error('the stored run has no start URL');
        payload = await assessRun(deps, run);
        await deps.pool.query('update seo_audit_runs set google_facts = $2::jsonb where id = $1 and google_facts is null',
          [run.id, JSON.stringify(payload)]);
      }
      const posted = await deps.postFacts(run.workspace_id, payload);
      // 404 "Run not found": the spider no longer holds the run (deleted,
      // swept). That will never change, so the run is closed with its reason
      // rather than failing every pass. Only the spider's own sentence: a bare
      // 404 is also what a spider without this route answers, and is retried.
      //
      // A 400 IS NOT CLOSED. The URL filter above removes the one known cause,
      // so a refusal now means the two repos' contract drifted (the spider's
      // schema is strict at every level). Closing would throw away payloads
      // that already spent quota and keep the job green; left pending, it fails
      // every pass, cron-health alarms, and the stored payloads are delivered
      // the moment the spider takes them again.
      const gone = posted.status === 404 && /^Run not found/.test(String(posted.body?.error ?? ''));
      if (gone) {
        await deps.pool.query(
          `update seo_audit_runs
              set google_facts_at = now(),
                  summary = coalesce(summary, '{}'::jsonb) || jsonb_build_object('google', $2::jsonb)
            where id = $1 and google_facts_at is null`,
          [run.id, JSON.stringify({ delivered: false, reason: 'run-not-on-spider' })],
        );
        counts.abandoned += 1;
        deps.log?.(`seo-google-facts: run ${run.task_id} closed undelivered: the spider no longer holds it`);
        continue;
      }
      if (posted.status === 400) {
        const detail = JSON.stringify(posted.body?.error ?? null).slice(0, 300);
        throw new Error(`the spider refused the payload (400) — the two repos' contract has drifted: ${detail}`);
      }
      // 409 with `receivedAt`: the spider already holds this run's facts — a
      // post whose answer was lost. Delivered, not failed.
      if (!(posted.status === 200 || (posted.status === 409 && posted.body?.receivedAt))) {
        throw new Error(`the spider answered ${posted.status}`);
      }
      // NOT CAUGHT. The orphans with search traffic come back on this read; a
      // run stamped without them would lose them for good. A failed read leaves
      // the run pending, and the next pass's re-post answers 409 — delivered —
      // and reads again.
      const facts = await deps.readFacts(run.workspace_id, run.task_id);
      // CRAWLER S21 — the crawler scores the run once more when the click
      // weights arrive, so the score is read back on the same pass and
      // replaces the crawl-only one on the summary. Null (an older crawler, a
      // run it declined to re-score) keeps the stored score as it is.
      const score = deps.readScore ? await deps.readScore(run.workspace_id, run.task_id) : null;
      await deps.pool.query(
        `update seo_audit_runs
            set google_facts_at = now(),
                summary = coalesce(summary, '{}'::jsonb) || jsonb_build_object('google', $2::jsonb)
                  || case when $3::jsonb is null then '{}'::jsonb else jsonb_build_object('score', $3::jsonb) end
          where id = $1 and google_facts_at is null`,
        [run.id, JSON.stringify(roomSummary(payload, facts)), score ? JSON.stringify(score) : null],
      );
      counts.delivered += 1;
    } catch (error) {
      counts.failed += 1;
      deps.log?.(`seo-google-facts: run ${run.task_id} not delivered: ${String(error?.message ?? error).slice(0, 200)}`);
    }
  }
  return counts;
}
