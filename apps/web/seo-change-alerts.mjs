// S27 — CHANGE ALERTS: WHICH FINDINGS A CRAWL DETECTED, DETECTED AGAIN, OR NO
// LONGER DETECTED, AGAINST THE PREVIOUS FULL CRAWL OF THE SAME SITE.
//
// Run by a cron (scripts/seo-change-alerts.ts, every fifteen minutes) over the
// finished crawls nobody has compared yet. Each is compared with the crawl of
// the same site before it, and the answer is written once: the alerts
// (seo_change_alerts, one row per finding key that changed) and, on the crawl,
// what the comparison came to (seo_audit_runs.changes — migration 0214 lists
// its states). The room reads both (seo-sql.mjs SEO_AUDIT_SQL `changes`); the
// monthly client email and the portfolio's regressions (S32) are to read the
// same rows.
//
// [removed when published: a note that named a real site or a private business detail]
// rows, and this app keeps none of them (S50). The crawler holds them, so it
// does the diff where they are and hands back only what changed, a page at a
// time (GET /api/crawl/changes): the URL's document retrieved in both crawls,
// the check answered true or false in both — never null — the type meaning
// the same thing in both catalogues, one URL identity, both crawls finished
// crawls of the site. A pair it will not compare comes back 409 with a code,
// and that code is stored as the answer: "not compared, and why", never an
// empty list that would read as "nothing changed".
//
// TWO RULES ARE THIS SIDE'S, because only this side holds what they need:
//   - THE TYPE WAS PROVEN BY BOTH CRAWLS' BUILDS. Each crawl stores the verdict
//     of the crawler build that produced it (`summary.crawler`, S10), and an
//     alert about a type either build had not proven is a claim about a check
//     nobody stood behind on one of the two days. A crawl that stored no
//     verdict cannot say, so the pair is not compared ('unproven').
//   - "AGAIN" IS THIS WORKSPACE'S OWN HISTORY: a finding detected on a crawl
//     after this app last said it was no longer detected on the same key. It
//     is never inferred from older crawls this app did not compare.
//
// WHICH CRAWLS. Only the site's own full crawls by our crawler: `source =
// 'app'` (a list crawl opened a list, a free scan sixteen pages — S26, S33:
// neither alerts and neither is ever a baseline) and no login (S28: a crawl
// that logged in saw the site as somebody). The baseline is the newest such
// crawl that STARTED before this one — whether or not it could be compared;
// skipping back past an incomparable one would compare against a crawl that
// is not the previous one.
//
// IN ORDER, PER SITE. A crawl is not compared while an older crawl of the same
// site is still waiting: "again" reads the older crawl's alerts, and comparing
// out of order would call a re-detection new.
//
// OUR WEATHER IS NOT AN ANSWER. A crawler that does not answer leaves the
// crawl waiting for the next pass (`changes` stays NULL); only the crawler's
// own refusal, or its "not found", is written down. A crawl that has waited
// CHANGES_WITHIN_DAYS stops being picked up, and says nothing — which is what
// the room shows for a crawl that was never compared.

import { hasSpiderCredentials, spiderChanges } from './seo-spider-client.mjs';
import { changePushOn, unsteadySql } from './seo-change-summary.mjs'; // CVL-461 S21: History holds what the card and the bell hold

/** Crawls finished longer ago than this are not compared any more. */
export const CHANGES_WITHIN_DAYS = 14;
/** Crawls one pass compares at most. A pass every fifteen minutes. */
export const RUNS_PER_PASS = 10;
/**
 * The most alerts one crawl records. A template change on a large site moves
 * one finding on every page that uses it; past this the crawl records the
 * first ones (in the crawler's order: by finding type, then address) and says
 * there were more.
 */
export const MAX_ALERTS_PER_CRAWL = 5_000;
/** Pages of the crawler's diff one comparison reads at most (each examines up
 *  to 500 candidates); past it the comparison stops and says there was more. */
export const MAX_DIFF_PAGES = 400;

/* [removed when published: a note that named a real site or a private business detail] */
const CAUSES = new Set(['site', 'checker', 'unverified']);
const CHANGE_OF = { detected: 'detected', 'no-longer-detected': 'no_longer_detected' };

/** The crawls that alert and may be a baseline, as SQL over `r`. */
const ALERTING = `r.provider = 'spider' and r.status = 'done' and r.task_id is not null and r.source = 'app'
  and coalesce(jsonb_typeof(r.summary -> 'login'), 'null') = 'null'`;

/** The types a crawl's build proved, or null when the crawl did not say. */
function provenBy(crawler) {
  return Array.isArray(crawler?.verifiedTypes) ? new Set(crawler.verifiedTypes.map(String)) : null;
}

async function record(pool, runId, changes) {
  // Guarded on NULL: two passes racing on one crawl write its answer once.
  // CVL-461 S21 (seo_change_push): a compared crawl's answer carries the types that vary between crawls, worked out
  // once, here; off, the answer is master's.
  const unsteady = (await changePushOn(pool))
    ? `|| case when $2::jsonb ->> 'state' = 'compared' then jsonb_build_object('unsteady', ${unsteadySql('r')}) else '{}'::jsonb end` : '';
  await pool.query(`update seo_audit_runs r set changes = $2::jsonb ${unsteady}
    where r.id = $1 and r.changes is null`,
    [runId, JSON.stringify({ ...changes, evaluatedAt: new Date().toISOString() })]);
  return changes.state;
}

/** The keys among `detected` this workspace last recorded as no longer
 *  detected, on a crawl that started before `before`. */
async function lastSaidGone(pool, ws, before, detected) {
  const gone = new Set();
  for (let i = 0; i < detected.length; i += 1000) {
    const chunk = detected.slice(i, i + 1000);
    const { rows } = await pool.query(
      `select distinct on (a.issue_id, a.url) a.issue_id, a.url, a.change
         from seo_change_alerts a join seo_audit_runs r on r.id = a.run_id
        where a.workspace_id = $1 and r.started_at < $2
          and (a.issue_id, a.url) in (select * from unnest($3::text[], $4::text[]))
        order by a.issue_id, a.url, r.started_at desc`,
      [ws, before, chunk.map((c) => c.issueId), chunk.map((c) => c.url)],
    );
    for (const row of rows) if (row.change === 'no_longer_detected') gone.add(`${row.issue_id}\n${row.url}`);
  }
  return gone;
}

/**
 * Compare one finished crawl with the previous full crawl of its site, and
 * write the answer. Returns the state written, or throws when the crawler
 * could not be read (the crawl then waits for the next pass).
 *
 * @param head { id, workspace_id, task_id, started_at, crawler }
 */
export async function compareCrawl(pool, env, head) {
  const { rows: bases } = await pool.query(
    `select r.id, r.task_id, r.summary -> 'crawler' as crawler from seo_audit_runs r
      where r.workspace_id = $1 and r.started_at < $2 and ${ALERTING}
      order by r.started_at desc limit 1`,
    [head.workspace_id, head.started_at],
  );
  const base = bases[0];
  if (!base) return record(pool, head.id, { state: 'no-baseline' });
  const notCompared = (code) => record(pool, head.id, { state: 'not-compared', code, baseRunId: base.id });

  const provenBase = provenBy(base.crawler);
  const provenHead = provenBy(head.crawler);
  if (!provenBase || !provenHead) return notCompared('unproven');

  const found = [];
  let typesNotCompared = [];
  let truncated = false;
  let after = null;
  let pages = 0;
  do {
    const answer = await spiderChanges(env, { ws: head.workspace_id, base: base.task_id, head: head.task_id, after });
    if (answer.status === 409) return notCompared(typeof answer.body?.code === 'string' ? answer.body.code : 'refused');
    if (answer.status === 404) return notCompared('gone');
    const body = answer.body;
    if (answer.status !== 200 || !Array.isArray(body?.changes)) {
      throw new Error(`the crawler answered ${answer.status} for the changes of ${head.task_id}`);
    }
    if (pages === 0 && Array.isArray(body.notCompared)) typesNotCompared = body.notCompared.filter((id) => typeof id === 'string');
    for (const c of body.changes) {
      const change = CHANGE_OF[c?.change];
      if (!change || typeof c.url !== 'string' || typeof c.issueId !== 'string') continue;
      if (!provenBase.has(c.issueId) || !provenHead.has(c.issueId)) continue;
      if (found.length >= MAX_ALERTS_PER_CRAWL) { truncated = true; break; }
      // CVL-444 S20: what made the change, when the crawler said (SPIDER_CHANGES_REPLAY); anything else is not stored.
      found.push({ url: c.url, issueId: c.issueId, change, cause: CAUSES.has(c.cause) ? c.cause : null });
    }
    after = typeof body.next === 'string' && body.next !== '' ? body.next : null;
    pages += 1;
    if (after && (truncated || pages >= MAX_DIFF_PAGES)) { truncated = true; break; }
  } while (after);

  const gone = await lastSaidGone(pool, head.workspace_id, head.started_at, found.filter((c) => c.change === 'detected'));
  for (const c of found) if (c.change === 'detected' && gone.has(`${c.issueId}\n${c.url}`)) c.change = 'detected_again';

  // ON CONFLICT: a pass that wrote some rows and died before the answer is
  // re-run whole, and the rows it already wrote are the same rows.
  for (let i = 0; i < found.length; i += 500) {
    const chunk = found.slice(i, i + 500);
    await pool.query(
      `insert into seo_change_alerts (workspace_id, run_id, base_run_id, url, issue_id, change, cause)
       select $1, $2, $3, t.url, t.issue_id, t.change, t.cause
         from unnest($4::text[], $5::text[], $6::text[], $7::text[]) as t(url, issue_id, change, cause)
       on conflict (run_id, url, issue_id) do nothing`,
      [head.workspace_id, head.id, base.id, chunk.map((c) => c.url), chunk.map((c) => c.issueId), chunk.map((c) => c.change), chunk.map((c) => c.cause)],
    );
  }
  const count = (k) => found.filter((c) => c.change === k).length;
  return record(pool, head.id, {
    state: 'compared',
    baseRunId: base.id,
    counts: { detected: count('detected'), detectedAgain: count('detected_again'), noLongerDetected: count('no_longer_detected') },
    notCompared: typesNotCompared,
    truncated,
  });
}

/**
 * THE ROOM'S READ: the newest finished crawl of the site (the crawl the room
 * shows, screens/audit/run-shown.js auditRunShown), its answer, the crawl it was compared
 * with, and its alerts grouped by change and finding type — a count and the
 * first five addresses each, so the read stays small however many pages
 * moved. A subquery of SEO_AUDIT_SQL (seo-sql.mjs), `$1` the workspace. No
 * backticks: it is spliced into a template literal.
 */
export const CHANGES_SQL = `(
    select json_build_object(
      'runId', r.id, 'startedAt', r.started_at, 'answer', r.changes, 'crawler', r.summary -> 'crawler',
      'base', (select json_build_object('id', b.id, 'startedAt', b.started_at)
                 from seo_audit_runs b where b.workspace_id = $1 and b.id::text = r.changes ->> 'baseRunId'),
      'groups', (select coalesce(json_agg(json_build_object('change', g.change, 'issueId', g.issue_id,
                    'pages', g.n, 'urls', g.urls,
                    'ownPages', g.own_n, 'ownUrls', g.own_urls, 'checker', g.checker_n, 'unverified', g.unverified_n)
                    order by g.change, g.issue_id), '[]'::json)
                   from (select a.change, a.issue_id, count(*)::int as n, (array_agg(a.url order by a.url))[1:5] as urls,
                                -- the page's own changes (or an alert from before the crawler said), and ours.
                                count(*) filter (where a.cause is null or a.cause = 'site')::int as own_n,
                                (array_agg(a.url order by a.url) filter (where a.cause is null or a.cause = 'site'))[1:5] as own_urls,
                                count(*) filter (where a.cause = 'checker')::int as checker_n,
                                count(*) filter (where a.cause = 'unverified')::int as unverified_n
                           from seo_change_alerts a where a.run_id = r.id group by a.change, a.issue_id) g))
      from seo_audit_runs r
     where r.workspace_id = $1 and r.status = 'done' and r.source <> 'list'
     order by r.started_at desc limit 1)`;

/**
 * One pass: every finished crawl waiting to be compared, oldest first, at most
 * RUNS_PER_PASS. Returns what it did, for the job_runs marker.
 */
export async function comparePending(pool, env, { log } = {}) {
  const out = { pending: 0, compared: 0, notCompared: 0, noBaseline: 0, failed: 0, skipped: null };
  if (!hasSpiderCredentials(env)) { out.skipped = 'the crawler is not configured'; return out; }
  const { rows } = await pool.query(
    `select r.id, r.workspace_id, r.task_id, r.started_at, r.summary -> 'crawler' as crawler
       from seo_audit_runs r
      where r.changes is null and ${ALERTING}
        and r.finished_at > now() - make_interval(days => $1)
        and not exists (
          select 1 from seo_audit_runs o
           where o.workspace_id = r.workspace_id and o.changes is null and o.started_at < r.started_at
             and o.provider = 'spider' and o.status = 'done' and o.task_id is not null and o.source = 'app'
             and coalesce(jsonb_typeof(o.summary -> 'login'), 'null') = 'null'
             and o.finished_at > now() - make_interval(days => $1))
      order by r.started_at asc
      limit $2`,
    [CHANGES_WITHIN_DAYS, RUNS_PER_PASS],
  );
  out.pending = rows.length;
  for (const head of rows) {
    try {
      const state = await compareCrawl(pool, env, head);
      if (state === 'compared') out.compared += 1;
      else if (state === 'not-compared') out.notCompared += 1;
      else out.noBaseline += 1;
    } catch (error) {
      out.failed += 1;
      log?.(`seo-change-alerts: crawl ${head.task_id} not compared this pass: ${String(error?.message ?? error).slice(0, 200)}`);
    }
  }
  return out;
}
