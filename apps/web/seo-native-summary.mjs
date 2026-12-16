// THE STORED SHAPE OF ONE CRAWL (`native-1`), moved whole out of seo-audit-poll.mjs (CVL-616) so the crawl API's
// jobs keep the same shape the room keeps: the audit poll stores it on seo_audit_runs, and a crawl_jobs run (SEO
// reports, competitor audits, cvl_crawl_start) on crawl_jobs.summary when it turns done (storeCrawlSummary below,
// called by seo-competitor-audit.mjs refresh() and packages/db/src/crawl-jobs.ts refreshCrawlJob). Pure: no request.

import { linkGraphOf, scoreOf, templatesOf } from './seo-spider-client.mjs';
import { duplicateFixesOf, paceOf, unchangedOf } from './seo-run-facts.mjs';

/**
 * THE STORED SHAPE OF A NATIVE CRAWL (S7), and the marker that says so.
 *
 * `contract: 'native-1'` is how a reader tells this blob from the four
 * DataForSEO-shaped runs still on disk and from every spider run stored before
 * this change. Those keep opening, unmapped, as history: nothing rewrites
 * them, because a blob rewritten into a vocabulary its numbers were never read
 * in is a claim nobody measured.
 *
 * What is kept is what the room renders: the run, both counts — rows and
 * documents are different numbers and a redirect-heavy site has far more of
 * the first — the crawler's own findings, with its issue ids and its
 * severities, and (S37) the LINK GRAPH.
 *
 * THE REST OF THE ANALYSIS BLOB IS STILL DROPPED. /status re-sends the whole
 * thing on every poll and the room reads none of the rest. The four fields
 * below are taken by name rather than by spreading the blob, so what this
 * app stores stays a list somebody chose.
 *
 * `inlinks` and `pagerank` arrive as plain objects: the crawler's own route
 * converts its Maps on the way out, which is why they are readable here at
 * all — `JSON.stringify` turns a Map into `{}`.
 */
export function nativeSummary(status) {
  const analysis = status?.analysis ?? null;
  return {
    contract: 'native-1',
    run: status?.run ?? null,
    // CVL-872 S6 — the crawler's word that fetching stopped at config.maxSeconds (CVL-625). Null before it said.
    timeLimited: typeof status?.timeLimited === 'boolean' ? status.timeLimited : null,
    documents: status?.documents ?? null,
    rows: status?.rowsStored ?? status?.pageCount ?? null,
    issues: Array.isArray(status?.issues) ? status.issues : [],
    // S37 — how many pages link to each page, the crawler's score over the
    // internal graph, what nothing links to, and whether that last claim is
    // supportable on this crawl. Null when the crawl has no analysis yet,
    // which is not the same as a site with no links.
    links: linkGraphOf(analysis),
    // S18 — the pages grouped by layout, and the findings that are each
    // layout's own. Null for a crawler that predates templates.
    templates: templatesOf(analysis),
    // S10 — WHICH CRAWLER BUILD PRODUCED THIS, AND WHAT IT PROVED.
    //
    // Taken by name like the four above. It is what the room's second gate
    // reads: the copy table says our WORDING was reviewed, and this says the
    // CHECK was proven by the build that ran this crawl. A wording signed off
    // in August cannot notice a check that regressed in October, and the
    // crawler is a different repository on a different deploy cadence.
    //
    // STORED WITH THE CRAWL, not read live, and that is the point: the verdict
    // has to be the one that was true when these findings were produced. A
    // crawl from before S10 has none, and the gate reads absence as "this
    // crawl did not say" rather than as "nothing is verified".
    crawler: status?.crawler ?? null,
    // S28 — HOW A LOGGED-IN CRAWL'S LOGIN WENT, by name like the rest: the
    // kind, 'ok' | 'failed' | 'expired', and the crawler's sentence of why.
    // Null on a crawl with no login. What the room reads to say "Not
    // assessed: login failed" instead of "nothing was found".
    login: loginOutcomeOf(analysis),
    // CRAWLER A2 — pages a bot wall or a rate limit answered instead of the
    // site, by name like the login: { botProtection, rateLimit }, two counts
    // and nothing else. Null on a crawl from before the count. What the room
    // reads to say "Not assessed" instead of counting them as broken.
    notAssessed: notAssessedOf(analysis),
    // CRAWLER S21 — THE SCORE, the crawler's object kept whole by name: the
    // overall with its weakest pillar, the four pillars, the fix-first list in
    // points. Null until the crawl is done, and for a crawler from before the
    // score — "not scored", never a number this app made up.
    score: scoreOf(status),
    // CVL-461 S43 — the pace the crawler read the site at, by name: { mode, verifiedOwner }. Null before S43.
    pace: paceOf(analysis),
    // CVL-461 S45 — pages the re-crawl found unchanged since the last scan (the crawler's 304s). Null before S45 or off.
    unchanged: unchangedOf(analysis),
    // CVL-461 S32 — the crawler's duplicate groups as fixes (one page at several addresses). Null before S32 or off.
    duplicates: duplicateFixesOf(status),
  };
}

/** CRAWLER A2 — the two not-assessed counts, or null. Never the health block. */
export function notAssessedOf(analysis) {
  const na = analysis?.crawlHealth?.notAssessedRows;
  if (!na || typeof na !== 'object') return null;
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  const botProtection = n(na.botProtection);
  const rateLimit = n(na.rateLimit);
  return botProtection === null || rateLimit === null ? null : { botProtection, rateLimit };
}

/** The crawler's login outcome, three strings and nothing else — never a
 *  copy of whatever else the health block carries. */
function loginOutcomeOf(analysis) {
  const login = analysis?.crawlHealth?.login;
  if (!login || typeof login !== 'object') return null;
  const { kind, state, reason } = login;
  if (!['basic', 'form'].includes(kind) || !['ok', 'failed', 'expired'].includes(state)) return null;
  return { kind, state, reason: typeof reason === 'string' ? reason : null };
}

/** CVL-616: a crawl_jobs run's findings, written once (a second writer finds it stored and changes nothing). */
export const STORE_CRAWL_SUMMARY_SQL = `update public.crawl_jobs set summary = $3::jsonb, summary_at = now()
  where id = $1 and workspace_id = $2 and summary is null`;

/**
 * CVL-616 (review #1795): what a crawl_jobs run keeps is the room's native-1 shape WITHOUT its link graph. `links`
 * (inlinks, pagerank, orphans) was 12.7 MB of the largest stored 500-page crawl on prod (seo_audit_runs, 13.0 MB in
 * all; 12 of 107 over 1 MB), over a serverless answer's 4.5 MB, and no report reads it.
 */
export const crawlJobSummary = (status) => ({ ...nativeSummary(status), links: null });

// jsonb refuses \u0000 (a NUL in a crawled title or snippet): dropped from the text before it is stored.
// ponytail: a literal backslash followed by "u0000" in crawled text loses those 6 characters too; jsonb never sees one.
const jsonText = (summary) => JSON.stringify(summary).replace(/\\u0000/g, '');

/**
 * CVL-616: store a done crawl_jobs run's findings from the crawler's /api/crawl/status answer (the caller made that
 * call: its failure is the crawler's, and the caller says so). `query` is either side's driver (a pg pool or a
 * PgDriver: both take (sql, params)). A failed WRITE is ours: logged with the job, never thrown, and the summary is
 * returned so this read still answers from what the crawler sent (the next open tries the write again).
 */
export async function storeCrawlSummary(query, ws, jobId, status) {
  const summary = crawlJobSummary(status);
  try {
    await query(STORE_CRAWL_SUMMARY_SQL, [jobId, ws, jsonText(summary)]);
  } catch (error) {
    console.error(`crawl_jobs ${jobId}: storing the findings failed: ${error?.message ?? error}`);
  }
  return summary;
}
