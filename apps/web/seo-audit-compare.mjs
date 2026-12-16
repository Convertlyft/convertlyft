// S23 — COMPARE TWO CRAWLS OF THE SAME SITE, in the room's expert layer.
//
// WHAT A COMPARE MAY SAY (epic bar 4, Q18). Each crawl's own dated values side
// by side — the pages each finding was on, the score, the pages read — and,
// per finding, WHICH pages it left or reached between the two. Never a
// difference computed between two numbers, never a percentage change, never
// a word that credits a change to a fix. So this door sends each crawl's own
// figures as they were stored, and the page lists as the crawler answers
// them; the room prints them beside each other and subtracts nothing.
//
// TWO QUESTIONS, ONE DOOR: GET /seo/audit/compare?ws=&run=&against=
//   - without `issue`: may these two be compared, and each one's own figures.
//     The crawler is asked `pair=1` first — it alone knows how each crawl
//     keyed its URLs (S6), and two crawls keyed differently are refused with
//     its 409, which the room says in its own words and the crawler's;
//   - with `issue` and `change` (gone | new): ONE PAGE of the pages that
//     finding left or reached, under S27's rule, paged ON THE CRAWLER
// [removed when published: a note that named a real site or a private business detail]
//     at most 500 rows and a cursor, never the whole site in this process.
//
// WHICH CRAWL IS "EARLIER" is decided here, by when each started, not by
// which parameter named it: "no longer detected on the <date> crawl" has to
// be said about the later one, whichever way round the caller asked.
//
// REFUSED BEFORE THE CRAWLER IS ASKED, each with a sentence, because each is
// a comparison that would print something that did not happen to the site:
//   - a run that is not this workspace's (404, the same as one that does not
//     exist);
//   - a run that is not a finished crawl by our crawler under its own
//     contract — the provider it replaced named the same defects differently;
//   - a list crawl, which opened only the addresses on its list;
//   - two crawls of different sites.
//
// WHAT IT DOES NOT DECIDE: whether a finding TYPE may be shown. That is the
// room's gate (copy table and each crawl's own build verdict, both crawls),
// and the room asks this door only about types that pass it in both.

import { SpiderError, hasSpiderCredentials, rowQuery, spiderCompare } from './seo-spider-client.mjs';
import { listCrawlSize } from './seo-url-list.mjs';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHANGES = new Set(['gone', 'new']);

/** The room's words for the crawler's S6 refusal. Its own sentence rides along. */
export const URL_IDENTITY_REASON =
  'These two crawls are not compared: the crawler changed how it tells one address from another between them, '
  + 'so a page whose address is written differently would look gone from one crawl and new in the other.';

/** The host a crawl started on, `www.` folded: the same site either way. */
function siteOf(summary) {
  try {
    return new URL(String(summary?.run?.startUrl ?? '')).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** Why this stored run cannot be compared at all, or null. */
function unfit(run) {
  if (run.provider !== 'spider' || run.summary?.contract !== 'native-1' || !run.task_id) {
    return 'One of these crawls was made by the crawler this room used before, which named the same problems differently, so the two are not compared.';
  }
  if (run.status !== 'done') return 'One of these crawls has not finished, so there is nothing settled to compare yet.';
  if (listCrawlSize(run.summary) != null) {
    return 'One of these is a list crawl: it opened only the addresses on its list, so it is not compared with a crawl of the site.';
  }
  return null;
}

/** One crawl's own figures, as stored: nothing derived, nothing subtracted. */
function ownFigures(run) {
  const s = run.summary ?? {};
  const pillars = s.score?.pillars && typeof s.score.pillars === 'object' ? Object.values(s.score.pillars) : [];
  return {
    id: run.id,
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    documents: s.documents ?? null,
    rows: s.rowsStored ?? s.rows ?? null,
    issues: (Array.isArray(s.issues) ? s.issues : [])
      .filter((i) => i?.scope !== 'run' && typeof (i?.issueId ?? i?.id) === 'string')
      .map((i) => ({
        issueId: String(i.issueId ?? i.id),
        pageCount: Number.isFinite(Number(i.pageCount)) ? Number(i.pageCount) : null,
        severity: i.severity ?? null,
        category: i.category ?? null,
      })),
    crawler: s.crawler ?? null,
    score: s.score
      ? {
        display: s.score.overall?.display ?? null,
        basis: s.score.basis ?? null,
        // The checks the crawl did NOT run, per pillar: a finding missing from
        // a crawl is "none found" only where its check ran.
        notRun: [...new Set(pillars.flatMap((p) => (Array.isArray(p?.checks?.notRun) ? p.checks.notRun : [])))],
      }
      : null,
  };
}

/**
 * GET /seo/audit/compare?ws=&run=<seo_audit_runs.id>&against=<seo_audit_runs.id>[&issue=&change=gone|new&limit=&after=]
 *
 * -> { earlier, later, comparable: true }                       (no issue)
 * -> { earlier, later, issue, change, limit, total, next, rows } (one page of one finding's changes)
 *
 * 404 for a run that is not this workspace's; 409 { error: 'not_comparable', reason, crawler? } for a pair that may
 * not be compared; 400 for a parameter that does not fit; 502 when the crawler does not answer.
 */
export function createAuditCompareRoute({ pool, env }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };

  return async function handleAuditCompare(res, ws, params) {
    const runId = params.get('run') ?? '';
    const againstId = params.get('against') ?? '';
    if (!UUID_RE.test(runId) || !UUID_RE.test(againstId) || runId === againstId) return json(res, 400, { error: 'bad_run' });
    const issue = params.get('issue');
    const change = params.get('change');
    const paged = issue !== null || change !== null;
    if (paged && !CHANGES.has(change)) return json(res, 400, { error: 'bad_query', field: 'change' });
    const asked = rowQuery({ get: (k) => (['issue', 'limit', 'after'].includes(k) ? params.get(k) : null) });
    if (asked.error) return json(res, 400, { error: 'bad_query', field: asked.error });
    if (paged && issue === null) return json(res, 400, { error: 'bad_query', field: 'issue' });

    const { rows } = await pool.query(
      `select id, task_id, provider, status, summary, started_at, finished_at
         from seo_audit_runs where workspace_id = $1 and id = any($2::uuid[])`,
      [ws, [runId, againstId]],
    );
    if (rows.length !== 2) return json(res, 404, { error: 'not_found' });
    const [earlier, later] = [...rows].sort((a, b) => new Date(a.started_at) - new Date(b.started_at));
    const why = unfit(earlier) ?? unfit(later)
      ?? (siteOf(earlier.summary) && siteOf(earlier.summary) === siteOf(later.summary)
        ? null
        : 'These two crawls started on different sites, so the two are not compared.');
    if (why) return json(res, 409, { error: 'not_comparable', reason: why });
    if (!hasSpiderCredentials(env)) {
      return json(res, 503, { error: 'not_configured', reason: 'The crawler is not configured here, so nothing was compared.' });
    }

    const query = new URLSearchParams({ runA: earlier.task_id, runB: later.task_id });
    if (paged) {
      for (const [k, v] of asked.query) query.set(k, v);
      query.set('change', change);
    } else {
      query.set('pair', '1');
    }
    const unanswered = () => json(res, 502, {
      error: 'crawler_unavailable',
      reason: 'The crawler did not answer just now, so nothing was compared. Nothing about the site was concluded from that.',
    });
    let answer;
    try {
      answer = await spiderCompare(env, { ws, query });
    } catch (error) {
      const status = error instanceof SpiderError ? error.status : null;
      if (status === 409) return json(res, 409, { error: 'not_comparable', reason: URL_IDENTITY_REASON, crawler: error.message });
      if (status === 404) {
        return json(res, 404, {
          error: 'not_on_crawler',
          reason: 'The crawler no longer keeps one of these crawls, so their pages cannot be compared.',
        });
      }
      if (status === 400) return json(res, 400, { error: 'bad_query', reason: error.message });
      return unanswered();
    }
    // A crawler older than S23 ignores `pair` and `issue` and sends the whole
    // diff: that is not an answer to this question, and never an empty list.
    if (paged ? !Array.isArray(answer?.rows) || !Number.isFinite(answer?.total) : answer?.comparable !== true) return unanswered();
    const pair = { earlier: ownFigures(earlier), later: ownFigures(later) };
    if (!paged) return json(res, 200, { ...pair, comparable: true });
    return json(res, 200, {
      ...pair,
      issue: answer.issue ?? issue,
      change: answer.change ?? change,
      limit: answer.limit ?? null,
      total: answer.total,
      next: answer.next ?? null,
      rows: answer.rows,
    });
  };
}
