// CVL-461 S9 — "CHECK AGAIN" RE-READS EVERY AFFECTED PAGE. Site audit's press used to start a list crawl of at most
// 10 sample pages through the crawler's whole pipeline. With seo_recheck_v2 on, it asks the crawler's issue re-check
// [removed when published: a note that named a real site or a private business detail]
// page — fixed, still there (with its value), not reached (with its status).
//
// THE ANSWER LANDS WHERE THE OLD ONE DID. It is written as a finished list run (seo_audit_runs, source 'list'): the
// pages it READ (fixed or still there; never a page it could not reach) as `summary.run.config.listUrls`, and the
// pages still showing the issue as `summary.issues`. So every surface that applies a re-check (seo-full-crawl.mjs
// withRecheck: Site audit, the XLSX, the MCP) and the drawer's own answer (recheck.js) read it unchanged, and a page
// that was not reached is never cleared. `summary.recheck` keeps the verdicts per page, with their statuses.
//
// Falls back to the list crawl, exactly as before, when the flag is off, the crawler refuses (a logged-in crawl, a
// site-level issue, the crawler's own flag off) or no full crawl exists. Limits: one running re-check per (site, issue),
// held by the crawler (owner D18); a daily cap per site of its saved page cap (seo_site_context, D18) up to
// RECHECK_PAGES_PER_DAY_MAX, else RECHECK_PAGES_PER_DAY, counted here from the day's re-checks (owner Q-872-pr3b).
import { randomUUID } from 'node:crypto';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs';
import { spiderCall, hasSpiderCredentials } from './seo-spider-client.mjs';

export const RECHECK_V2_FLAG = 'seo_recheck_v2';
/**
 * Pages one press reads, and how long it waits: the crawler answers in one request, inside the SEO function's own
 * time. ponytail: a press of up to 50 pages answers in seconds; the spec's 500 pages in 5 minutes needs the re-check
 * as a crawler job with its own status (start, then poll), the next step.
 */
export const RECHECK_PRESS_PAGES = 50;
const PRESS_TIMEOUT_MS = 55_000;
/** The crawler's answer must leave this much of the wait unused (its deadline + this ≤ the wait), so its own 503 is
 *  what an owner reads; every crawler answer says its `deadlineMs` and a closer one is logged. */
export const DEADLINE_MARGIN_MS = 10_000;
/** Presses a site may make a day, whatever each one read (a press that times out or reads nothing still counts):
 *  a script pressing on every retry cannot make an unbounded number of re-checks. */
export const RECHECK_PRESSES_PER_DAY = 100; // owner 2026-10-27
/** CVL-872 (owner Q-872-pr3b, 2026-11-12): the pages a site's re-checks may read a day. A re-check is a spot check,
 *  not a crawl: a site with no saved page cap gets 50 (crawls default to 5,000 now); a saved cap holds, up to 500. */
export const RECHECK_PAGES_PER_DAY = 50;
export const RECHECK_PAGES_PER_DAY_MAX = 500;
/** The least wait said, and the most: a retry hint is never "every second", never "come back tomorrow". */
const WAIT_MIN_S = 30;
const WAIT_MAX_S = 300;
/** The id prefix of a re-check's own row: it has no crawler run of its own, so the audit poll skips it. */
export const RECHECK_TASK_PREFIX = 'recheck-';

// With the pages the crawl stored the issue on (CVL-461 S10: a re-check that read fewer cannot confirm a fix).
const LATEST_FULL_SQL = `select task_id, summary -> 'run' ->> 'startUrl' as start_url,
    (select coalesce((i ->> 'pageCount')::int, jsonb_array_length(coalesce(i -> 'samples', '[]'::jsonb)))
       from jsonb_array_elements(case when jsonb_typeof(summary -> 'issues') = 'array' then summary -> 'issues' else '[]'::jsonb end) i
      where coalesce(i ->> 'issueId', i ->> 'id') = $2 limit 1) as page_count
  from seo_audit_runs
  where workspace_id = $1 and provider = 'spider' and ${FULL_CRAWL_SQL} order by started_at desc limit 1`;
const CAP_SQL = 'select crawl_max_pages from seo_site_context where workspace_id = $1';
// THE CLAIM, one statement: today's pages and presses read and the press's row written only while both caps allow it,
// so presses made at once cannot both pass a count taken before either wrote (Orchestrator review). The UTC day,
// whatever the session's time zone (0331 cvl_account_pages_used). A row's pages: `fetched` (the crawler's requests,
// pages plus redirect targets) where it says, else the pages checked, else, while it is still posted, the pages it
// reserved. A press that joined another's re-check read nothing of its own, so its pages do not count again; it is
// still a press. $1 ws, $2 task id, $3 summary, $4 a site's daily pages, $5 a press's pages, $6 presses a day.
// `held`: the part of `used` still reserved by presses the crawler has not answered yet (none of it read so far).
const CLAIM_SQL = `with today as (
    select coalesce(sum(case when coalesce((summary -> 'recheck' ->> 'joined')::boolean, false) then 0 else coalesce(
             (summary -> 'recheck' ->> 'fetched')::int, (summary -> 'recheck' -> 'counts' ->> 'checked')::int,
             (summary -> 'recheck' ->> 'reserved')::int, 0) end), 0)::int as used,
           coalesce(sum(case when status = 'posted' and not (summary -> 'recheck' ? 'fetched') and summary #> '{recheck,counts,checked}' is null
             then coalesce((summary -> 'recheck' ->> 'reserved')::int, 0) else 0 end), 0)::int as held,
           count(*)::int as presses
      from seo_audit_runs
     where workspace_id = $1 and source = 'list' and summary ? 'recheck'
       and started_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
  ), claimed as (
    insert into seo_audit_runs (workspace_id, task_id, status, cost_usd, provider, source, summary, started_at)
    select $1, $2, 'posted', 0, 'spider', 'list', jsonb_set($3::jsonb, '{recheck,reserved}', to_jsonb(least($5::int, $4::int - t.used))), now()
      from today t where t.presses < $6::int and $4::int - t.used > 0
    returning (summary -> 'recheck' ->> 'reserved')::int as allowed
  )
  select t.used, t.held, t.presses, (select allowed from claimed) as allowed from today t`;

/** `fn` on one connection inside BEGIN/COMMIT (a pg Pool); a single-connection pool (the tests' pglite) runs it as is. */
async function inTransaction(pool, fn) {
  if (typeof pool.connect !== 'function') return fn(pool);
  const client = await pool.connect();
  let broken;
  try {
    await client.query('begin');
    const r = await fn(client);
    await client.query('commit');
    return r;
  } catch (e) {
    await client.query('rollback').catch((err) => { broken = err; });
    throw e;
  } finally {
    client.release(broken);
  }
}

/** A press holds the pages its issue is on (the crawl's own count, at most RECHECK_PRESS_PAGES), not a full press's
 *  worth: three presses at once on 1-, 2- and 29-page issues fit a 50-page day (step 11, 10-28: 50 held each). */
const pressPages = (pageCount) => {
  const n = Number(pageCount);
  return Number.isInteger(n) && n >= 1 ? Math.min(RECHECK_PRESS_PAGES, n) : RECHECK_PRESS_PAGES;
};

/** The site's daily re-check pages: its saved page cap (D18), at most RECHECK_PAGES_PER_DAY_MAX, else
 *  RECHECK_PAGES_PER_DAY (owner Q-872-pr3b). */
async function dailyCap(pool, ws) {
  try {
    const n = Number((await pool.query(CAP_SQL, [ws])).rows[0]?.crawl_max_pages);
    return Number.isInteger(n) && n >= 1 ? Math.min(n, RECHECK_PAGES_PER_DAY_MAX) : RECHECK_PAGES_PER_DAY;
  } catch { return RECHECK_PAGES_PER_DAY; }
}

/**
 * The press. `{ status: 'started', taskId, ... }` like run-list-audit (the drawer reads both alike), a refusal with
 * its reason, or the list crawl itself (`fallback`) when this re-check cannot be had.
 */
export async function recheckIssue(ctx, ws, body, fallback) {
  const { pool, env } = ctx;
  const on = ctx.isFlagOn ? await ctx.isFlagOn(pool, RECHECK_V2_FLAG) : false;
  const issueId = typeof body?.issueId === 'string' ? body.issueId : '';
  if (!on || !issueId || !hasSpiderCredentials(env)) return fallback(ws, body);
  const full = (await pool.query(LATEST_FULL_SQL, [ws, issueId])).rows[0];
  if (!full?.task_id) return fallback(ws, body);

  const cap = await dailyCap(pool, ws);
  // The press's own row first, as the list crawl's is: the drawer finds it by the pages it reads while the crawler
  // answers (recheck.js foundAfter), and a press that outlives the request is still seen. Claimed under the site's
  // lock (on a pg Pool, where presses run on separate connections) by the one statement above.
  const taskId = `${RECHECK_TASK_PREFIX}${randomUUID()}`;
  const urls = Array.isArray(body?.urls) ? body.urls.filter((u) => typeof u === 'string') : [];
  const posted = JSON.stringify({ contract: 'native-1', run: { startUrl: full.start_url ?? null, config: { listUrls: urls } }, recheck: { ofRun: full.task_id, issueId } });
  const claim = await inTransaction(pool, async (tx) => {
    if (typeof pool.connect === 'function') await tx.query(`select pg_advisory_xact_lock(hashtext('seo-recheck:' || $1))`, [ws]);
    return (await tx.query(CLAIM_SQL, [ws, taskId, posted, cap, pressPages(full.page_count), RECHECK_PRESSES_PER_DAY])).rows[0];
  });
  const allowed = Number(claim?.allowed ?? 0);
  if (!(allowed > 0)) {
    if (Number(claim?.presses ?? 0) >= RECHECK_PRESSES_PER_DAY) {
      return { status: 'refused', reason: `Today's re-checks for this site have reached ${RECHECK_PRESSES_PER_DAY}, the daily limit. It resets at 00:00 UTC, or you can run a full crawl now.` };
    }
    const held = Number(claim?.held ?? 0);
    if (held > 0) {
      return { status: 'refused', reason: `Today's re-checks have read ${Number(claim?.used ?? 0) - held} pages and hold ${held} more for re-checks running now, and this site's daily limit is ${cap}. Try again in a minute, once they answer, or run a full crawl now.` };
    }
    return { status: 'refused', reason: `Today's re-checks have read ${Number(claim?.used ?? 0)} pages, and this site's daily limit is ${cap}. It resets at 00:00 UTC, or you can run a full crawl now.` };
  }
  ctx.bust?.(ws);
  const drop = () => pool.query(`delete from seo_audit_runs where workspace_id = $1 and task_id = $2 and status = 'posted'`, [ws, taskId]);

  let answer;
  try {
    answer = await spiderCall(env, '/api/crawl/recheck', {
      method: 'POST', ws, body: { runId: full.task_id, issueId, maxPages: allowed }, timeoutMs: PRESS_TIMEOUT_MS, answered: true,
    });
  } catch (error) {
    // Out of time: the crawler is still reading these pages, so no list crawl reads them again. The press is said as
    // failed, and counted as every page it asked for: this side cannot know what the crawler read (rare: the crawler
    // answers 503 before this wait ends).
    if (/did not answer within/.test(String(error?.message ?? ''))) {
      await pool.query(
        `update seo_audit_runs set status = 'failed', finished_at = now(), summary = $3::jsonb where workspace_id = $1 and task_id = $2`,
        [ws, taskId, JSON.stringify({ contract: 'native-1', reason: 'The re-check did not answer in time. Check again in a few minutes.',
          run: { startUrl: full.start_url ?? null, config: { listUrls: urls } }, recheck: { ofRun: full.task_id, issueId, counts: { checked: allowed } } })],
      );
      ctx.bust?.(ws);
      return { status: 'started', taskId };
    }
    await drop();
    return fallback(ws, body);
  }
  // The crawler's guard: the site is re-checking already (429), or this press ran out of its time (503). Said with when
  // to try again; a list crawl of the same site now is exactly the load the guard holds back.
  const deadline = Number(answer.body?.deadlineMs);
  if (Number.isFinite(deadline) && deadline + DEADLINE_MARGIN_MS > PRESS_TIMEOUT_MS) {
    console.warn(`[seo-recheck] the crawler's re-check deadline (${deadline} ms) leaves under ${DEADLINE_MARGIN_MS} ms of this ${PRESS_TIMEOUT_MS} ms wait`);
  }
  const said = { 'site-busy': 'This site is being re-checked right now', 'recheck-timed-out': 'The re-check took too long' }[answer.body?.error];
  if ((answer.status === 429 || answer.status === 503) && said) {
    const wait = Math.min(WAIT_MAX_S, Math.max(WAIT_MIN_S, Math.ceil(Number(answer.body?.retryAfter) || WAIT_MIN_S)));
    const reason = `${said}, so nothing was read. Try again in ${wait} seconds.`;
    if (answer.status === 429) { await drop(); return { status: 'refused', reason }; } // busy: nothing was read at all
    // Timed out: the pages it read before its time ran out are counted against the day's cap, and the press is kept.
    const fetched = Math.max(0, Math.trunc(Number(answer.body?.fetched) || 0));
    await pool.query(
      `update seo_audit_runs set status = 'failed', finished_at = now(), summary = $3::jsonb where workspace_id = $1 and task_id = $2`,
      [ws, taskId, JSON.stringify({ contract: 'native-1', reason,
        run: { startUrl: full.start_url ?? null, config: { listUrls: urls } }, recheck: { ofRun: full.task_id, issueId, counts: { checked: 0 }, fetched } })],
    );
    ctx.bust?.(ws);
    return { status: 'refused', reason };
  }
  // The crawler's own refusals (its flag off, a logged-in crawl, an issue the whole crawl decides) are the list
  // crawl's to answer.
  if (answer.status !== 200 || !Array.isArray(answer.body?.pages)) { await drop(); return fallback(ws, body); }

  const out = answer.body;
  const read = out.pages.filter((p) => p.verdict !== 'not-reached').map((p) => p.url);
  const still = out.pages.filter((p) => p.verdict === 'still-there').map((p) => p.url);
  const recheck = { ofRun: out.runId ?? full.task_id, issueId, pageCount: Number(full.page_count ?? 0), counts: out.counts, fetched: Number.isInteger(out.fetched) ? out.fetched : out.counts?.checked ?? 0,
    pages: out.pages, joined: out.joined === true,
    seconds: out.seconds ?? null, checkedAt: out.checkedAt ?? null };
  // Nothing reached is no answer: said as one (D6 — never "fixed" without a page that was read).
  if (read.length === 0) {
    await pool.query(
      `update seo_audit_runs set status = 'failed', finished_at = now(), summary = $3::jsonb where workspace_id = $1 and task_id = $2`,
      [ws, taskId, JSON.stringify({ contract: 'native-1', reason: `None of the ${out.pages.length} pages answered the re-check, so nothing changed.`,
        // The pressed pages, so a drawer that gave up on the request still finds this press (recheck.js foundAfter).
        run: { startUrl: full.start_url ?? null, config: { listUrls: urls } }, recheck })],
    );
    ctx.bust?.(ws);
    return { status: 'started', taskId, recheck: { counts: out.counts } };
  }
  const summary = {
    contract: 'native-1',
    documents: read.length,
    rows: read.length,
    run: { startUrl: full.start_url ?? null, config: { listUrls: read } },
    issues: still.length ? [{ issueId, scope: 'page', samples: still, pageCount: still.length }] : [],
    recheck,
  };
  await pool.query(
    `update seo_audit_runs set status = 'done', finished_at = now(), summary = $3::jsonb where workspace_id = $1 and task_id = $2`,
    [ws, taskId, JSON.stringify(summary)],
  );
  ctx.bust?.(ws);
  return { status: 'started', taskId, recheck: { counts: out.counts } };
}
