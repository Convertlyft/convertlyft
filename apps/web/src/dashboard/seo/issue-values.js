// With its extension: the share route (seo-share-report.mjs) imports this file
// in Node, where a relative import must name its file (S30).
import { pathOf } from './labels.js';

/**
 * THE VALUE BEHIND A FINDING, ON ONE PAGE (crawler S22).
 *
 * THE FALLBACK SINCE S22 PART 2. The crawler now keeps the value where it
 * decides each finding and sends it on the issue (`evidence`); issue-card.js
 * prints that first. These readers answer only for a crawl stored before it
 * did, or an address it kept nothing for.
 *
 * "Title too long" is a claim; "“About the Old Town Bakery, its bakers…”" is
 * the thing the owner goes and changes. The issue card prints,
 * beside each address, the value on that page that the finding is about — and
 * that value is READ, never worked out: every reader below takes one field of
 * [removed when published: a note that named a real site or a private business detail]
 * /api/crawl/native-pages and kept whole in `seo_audit_runs.pages`) and quotes
 * it. No reader computes a length, compares a threshold or decides whether the
 * check should have fired: the crawler did that, and a second opinion here is
 * how a room ends up disagreeing with its own crawl.
 *
 * ONE RULE FOR EVERY READER: THE FIELD THAT FIRED IT, OR NOTHING. Wave 9 of the
 * crawler is the lesson — a slow-page finding quoted the page's LCP when the
 * check reads total load time, and a reader who checked the number called a
 * true finding false. So a reader quotes a field only where that field is the
 * one the crawler's check reads (named per family below, against
 * src/audit/checks.ts), and answers NULL when the row does not carry it: the
 * card then says the value is not recorded, which is a smaller claim than a
 * wrong one. An id with no reader is the same: the crawler keeps no single
 * value for it on the row (an AMP validator message, a WebMCP tool, a sitemap
 * entry), and the card says so rather than picking something nearby.
 *
 * ABSENCE IS A VALUE. "No H1" is exactly what the page holds, and the reader
 * confirms it off the row's own field before saying it — a row whose title is
 * present answers null for missing-title, never "no title".
 */

const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const quoted = (s) => `“${s}”`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Text with its stored length beside it: the crawler's count, never ours. */
function withLength(value, length) {
  const t = text(value);
  if (!t) return null;
  const n = num(length);
  return n === null ? quoted(t) : `${quoted(t)}, ${plural(n, 'character')}`;
}

/** Where a URL points, as the row's own page would read it: a path on the
 *  same site, the whole address on another. */
function where(url, from) {
  try {
    return new URL(url).origin === new URL(from).origin ? pathOf(url) : url;
  } catch {
    return String(url);
  }
}

/**
 * A reader, and what it reads. `reads` names the row fields it quotes
 * (`checks.<key>` for a check value), so the test can hold every reader to the
 * crawler's REAL rows — a renamed key fails there instead of reading "not
 * recorded" forever — and `fires` is a patch to a row under which the reader
 * must answer, so a reader that quotes the wrong field is caught too.
 */
const reader = (fn, reads, fires) => Object.freeze(Object.assign(fn, { reads, fires }));

/** A row field that is a number above 0, as a counted noun. The crawler's
 *  count keys fire on more than zero (issues.ts issueForCheck), so a 0 or a
 *  null here is a row that does not carry this finding's count: no value. */
const counted = (key, one, many) => reader((row) => {
  const n = num(row?.checks?.[key]);
  return n !== null && n > 0 ? plural(n, one, many) : null;
}, [`checks.${key}`], { checks: { [key]: 3 } });

/** An absence, confirmed off the row: `key` holds `when` on a page that lacks it. */
const absent = (key, when, words) =>
  reader((row) => (row?.checks?.[key] === when ? words : null), [`checks.${key}`], { checks: { [key]: when } });

/** An absence of a stored field, confirmed by the check that raised it. */
const missing = (field, key, when, words) => reader(
  (row) => (text(row?.[field]) === null && row?.checks?.[key] === when ? words : null),
  [field, `checks.${key}`], { [field]: null, checks: { [key]: when } },
);

/**
 * The elements axe named for these rules on this page (`axeViolations`, the
 * CSS selectors of each offending node, in document order). The crawler raises
 * the finding from `axe_<rule>` keys over exactly these rules (issues.ts
 * CHECK_TO_ISSUE), so the rule list is the finding's own.
 */
const elements = (...rules) => reader((row) => {
  const nodes = (Array.isArray(row?.axeViolations) ? row.axeViolations : [])
    .filter((v) => rules.includes(v?.id))
    .flatMap((v) => (Array.isArray(v?.nodes) ? v.nodes : []))
    .map((n) => (typeof n === 'string' ? n : Array.isArray(n?.target) ? n.target.join(' ') : null))
    .filter(Boolean);
  if (nodes.length === 0) return null;
  const shown = nodes.slice(0, 3).join(', ');
  return nodes.length > 3 ? `${plural(nodes.length, 'element')}: ${shown}, …` : `${plural(nodes.length, 'element')}: ${shown}`;
}, ['axeViolations'], { axeViolations: [{ id: rules[0], nodes: ['#fired'] }] });

// ── the families, each against the field its check reads ─────────────────
// Titles: `title_*` read the first head <title>'s trimmed text, stored as
// `title`. QUOTED WITHOUT ITS LENGTH: too long and too short also fire on the
// width the text sets at in a result (`title_over_561_px`, `title_below_200_px`
// in checks.ts — "the pixel measurement IS the rule"), which the row does not
// store, so a character count beside it could be a number that did not fire
// it: a wide 52-character title under "Title too long".
const title = reader((row) => (text(row?.title) ? quoted(text(row.title)) : null), ['title'], { title: 'A title' });
// Descriptions: `description_*` read meta[name=description]'s content, stored
// as `description`. Without its length, for the same reason (`description_
// over_985_px`, `description_below_400_px`).
const description = reader(
  (row) => (text(row?.description) ? quoted(text(row.description)) : null), ['description'], { description: 'A description' },
);
// The first <h1>: `h1_too_long` is its trimmed length and nothing else, stored
// as h1_length, so here the length IS the number that fired it.
const h1 = reader(
  (row) => withLength(row?.h1, row?.checks?.h1_length), ['h1', 'checks.h1_length'], { h1: 'A heading', checks: { h1_length: 9 } },
);
// The answer the server gave, which is what is_4xx_code / is_5xx_code read.
const status = reader((row) => (num(row?.statusCode) ? `answered ${row.statusCode}` : null), ['statusCode'], { statusCode: 404 });
// Every page this crawler counted words on stores the count it judged by.
const words = reader(
  (row) => (num(row?.checks?.word_count) === null ? null : plural(row.checks.word_count, 'word')),
  ['checks.word_count'], { checks: { word_count: 120 } },
);
// Flesch reading ease over the main text: the score the band was read from.
const readingEase = reader((row) => {
  const n = num(row?.checks?.readability_score);
  return n === null ? null : `reading-ease score ${Math.round(n * 10) / 10}`;
}, ['checks.readability_score'], { checks: { readability_score: 31.2 } });
/** The hops, as stored: `redirectChain` is every address the request passed
 *  through, the first one this page's own. */
const chain = reader((row) => {
  const hops = Array.isArray(row?.redirectChain) ? row.redirectChain.filter((u) => typeof u === 'string') : [];
  if (hops.length < 2) return null;
  return `${plural(hops.length - 1, 'redirect')}: ${hops.map((u) => where(u, row.url)).join(' → ')}`;
}, ['redirectChain'], { redirectChain: ['https://shop.test/a', 'https://shop.test/b'] });
/** Where the request came to rest (`finalUrl`), which after a chain is the
 *  LAST hop, not the first — so it is said as where it ends. */
const redirectsTo = reader((row) => {
  const to = text(row?.finalUrl);
  return to && to !== row?.url ? `redirects, ending at ${where(to, row.url)}` : null;
}, ['finalUrl'], { finalUrl: 'https://shop.test/elsewhere' });

/**
 * Issue id → reader. Only ids whose value the stored row carries; every other
 * id reads "not recorded" on the card. tests/seo-issue-card.test.ts holds
 * every one to the crawler's real rows (each field it `reads` is on them, and
 * it answers under its `fires` patch), and fails on an id the copy table does
 * not know.
 */
export const VALUE_READERS = Object.freeze({
  'title-too-long': title,
  'title-too-short': title,
  'title-duplicate': title,
  'title-outside-head': title,
  'title-same-as-h1': title,
  'missing-title': missing('title', 'no_title', true, 'no title'),

  'meta-description-too-long': description,
  'meta-description-too-short': description,
  'duplicate-description': description,
  'description-outside-head': description,
  'missing-meta-description': missing('description', 'no_description', true, 'no meta description'),

  'h1-too-long': h1,
  'h1-duplicate': h1,
  'missing-h1': missing('h1', 'no_h1_tag', true, 'no H1'),
  'missing-h2': absent('no_h2', true, 'no H2'),
  'missing-canonical': missing('canonical', 'has_canonical', false, 'no canonical'),
  'missing-doctype': absent('no_doctype', true, 'no doctype'),
  'missing-favicon': absent('no_favicon', true, 'no favicon'),
  'missing-lang-attr': absent('has_lang_attr', false, 'no lang attribute on the page'),
  'no-charset-declared': absent('no_encoding_meta_tag', true, 'no character set declared'),
  'missing-structured-data': absent('has_structured_data', false, 'no structured data'),

  'broken-page': status,
  'server-error': status,
  'redirect-chain': chain,
  'redirect-loop': chain,
  'redirected-page': redirectsTo,

  'thin-content': words,
  'huge-page': words,
  'readability-difficult': readingEase,
  'hard-to-read': readingEase,
  'missing-alt-attribute': counted('missing_alt_attribute', 'image with no alt attribute', 'images with no alt attribute'),
  'alt-text-over-100': counted('alt_text_over_100_chars', 'image whose alt text is over 100 characters', 'images whose alt text is over 100 characters'),
  'links-without-anchor-text': counted('links_without_anchor_text', 'link with no text', 'links with no text'),
  'non-descriptive-anchor-text': counted('non_descriptive_anchor_text', 'link whose text says nothing about where it goes', 'links whose text says nothing about where they go'),
  'internal-nofollow-links': counted('internal_nofollow_links', 'nofollow link to this site', 'nofollow links to this site'),
  'spelling-errors': counted('spelling_errors', 'possible spelling mistake', 'possible spelling mistakes'),
  'structured-data-microdata-error': counted('microdata_errors', 'microdata error'),
  'structured-data-rdfa-error': counted('rdfa_errors', 'RDFa error'),
  'structured-data-vocabulary-error': counted('structured_data_vocabulary_errors', 'vocabulary error'),

  // Accessibility, from the browser's own audit: the rules each id is raised from.
  'a11y-area-no-alt': elements('area-alt'),
  'a11y-aria-required-attr-missing': elements('aria-required-attr'),
  'a11y-aria-role-deprecated': elements('aria-deprecated-role'),
  'a11y-aria-role-invalid': elements('aria-roles'),
  'a11y-aria-role-not-allowed': elements('aria-allowed-role'),
  'a11y-aria-structure-broken': elements('aria-required-parent', 'aria-required-children'),
  'a11y-aria-widget-unnamed': elements('aria-dialog-name', 'aria-treeitem-name', 'aria-meter-name', 'aria-progressbar-name', 'aria-tooltip-name'),
  'a11y-autocomplete-invalid': elements('autocomplete-valid'),
  'a11y-blink': elements('blink'),
  'a11y-broken-list': elements('list', 'listitem', 'dlitem', 'definition-list'),
  'a11y-element-lang-invalid': elements('element-lang-valid'),
  'a11y-empty-table-header': elements('empty-table-header'),
  'a11y-label-title-only': elements('label-title-only'),
  'a11y-object-no-alt': elements('object-alt'),
  'a11y-presentation-role-conflict': elements('presentation-role-conflict'),
  'a11y-role-img-unnamed': elements('role-img-alt', 'svg-img-alt'),
  'a11y-role-text-focusable': elements('aria-text'),
  'a11y-table-duplicate-name': elements('table-duplicate-name'),
  'a11y-table-headers-attr-invalid': elements('td-headers-attr'),
  'a11y-table-scope-invalid': elements('scope-attr-valid'),
  'empty-buttons': elements('button-name', 'aria-command-name', 'input-button-name'),
});

/**
 * The value on this page behind finding `id`, or null when the crawler's row
 * does not carry one — never a guess, never a blank string.
 *
 * @param {string} id the crawler's issue id
 * @param {object | undefined} row the stored native row for the page
 * @returns {string | null}
 */
export function offendingValue(id, row) {
  if (!row || typeof row !== 'object' || !Object.hasOwn(VALUE_READERS, id)) return null;
  const value = VALUE_READERS[id](row);
  return typeof value === 'string' && value !== '' ? value : null;
}
