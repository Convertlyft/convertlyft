/**
 * THE COPY TABLE — Convertlyft's one set of words for a crawl finding.
 *
 * Keyed by finding id. Two vocabularies reach it and both must resolve, which
 * is the whole reason this module exists rather than a lookup at each caller:
 *
 * [removed when published: a note that named a real site or a private business detail]
 *     `crawler-issues.json`). This is what the native contract sends from S7
 *     onward, and the crawler is the only thing that has produced a crawl here
 *     since 2026-09-01.
 *   - THE ROOM'S OWN IDS, the ones `audit-map.js` still emits through the
 *     DataForSEO-shaped adapter. Most are the crawler's id under a different
 *     spelling (`images-missing-alt` is the crawler's `missing-alt-attribute`)
 *     and are aliased; five have no crawler equivalent at all and carry rows of
 *     their own, marked `legacy`. All of them retire with the adapter in S7.
 *
 * Every row carries: title, why it matters, how to fix, the Impact class, the
 * check kind, and whether it is verified.
 *
 * TWO RULES GOVERN EVERY ROW.
 *
 *   1. EVERY ID EITHER SIDE CAN SEND HAS A ROW. `crawler-issues.json` is the
 *      committed snapshot of the crawler's catalogue and
 *      `apps/web/tests/seo-copy-table.test.ts` fails CI when an id in it — or
 *      an id `audit-map.js` can emit — has no row. A crawler release that adds
 *      a finding lands on that test before it lands on a customer.
 *
 *   2. A ROW WITH NO WORDS NEVER RENDERS. Ids nobody has written copy for get a
 *      blank row — `verified: false`, every text field null — so the table can
 *      answer "yes, I know that id, and no, I have nothing honest to say about
 *      it". Under-reporting is the safe direction; a finding on a customer's
 *      screen with no explanation is not.
 *
 * WHAT `verified` MEANS TODAY. Design decision 7: fact checks ship once the
 * ships-now fixes land and a contract test covers every key sent; threshold
 * rules and judgement checks stay hidden until the fixture harness (S9) scores
 * them. So `verified` is true for a written FACT row and false everywhere else.
 * S9 replaces that rule with the harness verdict.
 *
 * The words themselves are not retyped here. They are the ones already shipped
 * in `audit-issues.js` (the open-seo port), `EXTRA_ISSUE_TYPES` and
 * `crawler-issue-types.js`, reached through `describeIssue`. One wording, one
 * place to change it.
 */

import acknowledged from './copy-table-acknowledged.json';
import { describeIssue } from './audit-map';
import { PILLAR_ROWS } from './pillar-rows';
import { HARNESS_SCORED } from './harness-scored';
import { withProof } from './reach-issue-types';

/**
 * The fixed classes a finding type belongs to. These map onto the operator
 * lane's R/E/C/H classes: eligibility, ranking signal + comprehension, hygiene.
 *
 * Named `impactClass`, never `impact`: `page-impact.js` in this same folder
 * already owns `impact` for a MEASURED quantity — the sessions and conversions
 * the tracker counted on a page. One word naming a taxonomy in one file and a
 * measurement in the next is how a modelled number gets read as a counted one.
 */
export const IMPACT_CLASSES = [
  'blocks-search-visibility',
  'hurts-ranking-ctr-or-agent-use',
  'hygiene',
];

/** A fact is read off the response; a threshold compares a fact with a limit;
 *  a judgement needs interpretation. */
export const CHECK_KINDS = ['fact', 'threshold', 'judgement'];

/**
 * The ids Convertlyft has words for, as `[Impact class, check kind, descriptor]`.
 *
 * `descriptor` is the id in `audit-issues.js` / `EXTRA_ISSUE_TYPES` /
 * `crawler-issue-types.js` holding the prose. It is omitted where the crawler and Convertlyft already agree on the
 * name. A descriptor that does not resolve throws at module load — see
 * `writtenRow`.
 */
const WRITTEN = {
  // ── Response and security ────────────────────────────────────────────────
  'server-error': ['blocks-search-visibility', 'fact'],
  'broken-page': ['blocks-search-visibility', 'fact'],
  'insecure-page': ['blocks-search-visibility', 'fact'],
  'mixed-content': ['hurts-ranking-ctr-or-agent-use', 'fact'], // words: experience-issue-types.js (S49)

  // ── Redirects and canonicals ─────────────────────────────────────────────
  'redirect-loop': ['blocks-search-visibility', 'fact'],
  'canonical-conflict': ['hurts-ranking-ctr-or-agent-use', 'fact'], // S14: a canonical to an error page
  'canonical-chain': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'redirect-chain': ['hygiene', 'fact'],
  'meta-refresh-redirect': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'links-to-redirects': ['hygiene', 'fact'],

  // ── Titles and descriptions ──────────────────────────────────────────────
  'missing-title': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'title-duplicate': ['hurts-ranking-ctr-or-agent-use', 'fact', 'duplicate-title'],
  'missing-meta-description': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'duplicate-description': ['hurts-ranking-ctr-or-agent-use', 'fact', 'duplicate-meta-description'],
  'title-too-long': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'title-too-short': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'meta-description-too-long': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'meta-description-too-short': ['hurts-ranking-ctr-or-agent-use', 'threshold'],

  // ── Document and markup ──────────────────────────────────────────────────
  'missing-h1': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'charset-mismatch': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'no-charset-declared': ['hygiene', 'fact'],
  'missing-doctype': ['hygiene', 'fact'],
  'missing-favicon': ['hygiene', 'fact'],
  'uses-frames': ['blocks-search-visibility', 'fact'],
  'deprecated-html': ['hygiene', 'fact'],
  'irrelevant-meta-keywords': ['hygiene', 'fact', 'irrelevant-keywords'],
  'missing-alt-attribute': ['hurts-ranking-ctr-or-agent-use', 'fact', 'images-missing-alt'],
  'missing-structured-data': ['hurts-ranking-ctr-or-agent-use', 'fact', 'no-structured-data'],
  'structured-data-parse-error': [
    'hurts-ranking-ctr-or-agent-use',
    'fact',
    'invalid-structured-data',
  ],

  // ── The link graph ───────────────────────────────────────────────────────
  'orphan-page': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'high-crawl-depth': ['hurts-ranking-ctr-or-agent-use', 'threshold', 'deep-page'],

  // ── Weight and speed ─────────────────────────────────────────────────────
  'slow-page': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'slow-response': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'large-page': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'huge-page': ['hygiene', 'threshold'],
  'no-compression': ['hygiene', 'threshold'],
  'render-blocking-resources': ['hurts-ranking-ctr-or-agent-use', 'fact'],

  // ── Content ──────────────────────────────────────────────────────────────
  'thin-content': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'hard-to-read': ['hygiene', 'threshold'],

  // ── The limits and rules Google documents (crawler S7) ───────────────────
  // A FACT is read off one response or one file; a THRESHOLD compares a size or
  // a count with a published limit, and waits for the harness like every other
  // threshold (decision 7), however exact the limit is.
  'critical-tags-past-2mb': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'resource-over-2mb': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  // Not blocks-search-visibility: when the stricter side is a noindex, the
  // crawler also raises blocked-by-directive, which owns that fact.
  'robots-header-meta-conflict': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'x-content-type-options-invalid': ['hygiene', 'fact'],
  'x-frame-options-invalid': ['hygiene', 'fact'],
  'referrer-policy-unsafe': ['hygiene', 'fact'],
  'robots-txt-too-large': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'sitemap-too-many-urls': ['hygiene', 'threshold'],
  'sitemap-too-large': ['hygiene', 'threshold'],
  'sitemap-cross-host-urls': ['hygiene', 'fact'],
  'sitemap-url-broken': ['hygiene', 'fact'],
  'sitemap-url-not-canonical': ['hygiene', 'fact'],

  // ── Pagination and filtered listings (crawler S10) ───────────────────────
  // FACTS: each is read off the page's links, its canonical and the crawl's
  // link graph. The empty filter view is a JUDGEMENT — it reads the page's
  // words ("No products found") — and is written and held back (decision 7).
  // Only the fragment one blocks visibility outright: the pages behind a # are
  // never requested at all. The not-in-a-link one is hygiene because, where
  // the next page is linked from nowhere, the crawler withdraws it and raises
  // pagination-unlinked instead. Screaming Frog's "Non-Indexable" pagination
  // filter has no row: the crawler answers it with blocked-by-directive and
  // canonicalised on the pages of a series, not with an id of its own.
  'pagination-next-not-in-anchor': ['hygiene', 'fact'],
  'pagination-unlinked': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'pagination-canonical-to-first': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'pagination-fragment-page-numbers': ['blocks-search-visibility', 'fact'],
  'facet-no-results-200': ['hygiene', 'judgement'],

  // ── What the crawler already computed and never reported (crawler S4) ────
  // Words in crawler-issue-types.js. Every one fires on a fixture page and stays
  // silent on its corrected twin in the crawler's corpus; `rendersInRoom()`
  // still asks each crawl's own build verdict before one reaches a screen.
  'meta-robots-nosnippet': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'meta-robots-notranslate': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  // NOT blocks-search-visibility: the crawler reads that the directive is
  // there, never the date, and a future date on an event page blocks nothing yet.
  'meta-robots-unavailable-after': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'meta-robots-obsolete': ['hygiene', 'fact'],
  // A band on a score, so it waits like hard-to-read does (Decision 7).
  'readability-difficult': ['hygiene', 'threshold'],
  'grammar-errors': ['hygiene', 'fact'],
  // Raw page versus rendered page: only ever raised on a rendered crawl.
  'js-title-updated': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-description-updated': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-nofollow-only-raw': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'js-dependent-links': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  // Accessibility measured in a real browser. A control, field or link with no
  // name, or a role a screen reader cannot follow, is also what an AI agent
  // driving a browser reads the page through — hence agent use, not hygiene.
  'a11y-aria-widget-unnamed': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'empty-buttons': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-inputs-without-labels': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-area-no-alt': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-aria-required-attr-missing': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-aria-structure-broken': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-aria-role-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  // A link or button exposed as plain text: the control is lost to anything
  // that reads the page through its accessibility tree.
  'a11y-role-text-focusable': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a11y-role-img-unnamed': ['hygiene', 'fact'],
  'a11y-object-no-alt': ['hygiene', 'fact'],
  'a11y-aria-role-deprecated': ['hygiene', 'fact'],
  'a11y-aria-role-not-allowed': ['hygiene', 'fact'],
  'a11y-presentation-role-conflict': ['hygiene', 'fact'],
  'a11y-label-title-only': ['hygiene', 'fact'],
  'a11y-autocomplete-invalid': ['hygiene', 'fact'],
  'a11y-table-scope-invalid': ['hygiene', 'fact'],
  'a11y-table-headers-attr-invalid': ['hygiene', 'fact'],
  'a11y-empty-table-header': ['hygiene', 'fact'],
  'a11y-table-duplicate-name': ['hygiene', 'fact'],
  'a11y-broken-list': ['hygiene', 'fact'],
  'a11y-blink': ['hygiene', 'fact'],
  'a11y-element-lang-invalid': ['hygiene', 'fact'],
  'a11y-html-xml-lang-mismatch': ['hygiene', 'fact'],

  // ── AMP (S12), Reach (S13), structured data (S11), rendered (S19), Content (S48): classed beside their words
  ...PILLAR_ROWS, // gathered in pillar-rows.js

  // ── Agent readiness (crawler S36) ────────────────────────────────────────
  // All in the crawler's `ai-access` category, which no site score counts.
  // Each fires only on something the site already published and broke. A
  // FACT is read off the markup, a header or a published file; a THRESHOLD is
  // one of Chrome's character budgets, a 30-day window or Lighthouse's
  // 50-character floor; the one JUDGEMENT matches words, not behaviour.
  // W-D01..03, the crawler's S16 ids, written here with their section.
  'webmcp-tool-without-name': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-tool-without-description': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-tool-without-submit': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-tool-name-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-tool-name-duplicate': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-param-without-name': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-required-param-without-name': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-param-without-description': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-tool-name-over-budget': ['hygiene', 'threshold'],
  'webmcp-tool-description-over-budget': ['hygiene', 'threshold'],
  'webmcp-param-description-over-budget': ['hygiene', 'threshold'],
  'webmcp-tool-asks-for-password': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-tool-hidden-param': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-autosubmit-consequential': ['hurts-ranking-ctr-or-agent-use', 'judgement'],
  'webmcp-tool-without-parameters': ['hygiene', 'fact'],
  'webmcp-trial-token-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-trial-token-expiring': ['hurts-ranking-ctr-or-agent-use', 'threshold'],
  'webmcp-tools-disabled-by-policy': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-tools-disabled-by-origin-cluster': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-tools-on-insecure-page': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-tool-form-sandboxed': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'agent-action-markup-malformed': ['hygiene', 'fact'],
  'label-not-associated': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'llms-txt-server-error': ['hygiene', 'fact'],
  'llms-txt-invalid': ['hygiene', 'threshold'],
  'markdown-negotiation-without-vary': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'a2a-agent-card-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'mcp-ai-catalog-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'mcp-server-card-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'api-catalog-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'ucp-profile-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'ai-preferences-conflict': ['hygiene', 'fact'],
  'content-signal-header-contradicts-robots': ['hygiene', 'fact'],

  // ── Language versions, complete (crawler S8) ─────────────────────────────
  // The six hreflang filters are FACTS: each is read off a page's own tags, a
  // response header, the sitemap, or a page the crawl opened. The main-content
  // language check is a JUDGEMENT — it decides what language prose is in from
  // the words — and waits for the harness like every other (decision 7).
  'hreflang-inconsistent': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'hreflang-noindex-returns': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'hreflang-non-canonical-return': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'hreflang-multiple-entries': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'hreflang-not-using-canonical': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'hreflang-outside-head': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'main-content-language-mismatch': ['hurts-ranking-ctr-or-agent-use', 'judgement'],

  // ── Soft 404s (crawler S9) ───────────────────────────────────────────────
  // The probe's answer is read off one response: a FACT. Calling a crawled
  // page a soft 404 weighs its title, its length against the site and its
  // likeness to that answer: a JUDGEMENT, written and held back (decision 7).
  'nonexistent-url-returns-200': ['hygiene', 'fact'],
  'soft-404': ['hurts-ranking-ctr-or-agent-use', 'judgement'],

  // ── DataForSEO-era ids with no crawler equivalent ────────────────────────
  // The room renders these today off the adapter's own vocabulary. They are
  // here because the rule above is "every id EITHER side can send", and they
  // retire with the adapter in S7 rather than being written out now.
  'unfriendly-url': ['hygiene', 'fact'],
  'markup-heavy': ['hygiene', 'threshold'],
  'missing-image-title': ['hygiene', 'fact'],
  'link-relation-conflict': ['hygiene', 'fact'],
  'no-outgoing-links': ['hurts-ranking-ctr-or-agent-use', 'fact'],
};

/** Every id that carries words, for the test that pins the set. */
export const WRITTEN_IDS = Object.freeze(Object.keys(WRITTEN).sort());

/**
 * THE FINDINGS A DRAFT CAN ACTUALLY FIX (S19).
 *
 * The agent writes COPY: a title, a meta description, an H1, the words on a
 * page. That is the whole list. Everything else on a crawl — a 500, a
 * redirect loop, a certificate, a robots.txt rule, a page that takes nine
 * seconds — is a change to the site's code, its server or its configuration,
 * and no amount of writing fixes it.
 *
 * WHY THE FLAG IS HERE AND NOT DERIVED. "Can the agent fix this?" is answered
 * by a person reading the finding and deciding, once, in the place the words
 * live. Derived from the impact class it would be wrong (`missing-title`
 * blocks nothing and is writable; `uses-frames` hurts ranking and is not);
 * derived from the check kind it would be wrong the same way. So it is a list,
 * and a finding not on it is one the owner is told about rather than offered a
 * draft for — which is the honest half of "Write the fix" existing at all.
 *
 * THE COST OF GETTING IT WRONG points one way: a writable flag on something
 * copy cannot fix produces a draft that changes words on a page whose real
 * defect is untouched, and an owner who merges it believes it is handled.
 * A missing flag only means one more thing he does himself.
 */
const WRITABLE = new Set([
  // The three blocks a draft writes, and the findings that are exactly them.
  'missing-title', 'title-too-long', 'title-too-short', 'title-duplicate',
  'missing-meta-description', 'meta-description-too-long',
  'meta-description-too-short', 'duplicate-description',
  'missing-h1',
  // The page's own words, which is the fourth thing a draft writes.
  'thin-content', 'hard-to-read',
  // NOT `missing-alt-attribute`, though alt text is copy. `draftsFromContentDraft`
  // emits title, meta_description and h1 blocks and nothing else, so offering
  // "Review fix" on it opened a draft that could not touch the defect. It goes
  // back in the set the day an alt block exists, not before.
]);

/** Can a copy draft fix this finding? False for an id the table does not
 *  know — we do not offer to write for a finding we have no words for. */
export function isWritable(id) {
  return WRITABLE.has(id) || WRITABLE.has(ALIASES[id] ?? '');
}

/** The ids a draft can fix, for the test that pins the set. */
export const WRITABLE_IDS = Object.freeze([...WRITABLE].sort());

/**
 * The room's spelling → the crawler's, for the ids that are the same finding
 * under two names. Both keys resolve to ONE row, so a caller in either
 * vocabulary gets the same words.
 */
const ALIASES = {
  'images-missing-alt': 'missing-alt-attribute',
  'duplicate-title': 'title-duplicate',
  'duplicate-meta-description': 'duplicate-description',
  'invalid-structured-data': 'structured-data-parse-error',
  'no-structured-data': 'missing-structured-data',
  'irrelevant-keywords': 'irrelevant-meta-keywords',
  'mixed-content-links': 'outbound-http-links', // an https page LINKING to http (S49: mixed content is a subresource)
  'deep-page': 'high-crawl-depth',
};

/**
 * One row of the table.
 *
 * @typedef {object} CopyRow
 * @property {string} id
 * @property {string | null} title
 * @property {string | null} why
 * @property {string | null} howToFix
 * @property {string | null} impactClass
 * @property {string | null} kind
 * @property {boolean} verified
 * @property {boolean} writable
 */

/** One blank row: the table knows the id and has nothing honest to say.
 *  Frozen, because `copyTable()` hands out the module's own singleton and an
 *  unfrozen row lets any caller set `verified = true` for the whole process. */
function blankRow(id) {
  return Object.freeze({
    id,
    title: null,
    why: null,
    howToFix: null,
    impactClass: null,
    kind: null,
    verified: false,
    // A finding we have no words for is not one we offer to write for.
    writable: false,
  });
}

function writtenRow(id, [impactClass, kind, descriptorId]) {
  const descriptor = describeIssue(descriptorId ?? id);
  // NOT A FALLBACK TO BLANK. "We chose to say nothing about this id" and "the
  // descriptor id above is a typo" would otherwise be the same observable
  // state, and every blank-row assertion would still pass while the finding
  // quietly stopped rendering.
  if (!descriptor) {
    throw new Error(`copy-table: no descriptor for ${descriptorId ?? id} (row ${id})`);
  }
  return Object.freeze({
    id,
    title: descriptor.title,
    why: descriptor.explanation,
    howToFix: descriptor.howToFix,
    impactClass,
    kind,
    verified: kind === 'fact' || HARNESS_SCORED.has(id), // decision 7; harness-scored.js
    // S19 — whether the agent can fix this by writing, which decides whether
    // the item carries "Write the fix" or only "How to fix".
    writable: WRITABLE.has(id),
  });
}

/**
 * THE KEY SET IS NOT DERIVED FROM THE CONTRACT FILE, and that is the whole
 * point of `copy-table-acknowledged.json`.
 *
 * Building the table by mapping `crawler-issues.json` would make the contract
 * test unfalsifiable: regenerating the snapshot would grow a blank row for
 * every new crawler id, and `missingCopy(crawlerIssues.ids)` would be `[]` by
 * construction forever. The two lists are kept apart on purpose — one
 * generated from the crawler, one hand-acknowledged here — so the test compares
 * them and goes red the first time a crawler release adds a finding.
 *
 * A null prototype because `missingCopy` answers about arbitrary strings: on a
 * plain object, `'constructor' in TABLE` is true and the id would report as
 * covered while `copyFor` handed back a function.
 */
/** @type {{ readonly [id: string]: CopyRow }} */
const TABLE = (() => {
  /** @type {{ [id: string]: CopyRow }} */
  const rows = Object.create(null);
  for (const id of acknowledged.blank) rows[id] = blankRow(id);
  for (const id of WRITTEN_IDS) rows[id] = writtenRow(id, WRITTEN[id]);
  // The alias points at the same object, not a copy: one row, two spellings.
  for (const [roomId, crawlerId] of Object.entries(ALIASES)) rows[roomId] = rows[crawlerId];
  return Object.freeze(rows);
})();

/** The whole table. Keys are crawler ids, plus the room's own spellings.
 *  @returns {{ readonly [id: string]: CopyRow }} */
export function copyTable() {
  return TABLE;
}

/** One row, or undefined for an id neither vocabulary contains.
 *  @param {string} id
 *  @param {string} [proof] the crawler's mark on the finding, if any: "not-yet-proven" reads the fact (CVL-444 S22)
 *  @returns {CopyRow | undefined} */
export const copyFor = (id, proof) => withProof(TABLE[id], id, proof);

/**
 * WHETHER THIS FINDING TYPE MAY REACH A CUSTOMER SCREEN.
 *
 * TWO GATES, AND THEY ANSWER DIFFERENT QUESTIONS (S10).
 *
 *   THE COPY TABLE says the WORDING has been reviewed: that the sentence an
 *   owner reads describes what the check actually measures. That is a fact
 *   about this repository, and it is what `verified` has meant since S1.
 *
 *   THE BUILD VERDICT says the CHECK has been PROVEN — that the crawler build
 *   which produced this crawl scored the type against the corpus with no false
 *   positive, no miss and no unproven negative. That is a fact about the
 *   crawler, it travels on every crawl's payload, and the copy table cannot
 *   answer it: a wording signed off in August says nothing about a check that
 *   regressed in October.
 *
 * SO BOTH, AND THE SECOND ONE IS WHY THIS TAKES AN ARGUMENT. A REGRESSING
 * BUILD HIDES ITS OWN TYPES ON ITS OWN CRAWLS, with no commit here and no
 * deploy — the claim goes away because the evidence for it did, which is the
 * only order that is ever safe.
 *
 * A CRAWL THAT CARRIES NO VERDICT IS NOT REFUSED. Every crawl stored before
 * S10 has none, and a gate that hid every finding on every historical crawl
 * would be a blank room rather than a careful one. The copy table alone then
 * decides, which is exactly where this stood the day before.
 *
 * @param {string} id
 * @param {{ verifiedTypes?: string[] } | null} [build] the `crawler` block off
 *   the crawl payload. Absent or malformed means "this crawl did not say",
 *   never "nothing is verified".
 */
export function rendersInRoom(id, build) {
  if (TABLE[id]?.verified !== true) return false;
  const verified = build?.verifiedTypes;
  if (!Array.isArray(verified)) return TABLE[id].kind === 'fact'; // S13: no verdict, no threshold
  return verified.includes(id);
}

/**
 * THE CONTRACT GATE. The ids in `sent` that the table has no row for. An empty
 * array is the only passing answer; anything else is a producer that moved
 * ahead of the words.
 */
/** @param {string[]} sent
 *  @returns {string[]} */
export function missingCopy(sent) {
  return [...new Set(sent)].filter((id) => !Object.hasOwn(TABLE, id)).sort();
}
/** pp1012 QA-089: an issue's one name in the room (row, drawer, copied text): the reviewed title, else the crawl's. */
export const issueTitle = (issue) => copyFor(issue?.issueId, issue?.proof)?.title ?? issue?.title ?? '';
