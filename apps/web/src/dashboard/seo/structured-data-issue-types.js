/**
 * STRUCTURED DATA — the words for the crawler's structured-data findings
 * [removed when published: a note that named a real site or a private business detail]
 * the same registry, so `describeIssue` answers for them.
 *
 * Kept in their own file because the SEO folder keeps every file under 500
 * lines (tests/seo-layout-guard.test.ts), and crawler-issue-types.js was at 498.
 *
 * The crawler judges JSON-LD, microdata and RDFa against Google's rich-result
 * requirements as read on a named day and against one named schema.org
 * release, and stores each finding with that date. The room shows only these
 * words, so they stand on their own: no "each finding names…" until the room
 * renders the findings themselves.
 *
 * Classes (STRUCTURED_DATA_WRITTEN, reaching copy-table.js through
 * pillar-rows.js): all four are FACTS read off one page's markup. A missing
 * required property costs the rich result, not the page's place in search; a
 * vocabulary slip usually costs one ignored value, so it is hygiene.
 * rich-result-blocked was a blank row until S11 put it through the harness.
 */
export const STRUCTURED_DATA_ISSUE_TYPES = {
  'rich-result-blocked': {
    severity: 'critical',
    title: 'Search result details miss a part Google requires (structured data)',
    explanation:
      'The page’s structured data describes something Google can show as a rich result — a product with its price, a recipe, an event, a job — but leaves out a property Google’s own documentation lists as required for it, so Google will not show that rich result for this page. Google changes these requirements, so the crawler checks against its documentation as it read it on a recorded day. A property Google only recommends is never reported here, and neither is one for a rich result Google has stopped showing.',
    howToFix:
      'Run the page through Google’s Rich Results Test to see which required property is missing, and add it to the same markup. If the page cannot honestly supply it — a product with no price, say — remove that type from the markup rather than invent a value.',
  },
  'structured-data-microdata-error': {
    severity: 'warning',
    title: 'Part of the search result details is ignored (microdata)',
    explanation:
      'This page writes structured data as microdata — attributes named itemscope, itemtype and itemprop — and part of it breaks a rule of the HTML standard: a type written as a word instead of a full address, a type on an element that holds no item, a reference to an element that does not exist, or a property that belongs to no item. A reader that follows the standard drops those parts; Google tolerates some of them and other readers do not, so a value can be in the page’s code and still go unread.',
    howToFix:
      'Write each itemtype as a full address, such as https://schema.org/Product, on the same element as itemscope; point every itemref at an id the page really has; and put any stray itemprop inside the item it describes, or remove it where its element is the item itself.',
  },
  'structured-data-rdfa-error': {
    severity: 'warning',
    title: 'Part of the search result details is ignored (RDFa)',
    explanation:
      'This page writes structured data as RDFa — attributes named vocab, typeof and property — and some of its words name nothing, because no vocabulary is declared above them, or the one declared is not a full address ending in a slash. The RDFa standard says such words are ignored, so the type or property they were meant to state is not there for anything that reads the markup.',
    howToFix:
      'Add vocab="https://schema.org/" — the full address, final slash included — on the element that holds the markup or on one above it, or write each word with the schema: prefix, so it no longer depends on a vocabulary.',
  },
  'structured-data-vocabulary-error': {
    severity: 'warning',
    title: 'Search result details use words that are not defined (schema.org)',
    explanation:
      'The markup names a type or a property that schema.org — the shared vocabulary every format of structured data is written in — does not define, or puts a property on a type that does not take it, such as a price on the product instead of on its offer. Anything reading the markup ignores what it does not recognise, so the value never reaches the result it was written for. The crawler checks against one named release of schema.org, so a word added to schema.org after that release is not yet known to it.',
    howToFix:
      'Look the type up on schema.org — its page lists every property the type takes — then correct the spelling, capital letters included, or move the property onto the type that takes it: a price belongs on the offer, not on the product.',
  },
};

/** [impact class, check kind] for each id above; see the header for why. */
export const STRUCTURED_DATA_WRITTEN = {
  'rich-result-blocked': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'structured-data-microdata-error': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'structured-data-rdfa-error': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'structured-data-vocabulary-error': ['hygiene', 'fact'],
};
