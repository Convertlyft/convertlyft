/**
 * INDEX, THE ADDRESS HALF (crawler S14) — the shape of a page's URL, the other
 * spellings it answers under, and the language versions it declares.
 *
 * The page-level half of the Index pillar, and why the pillar was verified or
 * cut, is in `index-issue-types.js`; this is its sibling because of the
 * folder's 500-line ceiling. Same two tables:
 *
 *   INDEX_ADDRESS_ISSUE_TYPES  what it is, why it matters, how to fix it.
 *   INDEX_ADDRESS_ROWS         each id's Impact class and check kind.
 *
 * Three of these the crawler fires only on an address it was given rather than
 * one it found: a search-results page, a path that repeats itself and a filter
 * with more than five parameters are refused by a crawl that follows links,
 * so they are reported on a start URL or a list crawl's own addresses.
 */

export const INDEX_ADDRESS_ISSUE_TYPES = {
  // ── The shape of the address ─────────────────────────────────────────────
  'url-has-parameters': {
    severity: 'info',
    title: 'Address carries a query string',
    explanation:
      'The address carries parameters after a question mark. Each combination is another address for search engines to crawl, often for the same content.',
    howToFix: 'Use plain paths for pages that should be found, and a canonical on filtered and sorted views.',
  },
  'url-tracking-parameters': {
    severity: 'warning',
    title: 'Address records where the visitor came from',
    explanation:
      'The address carries a parameter such as ref or source that records where a visitor came from. Each value is another address for the same page.',
    howToFix: 'Keep these parameters off the site’s own links, and add a canonical naming the clean address.',
  },
  'url-ga-tracking': {
    severity: 'warning',
    title: 'Address carries campaign tags',
    explanation:
      'The address carries analytics or ad-click parameters such as utm_source or gclid. Each tagged address is another copy of the same page.',
    howToFix: 'Keep campaign tags off the site’s own links, and add a canonical naming the clean address.',
  },
  'url-too-long': {
    severity: 'info',
    title: 'Address over 2,000 characters',
    explanation:
      'The address is longer than 2,000 characters, past what some browsers, servers and tools accept.',
    howToFix: 'Shorten the address, and move long values out of the query string.',
  },
  'url-over-115-chars': {
    severity: 'info',
    title: 'Address over 115 characters',
    explanation:
      'The address runs past 115 characters. That is common guidance, not a search engine limit: a long address is harder for people to read, share and type.',
    howToFix: 'Use a shorter path made of the page’s few key words.',
  },
  'url-has-underscores': {
    severity: 'info',
    title: 'Underscores in the address',
    explanation:
      'The path joins words with underscores. Search engines may read words joined that way as one word.',
    howToFix: 'Use hyphens between words in new addresses, and redirect the old ones.',
  },
  'url-has-uppercase': {
    severity: 'info',
    title: 'Capital letters in the address',
    explanation:
      'The address has capital letters. Addresses are case-sensitive, so the lower-case spelling is another address and a link typed either way can miss.',
    howToFix: 'Use lower case in addresses, and redirect the old spellings.',
  },
  'url-has-session-id': {
    severity: 'warning',
    title: 'Visit id in the address',
    explanation:
      'The address carries an id for each visit, so every visit makes a new address for the same page, each one crawlable and shareable.',
    howToFix: 'Keep visit ids in cookies, not in the address.',
  },
  'url-multiple-slashes': {
    severity: 'info',
    title: 'Two slashes in a row in the address',
    explanation:
      'The path has two slashes in a row. Most servers answer it like one slash, and search engines treat it as another address for the page.',
    howToFix: 'Fix the link or template that writes the double slash.',
  },
  'url-contains-space': {
    severity: 'info',
    title: 'Space in the address',
    explanation:
      'The address carries a space, which travels as %20. Links and copied addresses often break at it.',
    howToFix: 'Use hyphens instead of spaces, and redirect the old address.',
  },
  'url-non-ascii': {
    severity: 'warning',
    title: 'Accented or non-Latin characters in the address',
    explanation:
      'The address carries characters outside plain ASCII. They travel as percent-encoded bytes, and read as those wherever the address is copied.',
    howToFix: 'Use plain ASCII words in addresses where the site’s readers will see them, and redirect the old ones.',
  },
  'url-repetitive-path': {
    severity: 'warning',
    title: 'A folder repeated in the address',
    explanation:
      'The same folder repeats three or more times in a row in the path, the shape a relative link that keeps adding itself to the address leaves behind. A crawl that follows links refuses such addresses.',
    howToFix: 'Find the relative link that compounds and write it as a path from the site root.',
  },
  'url-is-internal-search': {
    severity: 'warning',
    title: 'Search results page',
    explanation:
      'The address is one of the site’s own search results pages. Every query is another such page with little of its own to index, so a crawl that follows links refuses them.',
    howToFix: 'Keep search results out of search engines with noindex, and do not link to them from content.',
  },
  'url-many-params': {
    severity: 'info',
    title: 'Address with more than five parts after the ?',
    explanation:
      'The address carries more than five parameters. Each combination of filters is another address for a crawler to fetch, so a crawl that follows links refuses them.',
    howToFix: 'Keep the filters a page links to few, and canonicalise filtered views to the listing they filter.',
  },

  // ── The same page under another spelling ─────────────────────────────────
  'variant-duplicate-trailing-slash': {
    severity: 'warning',
    title: 'Same page with and without a trailing slash',
    explanation:
      'This address and the same address with a trailing slash added or removed both answer with the same page, and no canonical says which is the real one. Links and shares are split between two addresses.',
    howToFix: 'Choose one form, redirect the other to it with a 301, and add a canonical naming it.',
  },
  'variant-duplicate-case': {
    severity: 'warning',
    title: 'Same page under another letter case',
    explanation:
      'A differently-cased spelling of this address answers with the same page, and no canonical says which is the real one. Every mixed-case link becomes another copy.',
    howToFix: 'Serve one case, redirect the others to it with a 301, and add a canonical.',
  },
  'variant-duplicate-query': {
    severity: 'info',
    title: 'Any query string returns this page',
    explanation:
      'Adding a parameter the site does not use returns this same page, and no canonical says which address is the real one. Servers usually do this; without a canonical, every tracking parameter makes another copy.',
    howToFix: 'Add a canonical naming the clean address.',
  },

  // ── Language versions ────────────────────────────────────────────────────
  'hreflang-missing-return': {
    severity: 'warning',
    title: "Some pages' other-language versions don't point back to them", // CVL-388 owner words 2026-10-19
    explanation:
      'This page names another language version of itself, and that version does not name this page back. Search engines ignore language annotations that are not returned.',
    howToFix: 'Make every language version name every other one.',
  },
  'hreflang-no-self-reference': {
    severity: 'warning',
    title: "Some pages don't list themselves among their own language versions", // CVL-388 owner words 2026-10-19
    explanation: 'This page’s language annotations name its other versions and not the page itself.',
    howToFix: 'Add this page to its own set, under its own language code.',
  },
  'hreflang-missing-x-default': {
    severity: 'warning',
    title: 'No default language version',
    explanation:
      'This page’s language set names no x-default: the version for readers whose language matches none of the others.',
    howToFix: 'Add an x-default entry naming the version to show everyone else.',
  },
  'hreflang-invalid-codes': {
    severity: 'critical',
    title: 'Invalid language code',
    explanation:
      'A language annotation uses a code that is not a valid language tag, such as en_GB with an underscore. Search engines ignore that entry.',
    howToFix: 'Use valid codes: a language, optionally a region, joined by a hyphen (en, en-GB, es-419).',
  },
  'hreflang-non-200-alternate': {
    severity: 'warning',
    title: 'Language version does not answer',
    explanation:
      'A language version this page names answers with a redirect or an error, so search engines cannot use that entry.',
    howToFix: 'Point the annotation at the live address of that version.',
  },
  'locale-variants-not-linked': {
    severity: 'warning',
    title: 'Language versions linked but not declared',
    explanation:
      'This page links to its own versions in other languages, usually from a language menu, and does not declare every one of them as a language version. Search engines cannot tell the undeclared ones are the same page in another language.',
    howToFix: 'Add hreflang annotations naming each language version, this page included.',
  },
};

export const INDEX_ADDRESS_ROWS = {
  'url-has-parameters': ['hygiene', 'fact'],
  'url-tracking-parameters': ['hygiene', 'fact'],
  'url-ga-tracking': ['hygiene', 'fact'],
  'url-too-long': ['hygiene', 'threshold'],
  'url-over-115-chars': ['hygiene', 'threshold'],
  'url-has-underscores': ['hygiene', 'fact'],
  'url-has-uppercase': ['hygiene', 'fact'],
  'url-has-session-id': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'url-multiple-slashes': ['hygiene', 'fact'],
  'url-contains-space': ['hygiene', 'fact'],
  'url-non-ascii': ['hygiene', 'fact'],
  'url-repetitive-path': ['hygiene', 'fact'],
  'url-is-internal-search': ['hygiene', 'fact'],
  'url-many-params': ['hygiene', 'threshold'],
  // The variant probe calls two pages the same at 95% text similarity: a
  // threshold, opened by the harness.
  'variant-duplicate-trailing-slash': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'variant-duplicate-case': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'variant-duplicate-query': ['hygiene', 'threshold'],
  'hreflang-missing-return': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'hreflang-no-self-reference': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'hreflang-missing-x-default': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'hreflang-invalid-codes': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'hreflang-non-200-alternate': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'locale-variants-not-linked': ['hurts-ranking-ctr-or-agent-use', 'fact'],
};
