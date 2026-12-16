/**
 * REACH — can a crawler fetch the site's pages? (crawler S13)
 *
 * The crawler's score research puts every finding in one of four pillars, and
 * Reach is the first: response codes, redirects, links, robots.txt as the file
 * that decides fetching, and sitemaps. Crawler S13 took every Reach type its
 * fixture harness had not yet proved and either proved it — a corpus page where
 * it fires, one where it stays silent, and the finding read back out of the
 * database through both of the crawler's entry points — or cut it from the
 * catalogue. Two were cut; every other Reach type is proved, and this file
 * is the words for the twenty-nine of them the copy table had no row for.
 *
 * TWO TABLES, SPLIT OUT OF THEIR USUAL HOMES BY THE 500-LINE CEILING
 * `seo-layout-guard.test.ts` holds this folder to:
 *
 *   REACH_ISSUE_TYPES  what it is, why it matters, how to fix it — the shape of
 *                      `crawler-issue-types.js`, read through `describeIssue`.
 *   REACH_ROWS         each id's Impact class and check kind — the shape of
 *                      `WRITTEN` in `copy-table.js`, which spreads it in.
 *
 * The fixes are generic: a status code, a file or a link to change, never a
 * step in one particular CMS.
 */

export const REACH_ISSUE_TYPES = {
  // ── What a URL answers ───────────────────────────────────────────────────
  'no-response': {
    severity: 'critical',
    title: 'The server did not answer',
    explanation:
      'The request for this address got no answer at all: the connection was refused, dropped or timed out before the server sent a status. Search engines and visitors get nothing, and a search engine that keeps getting nothing drops the page.',
    howToFix:
      'Check that the server is up and reachable for this address, and that no firewall or bot rule is dropping requests to it.',
  },
  'redirected-page': {
    severity: 'info',
    title: 'Address redirects',
    explanation:
      'This address answers with a redirect to another one. That is normal for a page that moved, but every link that still points here costs visitors and crawlers an extra hop.',
    howToFix: 'Update the site’s own links to point straight at the address the redirect leads to.',
  },
  'http-refresh-redirect': {
    severity: 'warning',
    title: 'Page sends visitors on with a timed reload, not a proper redirect (Refresh header)',
    explanation:
      'The page answers as a normal page and then sends visitors elsewhere with a Refresh header. Google recommends a server-side redirect instead; it reads a refresh with a delay as a temporary redirect, so the old address can stay in its index.',
    howToFix: 'Replace the Refresh header with a server-side 301 redirect.',
  },
  'js-redirect': {
    severity: 'warning',
    title: 'Page redirects only after it loads, not from the server',
    explanation:
      'The page answers as a normal page and then a script moves visitors to another address. Only a client that runs the script follows it, so search engines may index this page instead of the one it sends people to.',
    howToFix: 'Replace the script with a server-side 301 redirect.',
  },
  'broken-resources': {
    severity: 'warning',
    title: 'A file the page loads is missing',
    explanation:
      'A script, stylesheet or image this page loads answers with an error or never arrives. Visitors and search engines see the page without it, which can break its layout or what it does.',
    howToFix: 'Fix the file’s address or restore the file, or remove the reference to it.',
  },

  // ── Links ────────────────────────────────────────────────────────────────
  'broken-links': {
    severity: 'critical',
    title: 'Links to pages that are not there',
    explanation:
      'This page links to addresses that answer with an error. Visitors who follow them hit a dead end, and crawlers spend their visit on pages that do not exist.',
    howToFix: 'Point each link at a page that exists, or remove it.',
  },
  'internal-nofollow-links': {
    severity: 'info',
    title: 'Links to your own pages ask search engines not to follow (nofollow)',
    explanation:
      'This page links to other pages on the same site with rel="nofollow", which asks search engines not to follow them. Nofollow is meant for links a site does not vouch for, and a site’s own pages are not that.',
    howToFix: 'Remove rel="nofollow" from links to your own pages.',
  },
  'links-to-robots-blocked-urls': {
    severity: 'warning',
    title: 'Links to pages your site’s rules for bots block (robots.txt)',
    explanation:
      'This page links to pages on the same site that robots.txt tells search engines not to fetch. They follow the link and are turned away, and the blocked page can still appear in results with no title or description.',
    howToFix: 'Either remove the links, or remove the robots.txt rule that blocks those pages.',
  },
  'links-to-unreachable-host': {
    severity: 'info',
    title: 'Links to a site that could not be reached',
    explanation:
      'Every request to this other site failed before it answered. That can mean the site is gone, and it can also mean it refused our crawler while it still answers people, so it is not proof the links are dead.',
    howToFix:
      'Open the linked site in a browser first. If it loads, there is nothing to change. If it does not, update or remove the links.',
  },
  'near-orphan-page': {
    severity: 'warning',
    title: 'Hardly linked from page content',
    explanation:
      'Counting only links in the body of pages, not the menu, header or footer, this page has far fewer links pointing to it than the typical page on the site. Search engines read that as a page the site itself does not think is important.',
    howToFix: 'Link to it from the body of related pages. Adding it to the menu or footer does not change this.',
  },
  // CVL-787 VS8 (plan F4): a closed group. orphan-page is a page nothing links to; this is a page whose linking
  // pages are out of reach of the home page too (convertlyft.example's own /blog, 3 Nov 2026, scored 100).
  'unreachable-from-start': {
    severity: 'warning',
    title: "Can't be reached from your home page",
    explanation:
      'No chain of links from your home page leads to this page. The pages that link or lead to it cannot be reached from the home page either, so together they form a closed group: visitors browsing your site never reach it by clicking, and search engines find it only through your sitemap or links from other sites.',
    howToFix:
      'Link to the group from a page your home page leads to: the menu, the footer or a related page. A link to one of these pages opens every page it links on to.',
  },
  'no-internal-outlinks': {
    severity: 'warning',
    title: 'Page links to nothing else on the site',
    explanation:
      'This page has content and no links to any other page on the same site. Visitors who reach it have nowhere to go next, and crawlers learn nothing about the rest of the site from it.',
    howToFix: 'Link to related pages, and give the page the site’s usual navigation.',
  },
  'outlinks-to-localhost': {
    severity: 'critical',
    title: 'Links to a developer’s machine',
    explanation:
      'This page links to localhost, an address that only ever means the computer it is opened on. Every visitor and every crawler following it reaches nothing.',
    howToFix: 'Replace localhost addresses with the live site’s address.',
  },
  'uncrawlable-links': {
    severity: 'warning',
    title: 'Links search engines cannot follow',
    explanation:
      'This page has links whose address is a javascript: expression rather than a real address. Search engines do not run them, so whatever they lead to is not found through them.',
    howToFix: 'Give each link a real href address, and keep the script for behaviour only.',
  },
  'ajax-crawling-scheme': {
    severity: 'warning',
    title: 'Uses the retired escaped-fragment scheme',
    explanation:
      'The page opts into the old escaped-fragment crawling scheme, which Google deprecated in 2015 and no longer uses. The tag asks for a version of the page nobody fetches any more.',
    howToFix: 'Remove the fragment meta tag and serve the content at real addresses.',
  },

  // ── robots.txt, the file that decides what may be fetched ────────────────
  'robots-txt-unreachable': {
    severity: 'critical',
    title: 'Your site’s rules for bots cannot be fetched (robots.txt)',
    explanation:
      'The request for robots.txt failed with a server error or got no answer. Google then stops crawling the site for 12 hours while it keeps asking, and after that uses the last copy it read, for up to 30 days. A missing robots.txt (a 404) is fine and is not this.',
    howToFix: 'Make robots.txt answer with a 200, or with a 404 if the site does not need one.',
  },
  'robots-txt-malformed': {
    severity: 'warning',
    title: 'Some of your site’s rules for bots are ignored (robots.txt)',
    explanation:
      'A line in robots.txt is not in the field: value shape, or a rule appears before any User-agent line and so applies to no crawler. Crawlers skip such lines silently, so a rule meant to protect a folder may be doing nothing.',
    howToFix: 'Put every rule under the User-agent line it is meant for, and delete lines that do not fit the format.',
  },
  'robots-txt-disallow-all': {
    severity: 'critical',
    title: 'Your site’s rules for bots block the whole site (robots.txt)',
    explanation:
      'robots.txt forbids crawling everything, starting at the home page. On a staging site that is correct. On a live site it keeps every page out of search, and it is usually a staging file that was published by mistake.',
    howToFix: 'If this is the live site, remove the "Disallow: /" rule.',
  },
  'robots-txt-blocks-sitemap-urls': {
    severity: 'warning',
    title: 'Your site’s rules for bots block pages the sitemap lists (robots.txt)',
    explanation:
      'The sitemap asks search engines to crawl pages that robots.txt forbids them to fetch. The robots rule wins, so those pages are never read, and they can appear in results with no title or description.',
    howToFix: 'Decide which file is right: remove the pages from the sitemap, or remove the rule that blocks them.',
  },
  'robots-txt-sitemap-unreachable': {
    severity: 'warning',
    title: 'Your site’s rules for bots point at a sitemap that is down (robots.txt)',
    explanation:
      'A Sitemap: line in robots.txt points at an address that answers with an error, or not at all, instead of the sitemap. Search engines read that line to find the site’s list of pages, so everything only the sitemap names goes unfound.',
    howToFix: 'Point the Sitemap: line at the live sitemap’s address, or remove the line.',
  },
  'render-resources-robots-blocked': {
    severity: 'critical',
    title: 'Your site’s rules for bots block files the page needs (robots.txt)',
    explanation:
      'robots.txt forbids fetching a stylesheet or script this page loads from its own site. Google builds the page before indexing it, and without those files it may see the page broken or empty.',
    howToFix: 'Allow the folders that hold the site’s stylesheets and scripts in robots.txt.',
  },

  // ── Sitemaps ─────────────────────────────────────────────────────────────
  'no-sitemap-found': {
    severity: 'warning',
    title: 'No sitemap',
    explanation:
      'The site has no sitemap at /sitemap.xml or /sitemap_index.xml, and robots.txt names none. A sitemap is how search engines find pages nothing links to and learn when pages changed.',
    howToFix: 'Publish a sitemap of the site’s live pages, and add a Sitemap: line naming it to robots.txt.',
  },
  'duplicate-urls-in-sitemap': {
    severity: 'info',
    title: 'Sitemap lists the same address twice',
    explanation:
      'One sitemap file lists the same address more than once. Search engines ignore the repeat, but it usually means two parts of the sitemap generator both add the page, and one of them may carry the wrong date.',
    howToFix: 'Make the generator list each address once per file.',
  },
  // [removed when published: a note that named a real site or a private business detail]
  // when the sitemap was read in full and the crawl opened every address it lists.
  'indexable-page-not-in-sitemap': {
    severity: 'warning',
    title: 'Linked page missing from your sitemap',
    explanation:
      'This page can be indexed and other pages on your site link to it, but your sitemap does not list it. Search engines use the sitemap to find pages and to know when to come back to them, so a page left out of it may be picked up late. It is raised only when the sitemap was read in full and the crawl opened every address it lists.',
    howToFix: 'Add the page to your sitemap. If it should stay out of search results, tell search engines to skip it instead (noindex).',
  },
  'sitemap-url-redirects': {
    severity: 'info',
    title: 'Sitemap lists addresses that redirect',
    explanation:
      'An address in the sitemap answers with a redirect instead of the page. A sitemap is meant to list the live addresses themselves.',
    howToFix: 'List the address each redirect leads to instead.',
  },
  'sitemap-lastmod-not-credible': {
    severity: 'warning',
    title: 'Sitemap dates look generated, not real',
    explanation:
      'Almost every last-modified date in this sitemap file falls inside the same hour, which is when the file was generated rather than when each page changed. Search engines that notice this stop trusting the site’s dates, including the ones that are true.',
    howToFix: 'Give each page the date its content last changed, or leave the date out.',
  },
  'sitemap-lastmod-invalid': {
    severity: 'warning',
    title: 'Sitemap date that is not a date',
    explanation:
      'A last-modified value in the sitemap is not a valid date in the format sitemaps require. Search engines discard it, so that page has no date even though the file appears to give one.',
    howToFix: 'Write dates as YYYY-MM-DD, or as a full time with a timezone.',
  },
  'sitemap-lastmod-in-future': {
    severity: 'warning',
    title: 'Sitemap date in the future',
    explanation:
      'A last-modified date in the sitemap is later than the moment the file was read, which no real edit can be. It is usually a timezone applied twice or a publication date in the wrong field, and it gives search engines a reason to distrust every date in the file.',
    howToFix: 'Write the real time the page last changed, in UTC with an explicit offset.',
  },
  'sitemap-lastmod-behind-page': {
    severity: 'warning',
    title: 'Sitemap says a page is older than it is',
    explanation:
      'The sitemap dates this page at least a week before the time its own server says it last changed. Search engines that trust the sitemap have no reason to come back for the newer content.',
    howToFix: 'Have the sitemap use the same last-modified time the server sends for the page.',
  },
  'sitemap-priority-invalid': {
    severity: 'info',
    title: 'Sitemap priority out of range',
    explanation:
      'A priority value in the sitemap is outside 0.0 to 1.0, the only range allowed. Google ignores priority, so it costs nothing there, but it shows the generator is not following the format that its dates and addresses also come from.',
    howToFix: 'Keep priority between 0.0 and 1.0, or leave it out.',
  },
  'commoncrawl-urls-not-in-sitemap': {
    severity: 'warning',
    title: 'Pages a public web index knows that the sitemap leaves out',
    explanation:
      'The sitemap was read in full, and a public index of the web has recorded addresses on this site that it does not list. That is often a whole section the sitemap generator never reaches. Some will be old or retired pages, which are right to leave out.',
    howToFix: 'Look through the listed addresses and add the live ones that matter to the sitemap.',
  },
};

/**
 * The words a finding carries while the crawler marks it "not yet proven" (its real-site trial did not hold the
 * critical bar): the fact it read, never the consequence it could not prove. The check kind stays a FACT: the
 * blocking rule is read off robots.txt itself.
 */
export const NOT_YET_PROVEN_WORDS = {
  'render-resources-robots-blocked': {
    title: 'Your site’s rules for bots block files this page loads (robots.txt)',
    why: 'robots.txt forbids fetching a stylesheet or script this page loads from its own site. Whether that changes how Google shows the page is not yet proven.',
    howToFix: 'Inspect the page in Search Console’s URL Inspection. Allow those folders in robots.txt only if the page Google renders is missing content.',
  },
};

/** A copy row as a finding with this proof mark reads: marked "not-yet-proven", the fact's words over the row's. */
export const withProof = (row, id, proof) => (proof === 'not-yet-proven' && row && NOT_YET_PROVEN_WORDS[id]
  ? { ...row, ...NOT_YET_PROVEN_WORDS[id] } : row);

/**
 * Each id's `[Impact class, check kind]`, spread into `WRITTEN` by
 * `copy-table.js`. A FACT is read off one response, file or page; a THRESHOLD
 * compares a measurement with a limit (a site median, an hour, a week, a
 * 48-hour tolerance) and is shown only once the crawler's harness has proved
 * it — see `HARNESS_SCORED` in `harness-scored.js`.
 */
export const REACH_ROWS = {
  'no-response': ['blocks-search-visibility', 'fact'],
  'redirected-page': ['hygiene', 'fact'],
  'http-refresh-redirect': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-redirect': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'broken-resources': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'broken-links': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'internal-nofollow-links': ['hygiene', 'fact'],
  'links-to-robots-blocked-urls': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'links-to-unreachable-host': ['hygiene', 'fact'],
  'near-orphan-page': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'unreachable-from-start': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'no-internal-outlinks': ['hygiene', 'fact'],
  'outlinks-to-localhost': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'uncrawlable-links': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'ajax-crawling-scheme': ['hygiene', 'fact'],
  'robots-txt-unreachable': ['blocks-search-visibility', 'fact'],
  'robots-txt-malformed': ['hygiene', 'fact'],
  'robots-txt-disallow-all': ['blocks-search-visibility', 'fact'],
  'robots-txt-blocks-sitemap-urls': ['blocks-search-visibility', 'fact'],
  'robots-txt-sitemap-unreachable': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'render-resources-robots-blocked': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'no-sitemap-found': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'duplicate-urls-in-sitemap': ['hygiene', 'fact'],
  // Owner, 4 Nov (PR 2233 review, LOW-3): "Hurts ranking", beside no-sitemap-found.
  'indexable-page-not-in-sitemap': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'sitemap-url-redirects': ['hygiene', 'fact'],
  'sitemap-lastmod-not-credible': ['hygiene', 'threshold'],
  'sitemap-lastmod-invalid': ['hygiene', 'fact'],
  'sitemap-lastmod-in-future': ['hygiene', 'threshold'],
  'sitemap-lastmod-behind-page': ['hygiene', 'threshold'],
  'sitemap-priority-invalid': ['hygiene', 'fact'],
  'commoncrawl-urls-not-in-sitemap': ['hygiene', 'fact'],
};
