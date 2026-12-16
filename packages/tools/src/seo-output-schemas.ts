import { anyArr, anyObj, arr, bool, evidence, int, limitNote, obj, result, str, t, type ToolOutputSchema } from './output-schema-kit';
import { PAGE_TYPE_FIELD } from './page-type-tool-specs';

/**
 * The SEO and site readings as the 2026-10-10 MCP/API backlog reshaped them:
 * paged lists (`truncated`, `next_cursor`), compact findings with the fix text
 * served once per id, and snake_case keys. Spread into `CATALOGUE_OUTPUT_SCHEMAS`.
 * Built by `apps/mcp-server/lib/tools/{site,seo,crawl}.ts`.
 */

const paged = {
  truncated: { ...bool, description: 'True when more rows exist than this page holds.' },
  next_cursor: { ...t('string', 'null'), description: 'Pass as cursor for the next page; null on the last page.' },
};

/** One compact finding: the fix text is in `fix_catalog` (ask with fixes: true), once per id. */
export const compactIssue = obj(
  {
    id: str,
    severity: str,
    title: str,
    detail: { ...t('string', 'null'), description: 'What on this page tripped it, from the crawl’s own checks; null when the checks do not say.' },
  },
  ['id', 'severity', 'title', 'detail'],
);

/** CVL-463 #15: a finding this page carries that Site audit does not count, and why. */
export const notInAuditIssue = obj(
  {
    id: str,
    severity: str,
    title: str,
    detail: { ...t('string', 'null'), description: 'What on this page tripped it, from the crawl’s own checks; null when the checks do not say.' },
    why: { ...str, description: 'Why Site audit leaves it out: marked on purpose, this page marked not a problem, a noindex expected on this kind of page, not a ranking factor (or template-wide, or a known false positive), or an outside link only a bot wall answered.' },
  },
  ['id', 'severity', 'title', 'detail', 'why'],
);

/** One crawl's identity and closing figures (`seo-audit-view.ts` runMeta). */
const auditRun = (description: string) => ({
  ...obj(
    {
      id: t('string', 'null'), run_id: { ...t('string', 'null'), description: 'The spider run id: the run_id cvl_site_pages and cvl_page_content name.' },
      status: t('string', 'null'), provider: t('string', 'null'), source: t('string', 'null'),
      started_at: t('string', 'null'), finished_at: t('string', 'null'),
      pages_crawled: t('integer', 'null'), rows_stored: t('integer', 'null'), rows_on_crawler: bool, facts_pending: t('boolean', 'null'),
      score: { ...t('integer', 'number', 'string', 'null'), description: 'Deprecated (no health score): still sent; read the lanes and issues instead.' },
      score_value: { ...t('integer'), description: 'Deprecated with score: the same score as a whole number, as the crawler prints it; only on a run it scored.' },
      score_weakest: { ...t('string'), description: 'Deprecated with score: its weakest pillar and that pillar\'s score, e.g. "Reach 98"; only on a run it scored.' },
      scan_stats: {
        ...obj({ took_seconds: t('number', 'null'), pages: t('integer', 'null'), failure_reason: t('string', 'null') }, ['took_seconds', 'pages', 'failure_reason']),
        description: 'What the scan took (seconds, pages) and why it stopped, as the crawler measured them; only on runs that have them.',
      },
    },
    ['id', 'run_id', 'status', 'started_at', 'finished_at', 'pages_crawled', 'rows_stored', 'rows_on_crawler', 'score'],
  ),
  type: ['object', 'null'],
  description,
});

/** A page of room rows (`seo-shape.ts` roomPage). `next` repeats next_cursor for older clients. */
const roomRows = {
  rows: anyArr,
  ...paged,
  next: { ...t('string', 'null', 'array'), description: 'Older name for next_cursor. The door puts its next-step hints here instead (the skill to read first); read next_cursor.' },
};

/** The provider's estimates in a reading, named as modelled (`seo-shape.ts` estimates). */
export const ESTIMATES = {
  ...obj({ evidence: { type: 'string', enum: ['modelled'] }, fields: arr(str), owner: str, note: str }, ['evidence', 'fields', 'owner']),
  description: 'Which figures in this reading are the provider’s estimates (modelled), and whose.',
};

/** CVL-446 #24: how old the crawl a page read comes from; null with no date. */
const CRAWL_AGE = {
  ...obj({ as_of: str, days_old: int, sentence: str }, ['as_of', 'days_old', 'sentence']), ...t('object', 'null'),
  description: 'How old the crawl this read comes from: the day, whole days since, and a sentence; the live page may have changed since.',
};

/** CVL-399 item 14: how old the Search Console data in an answer is; null with none. */
export const SEARCH_CONSOLE_AGE = {
  ...obj({ through: str, days_old: int, sentence: str }, ['through', 'days_old', 'sentence']),
  type: ['object', 'null'],
  description: 'The last day the Search Console data covers (through, YYYY-MM-DD), whole UTC days since then (days_old), and a sentence saying both; null with no Search Console data.',
} as const;

export const SEO_OUTPUT_SCHEMAS: Readonly<Record<string, ToolOutputSchema>> = {
  // The stored SEO readings: one `json_build_object` each (`seo-sql.mjs`), so the
  // top-level keys are fixed; three add a page of room rows (`tools/seo.ts`).
  cvl_seo_rank: result(
    {
      evidence: evidence('indexed'), markets: anyArr, latestRunDate: t('string', 'null'), firstRunOn: t('string', 'null'),
      // CVL-446 #12: each row also names mappedPage, the page its search is mapped to (Keywords).
      // CVL-482 1.10: and rivalsCheckedTo, how deep the check that stored its rival positions read (absent when none were stored).
      // CVL-482 1.13: and monthly: true on a search two deep checks in a row missed, checked every 4 weeks until it shows up.
      demand: anyArr, positions: anyArr, historyMarket: t('string', 'null'), history: anyArr, ...roomRows,
      device: { ...t('string', 'null'), description: 'The device the rows were checked on.' },
      nothing_tracked: bool, note: str, suggested_next: anyObj,
      // CVL-388 S25 (R-S25-B02).
      depth: { ...t('integer', 'null'), description: 'How deep the market is checked (one depth, e.g. 100): not_seen means not in these first results.' },
      suggest_to_track: { ...anyArr, description: 'Search Console searches the site sits at 4–20 for and does not track, money pages first (at most 10); measured, all countries.' },
      search_console_window: { ...t('object', 'null'), description: 'The Search Console window suggest_to_track was read from (from, to); null with no pull.' },
      search_console_age: SEARCH_CONSOLE_AGE,
    },
    ['evidence', 'markets', 'latestRunDate', 'firstRunOn', 'demand', 'positions', 'historyMarket', 'history', 'rows', 'truncated', 'next_cursor'],
  ),
  cvl_seo_keywords: result(
    {
      evidence: evidence('indexed'), pulls: anyArr, pulls_note: str, latest: t('object', 'null'), discovery: anyArr, ...roomRows,
      market: t('integer', 'null'), tiles: t('object', 'null'), refreshedAt: t('string', 'null'),
      search_console: { type: 'string', enum: ['pulled', 'pending'], description: 'pending: no Search Console pull has landed, so its figures are null, not 0.' },
      search_console_age: SEARCH_CONSOLE_AGE,
      estimates: ESTIMATES,
    },
    ['evidence', 'pulls', 'latest', 'discovery', 'rows', 'truncated', 'next_cursor', 'search_console', 'estimates'],
  ),
  cvl_seo_competitors: result(
    {
      evidence: evidence('indexed'), competitors: anyArr, competitors_count: int, competitors_truncated: bool,
      sightings: anyArr, sightings_count: int, competitors_note: str, sightings_note: str, ...roomRows, rows_total: int,
      lane: t('string', 'null'), laneCounts: t('object', 'null'), basedOn: t('integer', 'null'), nothingFound: t('string', 'null'),
      refreshedAt: t('string', 'null'),
      // CVL-482 1.10 (owner Q4).
      scoredAt: { ...t('string', 'null'), description: 'When competitors were last scored in this market (the room\'s "scored" date); refreshedAt is when search volumes were last read.' },
      // CVL-482 1.4 (owner Q3, Q11).
      allowance: { ...t('object', 'null'), description: 'The account\'s one competitors allowance, shared by every site on it: { limit, used } (pins first, then automatic picks). Null when the plan does not gate competitors.' },
      estimates: ESTIMATES,
    },
    ['evidence', 'competitors', 'sightings', 'rows', 'truncated', 'next_cursor', 'estimates'],
  ),
  cvl_seo_audit: result(
    {
      evidence: evidence('indexed'), site_url: t('string', 'null'),
      run: auditRun('The newest crawl, or null when the site was never crawled.'),
      site_run: auditRun('When the newest crawl is a list crawl: the newest crawl of the whole site.'),
      last_done_run: auditRun('While the newest crawl is not done: the newest one that is. The issues listed are its.'),
      full_run: auditRun('When the newest crawl is not a full one (a list re-check, 0 pages, running or failed), the latest full crawl. The issues listed are its, less what a newer re-check no longer finds.'),
      lanes: { ...t('object', 'null'), description: 'Who acts: you_fix (words and links in the site editor), developer, not_a_problem — how many issues each, and the pages they touch.' },
      previous_run: t('object', 'null'),
      findings_from: { ...t('string', 'null'), description: 'The id of the crawl the issues and counts are from.' },
      counts: { ...t('object', 'null'), description: 'The findings count (distinct issues), and by_severity: per severity, how many issues and the sum of the pages each touches.' },
      findings: arr(obj({ id: str, title: str, severity: str, pages: int, scope: t('string', 'null'), lane: { ...str, enum: ['you_fix', 'developer', 'not_a_problem'] },
        how_sure: { ...str, description: 'How sure, as the issue card says it: "When this check flagged a problem on the N real pages we tested (from S sites), it was right X% of the time." Absent when the check is not measured (see not_measured) and on a note about the crawl itself.' },
        sample_paths: { ...arr(str), description: 'On the first 10 issues of the summary (not on a page of rows): up to 3 of the issue\'s sample pages, as paths for cvl_page_content. The rest, and every sample page, with issue: "<id>".' } },
      ['id', 'title', 'severity', 'pages', 'scope', 'lane'])),
      findings_truncated: bool, findings_note: str,
      not_measured: { ...str, description: 'One sentence for the list: "Where a listed issue has no how_sure, we have not tested that check on real pages yet." Absent when no listed issue needs it.' },
      expected: { ...arr(obj({ id: str, pages: int }, ['id', 'pages'])), description: 'Issues found on pages where they are expected (a noindex on checkout, cart, thank-you or account pages), or on pages the owner marked not a problem (not_a_problem_pages): those pages are not counted, and an issue only on such pages is left out of the issue list.' },
      not_a_problem_pages: { ...arr(obj({ id: str, pages: arr(str) }, ['id', 'pages'])), description: 'Pages the owner marked not a problem for one issue (cvl_seo_issue_not_a_problem with page): not counted for that issue; its other pages still count.' },
      issue: { ...t('object', 'null'), description: 'With issue: that issue in full: fix text, sample pages, and the stored value per page where kept.' },
      issue_note: str,
      top_pages: { ...t('object', 'null'), description: 'Measured: the ten paths with the most visits in the window, from this site’s own tag.' },
      changes: t('object', 'null'),
      past_runs: anyArr,
      pages: anyArr, pages_total: t('integer', 'null'), pages_note: str,
      ...paged,
    },
    ['evidence', 'site_url', 'run', 'previous_run', 'counts', 'findings', 'top_pages', 'changes', 'past_runs'],
  ),
  cvl_site_pages: result(
    {
      evidence: evidence('indexed'), run_id: str, crawled_at: t('string', 'null'), crawl_status: str, crawl_age: CRAWL_AGE, rows: int, total: int,
      pages: arr(obj(
        {
          url: str, path: str, status: t('integer', 'null'), title: t('string', 'null'), h1: t('string', 'null'),
          description: t('string', 'null'), words: t('integer', 'null'), issues: int, worst: t('string', 'null'), indexable: bool,
          page_type: PAGE_TYPE_FIELD,
          in_links: { ...int, description: 'Links to this page from other pages the crawl read, from the crawl\'s own link graph. Only on a page that answered 2xx, and only when the crawl kept its link graph.' },
          orphan: { ...t('boolean', 'null'), description: 'true: the crawler proved no page links to it (it can still be in the sitemap); null: it could not tell on this crawl. Present with in_links.' },
        },
        ['url', 'path', 'status', 'title', 'h1', 'description', 'words', 'issues', 'worst', 'indexable', 'page_type'],
      )),
      ...paged,
      words_counted: str,
      page_limit: { ...int, description: 'The page limit the crawl was started with. Rows past it are not listed and not charged.' },
      rows_over_limit: { ...int, description: 'Rows the crawler stored past the page limit, held back.' },
      limit: limitNote,
      type: { ...str, description: 'The page type the rows were narrowed to, when type was given.' },
    },
    ['evidence', 'run_id', 'crawled_at', 'crawl_status', 'rows', 'total', 'pages', 'truncated', 'next_cursor'],
  ),
  cvl_page_content: result(
    {
      evidence: evidence('indexed'), run_id: str, crawl_age: CRAWL_AGE, url: str, path: str, status: t('integer', 'null'),
      rendered: { ...t('boolean', 'null'), description: 'True when a browser drew the page the crawl audited; null when the crawl did not record it.' },
      rendered_because: { ...t('string'), description: 'Why the crawler did or did not load the page in a browser, in one sentence (for example: Loaded in a browser to find links …). Absent when the crawl did not record it; a reason code this build has no words for is given as the crawler sent it.' },
      title: t('string', 'null'), description: t('string', 'null'), h1: t('string', 'null'), lang: t('string', 'null'), canonical: t('string', 'null'),
      headings: arr(str), text: t('string', 'null'),
      words: { ...t('integer', 'null'), description: 'The whole visible page, as the crawl counted it — the figure cvl_site_pages lists.' },
      main_text_words: { ...t('integer', 'null'), description: 'Words in `text` only: the main content with the site chrome removed.' },
      truncated: bool,
      issues: { ...arr(compactIssue), description: 'The issues Site audit counts on this page: the same set cvl_seo_audit counts.' },
      not_in_audit: { ...arr(notInAuditIssue), description: 'Issues the crawl raised on this page that Site audit does not count, each with why.' },
      fix_catalog: { ...anyObj, description: 'With fixes: true — the fix text for each issue id, once.' },
      limit: limitNote,
      page_type: PAGE_TYPE_FIELD,
    },
    ['evidence', 'run_id', 'url', 'path', 'status', 'rendered', 'title', 'description', 'h1', 'lang', 'canonical', 'headings', 'text', 'words', 'main_text_words', 'truncated', 'issues', 'not_in_audit', 'page_type'],
  ),
};
