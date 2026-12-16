/**
 * INDEX — will a search engine keep this page, and under which address?
 * (crawler S14)
 *
 * The crawler's score research puts every finding in one of four pillars, and
 * Index is the second: robots directives, canonicals, pagination, duplicates,
 * a broken <head>, what a script changes about any of those, and the links and
 * sitemap sections that lead out of the index. Crawler S14 took every Index
 * type its fixture harness had not yet proved and either proved it — a corpus
 * page where it fires, one where it stays silent, and the finding read back out
 * of the database through both of the crawler's entry points — or cut it from
 * the catalogue. Two were cut (a duplicate over the other scheme or the www
 * host: nothing offline can make either fire).
 *
 * This file is the words for the page-level half of them; the address-level
 * half (the shape of the URL, its variants and hreflang) is in
 * `index-address-issue-types.js`. Two files because of the 500-line ceiling
 * `seo-layout-guard.test.ts` holds this folder to, and two tables in each, the
 * shape `reach-issue-types.js` set:
 *
 *   INDEX_ISSUE_TYPES  what it is, why it matters, how to fix it — the shape of
 *                      `crawler-issue-types.js`, read through `describeIssue`.
 *   INDEX_ROWS         each id's Impact class and check kind — the shape of
 *                      `WRITTEN` in `copy-table.js`, spread in through
 *                      `pillar-rows.js`.
 *
 * `canonical-conflict` and `canonical-chain` already had rows; the first has
 * new words here, because the old ones described a markup-versus-header
 * disagreement and the crawler raises it for a canonical that leads to an
 * error page. The fixes are generic: a tag, a header or a link to change,
 * never a step in one particular CMS.
 */

export const INDEX_ISSUE_TYPES = {
  // ── Robots directives ────────────────────────────────────────────────────
  // [removed when published: a note that named a real site or a private business detail]
  // the crawl began on, normally the home page.
  'start-page-noindex': {
    severity: 'critical',
    title: 'Your home page asks to be left out of search',
    explanation:
      'The page this crawl started from, normally your home page, asks search engines to drop it from their results (a noindex, in a robots meta tag or an X-Robots-Tag header). On a home page that is almost never meant, and it is usually left over from a test or staging setup.',
    howToFix:
      'Take the instruction to stay out of search off the home page (the noindex in its robots meta tag or X-Robots-Tag header), unless the whole site is meant to stay out of search.',
  },
  'meta-robots-none': {
    severity: 'critical',
    title: 'Page asks to be neither indexed nor followed',
    explanation:
      'The robots meta tag on this page says none, one word for noindex and nofollow together: search engines are asked to leave the page out and not to follow any link on it.',
    howToFix:
      'If the page should be found, remove none. If it should stay out of search, noindex says so without also cutting off the pages it links to.',
  },
  'meta-robots-nofollow': {
    severity: 'warning',
    title: 'Page asks for its links not to be followed',
    explanation:
      'The robots meta tag on this page says nofollow, so search engines are asked not to follow any link on it, links to the site’s own pages included. Pages reached only from here get no help from it.',
    howToFix: 'Remove nofollow from the robots tag, unless no link on the page should be followed.',
  },
  'meta-robots-noimageindex': {
    severity: 'info',
    title: 'Page asks for its images not to be indexed',
    explanation:
      'The robots meta tag on this page says noimageindex, so search engines are asked to keep its images out of image search.',
    howToFix: 'Remove noimageindex if the images on this page should be found in image search.',
  },

  // ── Canonicals ───────────────────────────────────────────────────────────
  'canonical-conflict': {
    severity: 'warning',
    title: 'This page’s chosen main address leads to an error page (canonical)',
    explanation:
      'This page names another address as its canonical, and that address answers with an error. Search engines cannot use a canonical that leads nowhere, so they choose one of their own.',
    howToFix: 'Point the canonical at the live page this one should be indexed as.',
  },
  'canonical-inconsistent': {
    severity: 'warning',
    title: 'The page and the server name different main addresses (canonical)',
    explanation:
      'The canonical link in the page and the canonical in its HTTP Link header name different addresses. Given two answers, search engines may ignore both and pick an address themselves.',
    howToFix: 'Declare one canonical: the same address in both places, or in only one of them.',
  },
  'canonical-non-indexable': {
    severity: 'critical',
    title: 'This page’s chosen main address is kept out of search or blocked (canonical)',
    explanation:
      'This page names another address as its canonical, and that address asks search engines not to index it, or robots.txt keeps them from fetching it. Search engines are asked to keep a page they are told to leave out, or cannot read.',
    howToFix: 'Point the canonical at an indexable page search engines may fetch, or at this page itself.',
  },
  'canonical-unlinked': {
    severity: 'warning',
    title: 'This page’s chosen main address is a page nothing links to (canonical)',
    explanation:
      'This page names another address as its canonical, and no page on the site links to that address. A canonical is a hint, and a page the site never links to is a weak one.',
    howToFix: 'Link to the canonical page from the site’s own pages, or name a canonical the site does link to.',
  },
  'canonical-outside-head': {
    severity: 'critical',
    title: 'This page’s chosen main address is in a part of the code Google ignores (canonical)',
    explanation:
      'The canonical link sits in the body of the page instead of its head. Search engines read a canonical only in the head, so this one is ignored.',
    howToFix: 'Move the canonical link into the head.',
  },
  'canonical-is-relative': {
    severity: 'warning',
    title: 'This page’s chosen main address is a path, not a full address (canonical)',
    explanation:
      'The canonical names a path such as /page rather than a full address. Search engines resolve it against whatever address served the page, so a copy served on another host or scheme names itself.',
    howToFix: 'Write the canonical as a full address, starting with https://.',
  },
  'canonical-contains-fragment': {
    severity: 'critical',
    title: 'This page’s chosen main address has a # part search engines drop (canonical)',
    explanation:
      'The canonical address ends in a #fragment. Search engines drop fragments, so the canonical is read without it, and one that needs it does not say what it means.',
    howToFix: 'Remove the fragment from the canonical address.',
  },
  'canonical-to-redirect': {
    severity: 'warning',
    title: 'This page’s chosen main address sends visitors on to another address (canonical redirect)',
    explanation:
      'This page names another address as its canonical, and that address redirects somewhere else. The canonical names a hop instead of the page.',
    howToFix: 'Point the canonical at the final page the redirect leads to, once that page answers 200.',
  },
  'multiple-canonicals': {
    severity: 'warning',
    title: 'More than one main address (canonical)',
    explanation:
      'The page carries more than one canonical link. Given several answers, search engines may ignore them all.',
    howToFix: 'Keep exactly one canonical link, in the head.',
  },
  canonicalised: {
    severity: 'warning',
    title: 'Page names another page as its main address (canonical)',
    explanation:
      'This page names a different address as its canonical, so search engines are asked to index that address instead of this one. That is right for a copy, and a mistake for a page meant to be found on its own.',
    howToFix:
      'If this page should be indexed, make its canonical name itself. If not, have the site link to the canonical address instead.',
  },
  'noindex-and-canonical': {
    severity: 'warning',
    title: 'Page says both "leave me out of search" and "use the other page" (noindex + canonical)',
    explanation:
      'The page asks not to be indexed and, in the same head, names another page as its canonical. One signal says drop the page, the other says merge it, and search engines may follow either.',
    howToFix: 'Use one: noindex to keep the page out, or a canonical to merge it into the other page.',
  },

  // ── Paged listings ───────────────────────────────────────────────────────
  'multiple-rel-next': {
    severity: 'warning',
    title: 'Two different next pages',
    explanation:
      'The page names more than one address as its next page, so the order of the listing it belongs to is ambiguous.',
    howToFix: 'Name exactly one next page.',
  },
  'multiple-rel-prev': {
    severity: 'warning',
    title: 'Two different previous pages',
    explanation:
      'The page names more than one address as its previous page, so the order of the listing, read backwards, is ambiguous.',
    howToFix: 'Name exactly one previous page.',
  },
  'pagination-non-200': {
    severity: 'warning',
    title: 'Next or previous page does not answer',
    explanation:
      'A page this one names as its next or previous page answers with a redirect or an error, so the listing breaks here and the pages beyond are harder to reach.',
    howToFix: 'Point the link at the live page, or remove it.',
  },
  'pagination-loop': {
    severity: 'warning',
    title: 'Paged listing that runs in a circle',
    explanation:
      'Following the next links from this page comes back to a page already in the series, so the listing never ends.',
    howToFix: 'Make the last page of the listing name no next page.',
  },
  'pagination-sequence-broken': {
    severity: 'warning',
    title: 'Paged listing out of order',
    explanation:
      'This page’s next page does not name it as its previous page, or the page numbers skip, so the listing read forwards and read backwards are two different orders.',
    howToFix: 'Make each page name its immediate neighbours, both ways.',
  },

  // ── Links and sitemap sections that lead out of the index ───────────────
  'non-indexable-inlinks-only': {
    severity: 'warning',
    title: 'Linked only from pages kept out of search',
    explanation:
      'Every page on the site that links here asks not to be indexed. Search engines can still reach this page, but no link to it comes from a page they keep.',
    howToFix: 'Link to this page from at least one indexable page.',
  },
  'links-to-noindex-urls': {
    severity: 'warning',
    title: 'Links to pages kept out of search',
    explanation:
      'This page links to pages on the same site that ask not to be indexed. That is often deliberate, a login or a basket, and each link still leads to a page search engines will not keep.',
    howToFix: 'Check each target: remove the noindex where the page should be found, or the link where it should not.',
  },
  'sitemap-family-mostly-non-indexable': {
    severity: 'warning',
    title: 'Most of a sitemap section is kept out of search',
    explanation:
      'Of the pages the crawl opened from one section of the sitemap, most ask not to be indexed, redirect, answer an error or name another canonical, and the sample is large enough that the section as a whole is very likely the same. A sitemap asks for its pages to be indexed.',
    howToFix: 'Take the section’s non-indexable pages out of the sitemap, or make them indexable.',
  },

  // ── A <head> broken badly enough that its metadata is not read ───────────
  'missing-head-tag': {
    severity: 'critical',
    title: 'Page code does not mark where its settings start (no head tag)',
    explanation:
      'The page has no head tag around its title and metadata. Browsers and search engines build one, but metadata that follows anything else on the page can land outside it, where it is not read.',
    howToFix: 'Wrap the title, meta tags and links in one head element at the top of the page.',
  },
  'multiple-head-tags': {
    severity: 'critical',
    title: 'Page code has two settings sections (two head tags)',
    explanation:
      'The page opens a second head after the first. What the second one holds can be read as part of the body, where search engines ignore metadata.',
    howToFix: 'Keep exactly one head, and move what is in the second into it.',
  },
  'invalid-elements-in-head': {
    severity: 'warning',
    title: 'An item in the page’s settings section ends it early, so later settings are ignored (head)',
    explanation:
      'The head holds an element that does not belong there, such as a div or an image. A parser ends the head at that element, so any meta tag, canonical or hreflang after it lands in the body, where search engines do not read it.',
    howToFix: 'Move the element into the body, or below everything else in the head.',
  },
  'head-not-first': {
    severity: 'warning',
    title: 'Page content before the head',
    explanation:
      'Something that is not head content, usually the body, comes before the head inside the page’s html element. A parser ends the head there, so the title and metadata that arrive after it can be read as part of the body and ignored.',
    howToFix: 'Put the head first inside the html element, before the body.',
  },
  'body-before-html': {
    severity: 'warning',
    title: 'Body printed before the page starts',
    explanation:
      'A body element appears before the page’s html element opens, usually from a plugin or template that writes too early. Browsers recover; anything that reads the page strictly sees it out of order.',
    howToFix: 'Find what prints before the html tag and move it inside the body.',
  },

  // ── What a script changes ────────────────────────────────────────────────
  'js-title-only-rendered': {
    severity: 'warning',
    title: 'Page title is only added by code in the browser, so some search engines miss it',
    explanation:
      'The page as the server sends it has no title; a script adds one. A search engine that reads the served page before running scripts, or never runs them, sees no title.',
    howToFix: 'Put the title in the page the server sends.',
  },
  'js-description-only-rendered': {
    severity: 'warning',
    title: 'The search result description is only added by code in the browser (meta description)',
    explanation:
      'The page as the server sends it has no meta description; a script adds one. A search engine that does not run the script sees no description and writes its own snippet.',
    howToFix: 'Put the meta description in the page the server sends.',
  },
  'js-canonical-mismatch': {
    severity: 'warning',
    title: 'This page’s chosen main address is changed by code in the browser (canonical)',
    explanation:
      'The canonical in the page the server sends names one address, and after scripts run it names another. A search engine may read either one.',
    howToFix: 'Serve the final canonical in the page itself, and do not change it with scripts.',
  },
  'js-noindex-only-raw': {
    severity: 'critical',
    title: 'Page is kept out of search: the keep-out rule is only removed later by code (noindex)',
    explanation:
      'The page as the server sends it says noindex, and a script removes it. Search engines read the served page first, and one that sees noindex may never run the script, so the page stays out of search.',
    howToFix: 'If the page should be indexed, remove the noindex from the page the server sends.',
  },

  // ── Duplicates ───────────────────────────────────────────────────────────
  'duplicate-content': {
    severity: 'warning',
    title: 'Same content at another address',
    explanation:
      'This page’s text is word for word the text of another page on the site. Search engines keep one and drop the other, and may not keep the one you would choose.',
    howToFix: 'Redirect one address to the other with a 301, or add a canonical naming the one to keep.',
  },
  'near-duplicate-content': {
    severity: 'info',
    title: 'Nearly the same content as another page',
    explanation:
      'This page’s text is at least 85% the same as another page’s. Search engines may treat the two as one page and show only one of them.',
    howToFix: 'Give each page something of its own to say, or merge them and redirect one to the other.',
  },
};

export const INDEX_ROWS = {
  'meta-robots-none': ['hurts-ranking-ctr-or-agent-use', 'fact'], // blocked-by-directive owns the noindex half
  'start-page-noindex': ['blocks-search-visibility', 'fact'],
  'meta-robots-nofollow': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'meta-robots-noimageindex': ['hygiene', 'fact'],
  'canonical-inconsistent': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'canonical-non-indexable': ['blocks-search-visibility', 'fact'],
  'canonical-unlinked': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'canonical-outside-head': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'canonical-is-relative': ['hygiene', 'fact'],
  'canonical-contains-fragment': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'canonical-to-redirect': ['hygiene', 'fact'],
  'multiple-canonicals': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  canonicalised: ['hygiene', 'fact'],
  'noindex-and-canonical': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'multiple-rel-next': ['hygiene', 'fact'],
  'multiple-rel-prev': ['hygiene', 'fact'],
  'pagination-non-200': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'pagination-loop': ['hygiene', 'fact'],
  'pagination-sequence-broken': ['hygiene', 'fact'],
  'non-indexable-inlinks-only': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'links-to-noindex-urls': ['hygiene', 'fact'],
  // A 95% lower bound compared with one half: a threshold, opened by the harness.
  'sitemap-family-mostly-non-indexable': ['hygiene', 'threshold'],
  'missing-head-tag': ['hygiene', 'fact'],
  'multiple-head-tags': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'invalid-elements-in-head': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'head-not-first': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'body-before-html': ['hygiene', 'fact'],
  'js-title-only-rendered': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-description-only-rendered': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-canonical-mismatch': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-noindex-only-raw': ['blocks-search-visibility', 'fact'],
  'duplicate-content': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  // 85% similar: a threshold, opened by the harness.
  'near-duplicate-content': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
};
