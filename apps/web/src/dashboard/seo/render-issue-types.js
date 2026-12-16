/**
 * WHAT CHANGES WHEN A BROWSER BUILDS THE PAGE — the words for the crawler's
 * [removed when published: a note that named a real site or a private business detail]
 * and spread into the same registry in audit-map.js, so `describeIssue`
 * answers for them.
 *
 * Kept in their own file because the SEO folder keeps every file under 500
 * lines (tests/seo-layout-guard.test.ts), and crawler-issue-types.js was at
 * 498. The older raw-versus-rendered findings (title, description, nofollow,
 * links) stay where they were; these are the ones the crawler raises on the
 * pages its render sample loaded in a browser, plus the #! addresses it reads
 * off any page's links.
 */
export const RENDER_ISSUE_TYPES = {
  'js-h1-only-rendered': {
    severity: 'warning',
    title: 'The main heading is only added by code in the browser (H1)',
    explanation:
      'The page your server sends has no main heading text, and a script writes one once the page has loaded. Search engines that run scripts read it later; link previews, AI assistants and crawlers that do not run scripts see a page with no main heading at all.',
    howToFix: 'Put the main heading text in the page your server sends.',
  },
  'js-h1-updated': {
    severity: 'info',
    title: 'The main heading changes after the page loads',
    explanation:
      'The main heading your server sends is different from the one the page shows once its scripts have run. Tools that do not run scripts read the first; search engines that do read the second, so the page is described two ways.',
    howToFix: 'Put the final main heading in the page your server sends, so every reader gets the same one.',
  },
  'js-canonical-only-rendered': {
    severity: 'info',
    title: 'This page’s chosen main address is only added by code in the browser (canonical)',
    explanation:
      'The page your server sends does not say which address is its preferred one (its canonical link), and a script adds it after the page loads. Google says it may not use a canonical that only appears that way, and tools that do not run scripts never see it.',
    howToFix: 'Put the canonical link in the page your server sends.',
  },
  'js-errors': {
    severity: 'info',
    title: 'Part of the page’s code stops with an error',
    explanation:
      'While the page loaded in a browser, one of its scripts stopped with an error nothing caught. Whatever that script was meant to do, such as filling in content, adding links or setting up a menu or form, may not have happened for visitors or for search engines that run scripts.',
    howToFix:
      'Open the page in a browser with the developer console open and reload it: each error is listed with the file and line it came from. Fix those, or ask whoever maintains the site’s code to.',
  },
  'ajax-crawling-scheme-urls': {
    severity: 'warning',
    title: 'Links use the retired #! address style',
    explanation:
      'This page links to addresses written with #!, such as /#!/products. Everything after the # stays in the browser and is never sent to the server, so to a crawler all of those links are the same page. Google stopped supporting this style of address in 2015.',
    howToFix: 'Give each view its own ordinary address and link to that instead.',
  },
};

/**
 * Their copy-table classes, as `[Impact class, check kind]` — spread into
 * WRITTEN in copy-table.js, as amp-issue-types.js does. Every one is a FACT,
 * read off the served page, the rendered page or the browser's own events.
 * The #! one blocks visibility: every #! address is one page to a crawler,
 * so the views behind it are never requested. What a broken script blocks
 * is unknown from the error alone, so that one is hygiene.
 */
export const RENDER_WRITTEN = {
  'js-h1-only-rendered': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-h1-updated': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-canonical-only-rendered': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-errors': ['hygiene', 'fact'],
  'ajax-crawling-scheme-urls': ['blocks-search-visibility', 'fact'],
};
