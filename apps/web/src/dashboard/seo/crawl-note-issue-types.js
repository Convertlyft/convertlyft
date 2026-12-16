/**
 * NOTES ABOUT THE CRAWL ITSELF — the words for three things the crawler says
 * about its own run, not about a page: it stopped early, part of its checking
 * was off, or it read less than the sitemap lists. Same shape as
 * CRAWLER_ISSUE_TYPES, spread into the same registry in audit-map.js.
 *
 * CVL-890 (owner, 13 Nov 2026): these ids had no words here, so the free
 * report's panel printed the crawler's developer note under both "Why it
 * matters" and "How to fix". There is nothing for an owner to change on the
 * site, and each fix says so first (seo-audit-noise.mjs files all three as
 * "not a problem"). No fix says to crawl "again": a free scan of the same site
 * answers with its stored result for 24 hours (scripts/sync-scan-fixes.mjs).
 */
const NOTHING = 'Nothing to change on your site.';

export const CRAWL_NOTE_ISSUE_TYPES = {
  'crawl-truncated': {
    severity: 'warning',
    title: 'The crawl stopped before it read the whole site',
    explanation:
      'The crawl reached its page limit or its time limit, or was stopped, while it still knew of pages it had not read. Every count here covers only the pages it read.',
    howToFix: `${NOTHING} To cover the rest, start a crawl that is allowed more pages or more time.`,
  },
  'crawl-suite-disabled': {
    severity: 'info',
    title: 'Some checks did not run on this crawl',
    explanation:
      'Part of the checking was switched off for this crawl: for example following links to see whether they are broken, loading each page’s images and scripts, or opening pages in a real browser. A count of 0 for one of those means it was not checked, not that nothing is wrong.',
    howToFix: `${NOTHING} To get those results, start a crawl with those checks switched on.`,
  },
  'sitemap-coverage-is-a-sample': {
    severity: 'info',
    title: 'This crawl read only part of your sitemap',
    explanation:
      'Your sitemap lists more pages than this crawl read. What is shown here is about the pages it read; it says nothing, good or bad, about the others.',
    howToFix: `${NOTHING} To cover more of the sitemap, start a crawl that is allowed more pages.`,
  },
};

/** Each id's `[Impact class, check kind]`, spread into `WRITTEN` through pillar-rows.js: read off the run, so a fact. */
export const CRAWL_NOTE_ROWS = {
  'crawl-truncated': ['hygiene', 'fact'],
  'crawl-suite-disabled': ['hygiene', 'fact'],
  'sitemap-coverage-is-a-sample': ['hygiene', 'fact'],
};
