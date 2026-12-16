// THE SHARED REPORT'S DATA (SEO-1 story 30) — one crawl, cut down to exactly
// what its report renders, and nothing the reader of a link should not have.
//
// A share link (`/r/<token>`) and the PDF printed from it carry the room's
// audit of ONE crawl: S21's score card, S22's issue cards and the "Not
// assessed on this crawl" list, rendered by the room's own components
// (src/dashboard/seo/SeoReport.jsx). This file decides what of the stored run
// travels to that page. It computes nothing and words nothing: every value it
// keeps is the crawler's, as `seo_audit_runs` holds it, and the test renders
// the report from this and from the whole stored run and holds the two to the
// same bytes (tests/seo-share.test.ts).
//
// ONE FUNCTION FOR BOTH DOORS. The public route (seo-share.mjs, behind
// staging/api/seo-report/[token].mjs) runs it on the server before a stranger sees a
// byte, and the owner's own report page (SeoReportPage.jsx, reading the room's
// /seo/audit) runs it in the browser — so the PDF an owner prints from the room
// is the report a link opens, never a second rendering of a second shape.
//
// WHAT IS KEPT, BY NAME (an allowlist, so a field the crawler adds tomorrow
// stays home until somebody decides it should travel):
//
//   score     of the crawler's score, only what the score card and the
//             not-assessed list read: the strings it wrote (`display`,
//             `*Display`), states, the check lists and their reasons, the
//             fix-first flags, the published formula. Never the ledger, the
//             raw shares or the basis: see "SEARCH CONSOLE" below.
//   crawler   the build verdict: the second gate on every finding.
//   issues    the findings, each with only what nativeFindings() reads. A type
//             the crawl's own build did not prove is dropped here, before it
//             leaves the server, and only COUNTED (`unproven`): the report says
//             how many findings it does not show, as the room does, without
//             naming them. The copy table's gate runs again in the page.
//   templates the layout rollup, as templateRollup() reads it — the card's
//             "which layout" sentence. The example addresses stay home.
//   run       the start address only: the report's title, and the card's test
//             for a finding about the crawl root. Never the run's config.
//   counts    `documents`, `truncated` and the login's outcome (`login.state`,
//             `login.reason`): the room's notes that what is shown is part of
//             the site — a crawl larger than is stored, a login the site ended
//             part-way (audit-native.js loginOutcome) — travel with it.
//   rows      only the pages a finding lists, and of each only the fields an
//             issue card quotes — the union of every value reader's `reads`
//             (issue-values.js), the address and its layout id. A row's
//             response headers, links, timings and errors never travel: for a
//             logged-in crawl the headers can carry a session cookie.
//
// WHAT IS NEVER KEPT: any other crawl (there is no `previous`, no `runs`, so
// no before/after figure can be built from what a link carries — Q18),
// anything about the workspace (its id, name, site record, members), the cost,
// and `summary.google`.
//
// SEARCH CONSOLE, DECIDED (S30). No Search Console figure travels by default.
// `summary.google` — clicks, impressions, URL Inspection answers, the
// orphans-with-traffic list — never leaves, and no part of the report renders
// it. THE SCORE IS THE ONE PLACE CLICKS CAN REACH: when Search Console is
// connected, the facts job re-scores the crawl with each page's share of the
// site's clicks as half its importance (`importance: 'crawl+gsc'`), so every
// number on that score card is partly derived from them. Such a score travels
// only when the OWNER INCLUDED it when making the link — a box on the share
// card, recorded on the link's row (0204 `includes_click_weighted_score`) —
// and the public read refuses a click-weighted score the link was not made
// with (seo-share.mjs). Even then only what the card displays travels, never
// the ledger's raw shares, from which a page's click share could be worked
// back.

import { VALUE_READERS } from './src/dashboard/seo/issue-values.js';
import { trueIssues } from './seo-audit-noise.mjs';

/** The payload's own version, so a page can refuse a shape it does not know. */
export const REPORT_CONTRACT = 'seo-report-1';

/**
 * THE SECTIONS A REPORT CAN CARRY, in the order it shows them (wave 3, unit D):
 * the score card, what the crawl found, and the checks it could not run. A
 * template (migration 0228) keeps some of them; the rest do not travel at all.
 */
export const REPORT_SECTIONS = Object.freeze(['score', 'findings', 'not-assessed']);

/** A stored or asked-for list, cleaned to known keys in report order. No list
 *  at all is the whole report — every link made before templates. */
export function reportSections(list) {
  if (!Array.isArray(list)) return [...REPORT_SECTIONS];
  return REPORT_SECTIONS.filter((key) => list.includes(key));
}

/** How long after a room crawl the facts job may still re-score it:
 *  seo-google-facts.mjs ASSESS_WITHIN_DAYS, restated so neither the public
 *  route nor the report page loads the facts job (the test holds the two
 *  equal). A link and the owner's PDF both wait for a final score. */
export const FACTS_SETTLE_DAYS = 3;

/**
 * WHETHER THE FACTS JOB MAY STILL RE-SCORE A CRAWL — its own selection
 * (seo-google-facts.mjs deliverPending): a room crawl whose facts are not
 * delivered, either still inside the window or with a stored payload the job
 * keeps retrying however old. ONE SQL expression, read by a link's create
 * (seo-share.mjs) and by the room's audit read (seo-sql.mjs `factsPending`),
 * so the owner's PDF and a link never disagree about whether a score is final.
 * `p` is the table prefix ('' or 'r.').
 */
export const FACTS_PENDING_SQL = (p = '') =>
  `(${p}provider = 'spider' and ${p}source = 'app' and ${p}google_facts_at is null
    and (${p}google_facts is not null or ${p}finished_at > now() - interval '${FACTS_SETTLE_DAYS} days'))`;

/** Every row field an issue card can quote: `checks.<key>` is one check value. */
const READS = [...new Set(Object.values(VALUE_READERS).flatMap((reader) => reader.reads))];
const ROW_FIELDS = ['url', 'templateId', ...READS.filter((f) => !f.startsWith('checks.'))];
const CHECK_KEYS = READS.filter((f) => f.startsWith('checks.')).map((f) => f.slice('checks.'.length));

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** The addresses a finding lists, in the two shapes the card reads. */
function samplesOf(samples) {
  return (Array.isArray(samples) ? samples : [])
    .map((s) => (typeof s === 'string' ? s : typeof s?.url === 'string' ? { url: s.url } : null))
    .filter(Boolean);
}

const urlOf = (s) => (typeof s === 'string' ? s : s.url);

/**
 * CVL-463 item 27 (#1482): WHAT SITE AUDIT'S COUNTS LEAVE OUT, as the owner decided it. `onPurpose`: finding ids marked
 * on purpose (0333), which Site audit lists apart and never counts. `leftOut`: per finding, the pages its count leaves
 * out (marked Not a problem, 0459, and a noindex where it belongs), exactly as GET /seo/audit/issue-types counted them
 * (issueTypesFor): never worked out here from the samples, which are a subset and outlive a mark's crawl.
 * @typedef {{ onPurpose?: string[], leftOut?: Record<string, { count: number, urls: string[] }> }} AuditDecisions
 */
export const NO_DECISIONS = Object.freeze({ onPurpose: [], leftOut: {} });

/**
 * An issue-types answer's `expected` per finding (pages marked Not a problem, noindex where it belongs), summed: what
 * every surface subtracts, so its counts are Site audit's.
 * @param {any[] | null | undefined} typed
 * @returns {Record<string, { count: number, urls: string[] }>}
 */
export function leftOutOf(typed) {
  /** @type {Record<string, { count: number, urls: string[] }>} */
  const out = {};
  for (const t of Array.isArray(typed) ? typed : []) {
    const expected = Array.isArray(t?.expected) ? t.expected : [];
    const count = expected.reduce((/** @type {number} */ n, /** @type {any} */ e) => n + (Number(e?.count) || 0), 0);
    if (count > 0) out[String(t.issueId)] = { count, urls: expected.flatMap((/** @type {any} */ e) => (Array.isArray(e?.urls) ? e.urls.map(String) : [])) };
  }
  return out;
}

/**
 * The report's findings with the owner's decisions applied (Site audit's counts): a finding on purpose is not listed; a
 * finding's count drops by the pages left out, and so do its samples; a page finding left with none is not listed.
 * @param {any[]} issues
 * @param {AuditDecisions} decisions
 * @returns {any[]}
 */
export function withDecisions(issues, decisions = NO_DECISIONS) {
  const onPurpose = new Set(decisions.onPurpose ?? []);
  const leftOut = decisions.leftOut ?? {};
  return issues.flatMap((issue) => {
    if (onPurpose.has(issue.issueId)) return [];
    const left = leftOut[issue.issueId];
    if (!left || !(left.count > 0)) return [issue];
    const before = Math.max(0, Number(issue.pageCount) || 0);
    const pageCount = Math.max(0, before - left.count);
    if ((issue.scope ?? 'page') === 'page' && before > 0 && pageCount === 0) return [];
    const gone = new Set(left.urls);
    return [{
      ...issue,
      pageCount,
      // The share of pages, for the pages still counted.
      affectedPercent: typeof issue.affectedPercent === 'number' && before > 0 ? issue.affectedPercent * (pageCount / before) : issue.affectedPercent,
      samples: issue.samples.filter((/** @type {any} */ x) => !gone.has(urlOf(x))),
    }];
  });
}

/** One finding, with what nativeFindings() and the card read and no more.
 *  @param {any} issue
 *  @returns {Record<string, any>} */
function issueOf(issue) {
  /** @type {Record<string, any>} */
  const out = {
    issueId: String(issue?.issueId ?? issue?.id ?? ''),
    severity: issue?.severity,
    pageCount: issue?.pageCount,
    affectedPercent: issue?.affectedPercent ?? null,
    samples: samplesOf(issue?.samples),
    scope: issue?.scope,
  };
  if (typeof issue?.subject === 'string') out.subject = issue.subject;
  // CVL-444 S22: the crawler's "not yet proven" mark on a warning that used to be critical.
  if (issue?.proof === 'not-yet-proven') out.proof = 'not-yet-proven';
  // The crawler's own value behind the finding, keyed by a listed address or
  // by the finding's subject (S22 part 2, open as cvl #343). Only for the keys
  // the card lists, and only text: a value kept for an address the card does
  // not list stays home with the rest of the crawl.
  if (isObject(issue?.evidence)) {
    const keys = new Set([...out.samples.map(urlOf), ...(out.subject ? [out.subject] : [])]);
    out.evidence = Object.fromEntries(Object.entries(issue.evidence)
      .filter(([key, value]) => keys.has(key) && typeof value === 'string'));
  }
  return out;
}

/** The named keys an object has, and no others. */
function pick(obj, keys) {
  if (!isObject(obj)) return obj ?? null;
  return Object.fromEntries(keys.filter((k) => own(obj, k)).map((k) => [k, obj[k]]));
}

/** What scoreView() and notAssessed() read of the crawler's score, and no more
 *  (src/dashboard/seo/score-view.js, not-assessed.js, issue-card.js proofOf).
 *  @param {any} score */
function scoreOf(score) {
  if (!isObject(score)) return null;
  /** @type {Record<string, any>} */
  const out = pick(score, ['formula', 'catalogue', 'importance', 'published']);
  out.overall = pick(score.overall, ['display', 'state', 'pillarsInOverall', 'capped']);
  if (isObject(score.pillars)) {
    out.pillars = Object.fromEntries(Object.entries(score.pillars).map(([code, p]) => [code, {
      ...pick(p, ['state', 'display', 'floored', 'deductionsDisplay']),
      checks: pick(p?.checks, ['ran', 'total', 'unverified', 'notRun', 'notRunReasons']),
    }]));
  }
  if (Array.isArray(score.fixFirst)) {
    out.fixFirst = score.fixFirst.map((line) => ({
      ...pick(line, ['issueId', 'pillar', 'pointsDisplay', 'pillarPointsDisplay', 'deductionDisplay',
        'pagesAffected', 'pagesMeasured', 'siteLevel', 'template', 'indicative', 'unconfirmed']),
      // The card reads only whether these are above zero (is it in the overall;
      // is its pillar at 0): that, not the weighted float, is what travels.
      points: Number(line?.points) > 0 ? 1 : 0,
      pillarPoints: Number(line?.pillarPoints) > 0 ? 1 : 0,
      recheck: isObject(line?.recheck) ? pick(line.recheck, ['reason']) : null,
    }));
  }
  return out;
}

/** WITHOUT THE SCORE, what the not-assessed list reads and no more: each
 *  pillar's state, its check lists, and its own words only where it has no
 *  score (not-assessed.js). No overall, no pillar figure, no fix-first line —
 *  the values a click weighting can reach. */
function checksOf(score) {
  if (!isObject(score) || !isObject(score.pillars)) return null;
  return {
    pillars: Object.fromEntries(Object.entries(score.pillars).map(([code, p]) => [code, {
      state: p?.state,
      ...(p?.state === 'not-assessed' ? pick(p, ['display']) : {}),
      checks: pick(p?.checks, ['ran', 'total', 'unverified', 'notRun', 'notRunReasons']),
    }])),
  };
}

/** The layout rollup as templateRollup() reads it. A layout the crawler
 *  declined to judge keeps its null, which is what "declined" is. */
function templatesOf(templates, proven) {
  if (!isObject(templates) || !Array.isArray(templates.list)) return null;
  return {
    minPages: templates.minPages ?? null,
    share: templates.share ?? null,
    list: templates.list.map((t) => ({
      id: t?.id,
      urlPattern: t?.urlPattern,
      pages: t?.pages,
      templateIssues: Array.isArray(t?.templateIssues)
        ? t.templateIssues
          .filter((i) => proven(String(i?.issueId ?? '')))
          .map((i) => ({ issueId: i?.issueId, pages: i?.pages }))
        : null,
    })),
  };
}

/** A page, with only the fields a card quotes.
 *  @param {any} row
 *  @returns {Record<string, any>} */
function rowOf(row) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const field of ROW_FIELDS) if (own(row, field)) out[field] = row[field];
  if (isObject(row.checks)) {
    const checks = {};
    for (const key of CHECK_KEYS) if (own(row.checks, key)) checks[key] = row.checks[key];
    out.checks = checks;
  }
  return out;
}

/**
 * The report of one crawl, from its stored `summary` and `pages` (the native
 * contract's rows) and the time it finished.
 *
 * @param {any} summary  seo_audit_runs.summary of a native crawl
 * @param {any} pages    seo_audit_runs.pages
 * @param {string | null} crawledAt  when the crawl finished, ISO
 * @param {string[] | null} [sections]  the link's sections (0228); none is the whole report
 * @param {AuditDecisions} [decisions]  CVL-463 item 27: the owner's marks, as Site audit counts them
 */
export function projectReport(summary, pages, crawledAt, sections = null, decisions = NO_DECISIONS) {
  const keep = reportSections(sections);
  const findings = keep.includes('findings');
  const crawler = isObject(summary?.crawler) ? summary.crawler : null;
  // THE BUILD'S OWN GATE, here, so an unproven finding never leaves the server.
  // A crawl stored before builds carried a verdict has none, and the copy
  // table alone decides in the page — exactly as in the room.
  const verified = Array.isArray(crawler?.verifiedTypes) ? new Set(crawler.verifiedTypes) : null;
  const proven = (id) => id !== '' && (verified === null || verified.has(id));
  // CVL-388 S3: the room's own list (noise off, bot-walled outside links not broken) before anything travels.
  // CVL-463 item 27: then the owner's own decisions (on purpose, pages marked Not a problem, noindex where it belongs).
  const all = withDecisions(/** @type {any} */ (trueIssues(Array.isArray(summary?.issues) ? summary.issues : [], summary?.run?.startUrl)).map(issueOf).filter((/** @type {any} */ i) => i.issueId !== ''), decisions);
  const issues = all.filter((i) => proven(i.issueId));
  const listed = new Set(issues.flatMap((i) => i.samples.map(urlOf)));
  const rows = (Array.isArray(pages) ? pages : [])
    .filter((row) => isObject(row) && typeof row.url === 'string' && listed.has(row.url))
    .map(rowOf);
  // A SECTION LEFT OUT DOES NOT TRAVEL: no score without 'score' (the
  // not-assessed list alone gets checksOf), no finding, layout or page without
  // 'findings'.
  const score = keep.includes('score') ? scoreOf(summary?.score)
    : keep.includes('not-assessed') ? checksOf(summary?.score) : null;
  return {
    contract: REPORT_CONTRACT,
    crawledAt: typeof crawledAt === 'string' ? crawledAt : null,
    sections: keep,
    summary: {
      contract: summary?.contract ?? null,
      run: { startUrl: typeof summary?.run?.startUrl === 'string' ? summary.run.startUrl : null },
      score,
      crawler,
      issues: findings ? issues : [],
      unproven: findings ? all.length - issues.length : 0,
      templates: findings ? templatesOf(summary?.templates, proven) : null,
      documents: summary?.documents ?? null,
      truncated: summary?.truncated === true,
      login: isObject(summary?.login) ? pick(summary.login, ['state', 'reason']) : null,
    },
    rows: findings ? rows : [],
  };
}
