import { CLASSIFIER_CHIP } from '../internals/evidence';
import { judgementMayAct, pageLanguage } from '../../../../../packages/db/src/insight/judgement-languages';
import { pathLocale } from '../../../../../packages/db/src/insight/page-intent';
import { copyFor, rendersInRoom } from './copy-table';
import { renderNote } from './audit-native';
import { NO_TYPE_YET, OR_WORD, inTypeOrder, pageTypeName } from '../internals/pageTypesCopy';

/**
 * S23 — THE EXPERT LAYER'S URL GRID: EVERY COLUMN THE CRAWL STORED, ONE PAGE
 * OF ROWS AT A TIME.
 *
 * The owner's view reads a bounded set of a crawl's rows and draws a table of
 * eleven columns over them. The SEO professional wants the other thing: every
 * [removed when published: a note that named a real site or a private business detail]
 * each. Neither fits in a browser at once, so neither is ever loaded at once:
 * the grid asks the room's one door (GET /seo/audit/rows, S50) for ONE PAGE —
 * filtered, sorted and paged on the crawler — and renders that page and
 * nothing else. The next page is the crawler's cursor; the one before it is
 * the cursor this grid remembers (`pager*` below).
 *
 * EVERY COLUMN THE CRAWL STORED. The crawler's row is its `pages` columns
 * [removed when published: a note that named a real site or a private business detail]
 * is a column here, in the room's words, with three exceptions said rather
 * than hidden:
 *   - `links` / `linkRecords` are one list; the grid counts it and the row
 *     panel lists it;
 *   - `headers`, `resources` and `axeViolations` are lists; the grid counts
 *     them and the row panel lists them;
 *   - `checks` is the page's answer to every check in the catalogue, ~480 of
 *     them under the crawler's internal names. It is not one column a reader
 *     can use, and an answer under an internal name is exactly how a check
 *     that has not been proven reaches a customer as advice. So it reaches the
 *     grid as what it means: the checks that could not run (a count), the
 *     model's answers (with their chip), the served-versus-rendered
 *     comparisons and the findings' values — each behind the same two gates
 *     as every finding.
 *
 * THE MODEL'S ANSWERS ARE NOT FINDINGS. `judged_*` keys are a page classifier
 * answering a question; they show as columns with CLASSIFIER_CHIP and raise nothing.
 * `page_type_*` is NOT a model answer — the crawler read it off the page (the
 * origin's root, a declared schema.org type) — so a page type read that way
 * [removed when published: a note that named a real site or a private business detail]
 * src/audit/page-type.ts names the two families).
 */

/** Rows a grid page holds. Well under the door's 500, so a page draws fast. */
export const GRID_PAGE = 100;

/* [removed when published: a note that named a real site or a private business detail] */
export const SERVER_SORTS = Object.freeze(['row', 'url', 'status', 'depth', 'load', 'ttfb', 'title_length', 'description_length']);

/** Groups the reader switches on and off. Two are on by default. */
export const COLUMN_GROUPS = Object.freeze([
  { key: 'address', label: 'Address and response', on: true },
  { key: 'content', label: 'Title and headings', on: true },
  { key: 'speed', label: 'Speed', on: false },
  { key: 'links', label: 'Links and files', on: false },
  { key: 'browser', label: 'Browser', on: false },
  { key: 'model', label: 'Estimates', on: false },
]);

export const NOT_MEASURED = 'not measured';
export const NOT_RECORDED = 'not recorded';

const yesNo = (v) => (v === true ? 'yes' : v === false ? 'no' : NOT_RECORDED);
const listCount = (v) => (Array.isArray(v) ? v.length : null);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * [removed when published: a note that named a real site or a private business detail]
 * CVL-444 S33 (owner D2: CVL's 17 types are the one vocabulary): every label names one, article and search too,
 * so a page typed by an old crawl shows the same name the store would give it.
 */
const LEGACY_TYPES = Object.freeze({
  home: 'home', product: 'product', category: 'category_listing', article: 'blog_post', contact: 'contact', about: 'about',
  legal: 'legal', search: 'search', other: 'other',
});

/**
 * The page type of a row. PT5: THE STORE FIRST. The rows door joins page_types at read time and
 * hands each row `pageType` — `{type, status, candidates, notSortedReason, facts}`, or null when
 * the workspace has a store and this page has no row in it yet (read as Not sorted yet: not read
 * yet). Only a row with NO `pageType` key (a workspace whose crawls were never typed) falls back to
 * the crawler's legacy keys, in the same grammar: a label that names one of the types is that
 * type, Estimated (no owner confirmed it); anything else is no type and no status.
 */
export function pageTypeOf(row) {
  if (row && typeof row === 'object' && Object.hasOwn(row, 'pageType')) {
    const p = row.pageType && typeof row.pageType === 'object' ? row.pageType : null;
    if (!p) return { store: true, type: null, status: 'not_sorted', notSortedReason: 'not_read_yet', candidates: null, facts: {}, label: null };
    // Fixed type order, whatever order they came in: nothing says which reading came from where.
    const candidates = Array.isArray(p.candidates) ? inTypeOrder(p.candidates) : null;
    // PT24: one of the owner's own types shows its name; `type` stays the built-in one it sits under.
    const label = p.type ? (p.customType?.name || pageTypeName(p.type))
      : candidates ? candidates.map(pageTypeName).filter(Boolean).join(` ${OR_WORD} `) : null;
    return {
      store: true, type: p.type ?? null, status: p.status, notSortedReason: p.notSortedReason ?? null,
      candidates, facts: p.facts && typeof p.facts === 'object' ? p.facts : {}, label: label || null,
      // PT9: who set a Confirmed type, for "set by you / your rule / <teammate> / <app>".
      setBy: p.setBy ?? null, setByUser: p.setByUser ?? null, setByLabel: p.setByLabel ?? null,
      customType: p.customType ?? null,
    };
  }
  const c = row?.checks && typeof row.checks === 'object' ? row.checks : {};
  let type = null;
  for (const prefix of ['judged_page_type_', 'page_type_']) {
    const keys = Object.keys(c).filter((k) => k.startsWith(prefix));
    if (keys.length === 0) continue;
    const hit = keys.find((k) => c[k] === true);
    type = hit ? (LEGACY_TYPES[hit.slice(prefix.length)] ?? null) : null;
    break;
  }
  return {
    store: false, type, status: type ? 'estimated' : null, notSortedReason: null,
    candidates: null, facts: {}, label: type ? pageTypeName(type) : null,
  };
}

/**
 * The words beside the chip: the type name; "—" for a row with a status but no name (its chip says
 * why — never "No type yet" beside Not sorted yet or Needs you); "No type yet" only where no chip is.
 */
export function pageTypeText(t) {
  if (t.label) return t.label;
  return t.status ? '—' : NO_TYPE_YET;
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * the key, and the word for each side of it. Absent is "not asked" — the
 * crawler asks only where its own rule fired — and null is "not answered".
 * CVL-382: soft-404 and title were re-asked under new keys (`_v2`); a crawl from
 * before that carries only the old key (`was`), read when the new one is absent.
 */
export const JUDGEMENTS = Object.freeze([
  { key: 'judged_thin', label: 'Content', yes: 'thin', no: 'complete' },
  { key: 'judged_soft_404_v2', was: 'judged_soft_404', label: 'Not-found page', yes: 'says it is missing', no: 'a real page' },
  { key: 'judged_noindex_accidental', label: 'noindex', yes: 'looks accidental', no: 'looks deliberate' },
  { key: 'judged_title_unrelated_v2', was: 'judged_title_unrelated', label: 'Title', yes: 'unrelated to the page', no: 'describes the page' },
]);

function judgementText(checks, j, row) {
  const key = checks && !Object.hasOwn(checks, j.key) && j.was && Object.hasOwn(checks, j.was) ? j.was : j.key;
  if (!checks || !Object.hasOwn(checks, key)) return 'not asked';
  const v = checks[key];
  const said = v === true ? j.yes : v === false ? j.no : null;
  if (said === null) return 'not answered';
  // CVL-444 S3 (D26): in a language with no measured bar the answer is shown, marked; it never acts.
  return judgementMayAct(pageLanguage(row?.pageFacts?.lang, pathLocale(row?.url ?? ''))) ? said : `${said} (may be wrong: not yet checked in this language)`;
}

/** The chip a modelled column carries, said once, so no column invents its own. */
export const MODEL_CHIP = CLASSIFIER_CHIP;

/**
 * Every column. `value` is the cell's text (or null for "not measured"), and
 * `sort` names the crawler's sort when the column has one: a column without
 * one cannot be ordered, because ordering one page of a crawl is not ordering
 * the crawl.
 */
export const GRID_COLUMNS = Object.freeze([
  { key: 'rowSeq', group: 'address', label: 'Crawl order', sort: 'row', align: 'right', value: (r) => num(r.rowSeq) },
  { key: 'url', group: 'address', label: 'Address', sort: 'url', value: (r) => r.url ?? null, wide: true },
  // PT5: on by default, beside the address — the type name, its status chip beside it.
  { key: 'pageType', group: 'address', label: 'Page type', value: (r) => pageTypeText(pageTypeOf(r)) },
  { key: 'resourceType', group: 'address', label: 'Kind', value: (r) => r.resourceType ?? null },
  { key: 'statusCode', group: 'address', label: 'Status', sort: 'status', align: 'right', value: (r) => num(r.statusCode) },
  { key: 'finalStatus', group: 'address', label: 'Final status', align: 'right', value: (r) => num(r.finalStatus) },
  { key: 'finalUrl', group: 'address', label: 'Ends at', value: (r) => (r.finalUrl && r.finalUrl !== r.url ? r.finalUrl : r.finalUrl ? 'itself' : null), wide: true },
  { key: 'redirectHops', group: 'address', label: 'Redirects followed', align: 'right', value: (r) => num(r.redirectHops) },
  { key: 'redirectChain', group: 'address', label: 'Redirect chain', value: (r) => (Array.isArray(r.redirectChain) ? (r.redirectChain.length ? r.redirectChain.join(' → ') : 'none') : null), wide: true },
  { key: 'depth', group: 'address', label: 'Clicks from start', sort: 'depth', align: 'right', value: (r) => num(r.depth) },
  { key: 'referrer', group: 'address', label: 'First linked from', value: (r) => r.referrer ?? null, wide: true },
  { key: 'discoveredVia', group: 'address', label: 'Found via', value: (r) => r.discoveredVia ?? null },
  { key: 'fromSitemap', group: 'address', label: 'In a sitemap', value: (r) => yesNo(r.fromSitemap) },
  { key: 'blockedByRobots', group: 'address', label: 'Blocked by robots.txt', value: (r) => yesNo(r.blockedByRobots) },
  { key: 'robotsRule', group: 'address', label: 'robots.txt rule', value: (r) => r.robotsRule ?? null },
  { key: 'bodyAudited', group: 'address', label: 'Page read', value: (r) => yesNo(r.bodyAudited) },
  { key: 'error', group: 'address', label: 'Fetch error', value: (r) => r.error ?? 'none' },
  { key: 'headers', group: 'address', label: 'Response headers', align: 'right', value: (r) => (r.headers && typeof r.headers === 'object' ? Object.keys(r.headers).length : null) },
  {
    key: 'unmeasured', group: 'address', label: 'Checks not run', align: 'right',
    // A COUNT, NOT A PASS: "12 checks could not run here" is a different
    // sentence from "nothing was wrong".
    value: (r) => (r.checks && typeof r.checks === 'object' ? Object.values(r.checks).filter((v) => v === null).length : null),
  },

  { key: 'title', group: 'content', label: 'Title', value: (r) => r.title ?? null, wide: true },
  { key: 'titleLength', group: 'content', label: 'Title length', sort: 'title_length', align: 'right', value: (r) => num(r.titleLength) },
  { key: 'description', group: 'content', label: 'Description', value: (r) => r.description ?? null, wide: true },
  { key: 'descriptionLength', group: 'content', label: 'Description length', sort: 'description_length', align: 'right', value: (r) => num(r.descriptionLength) },
  { key: 'h1', group: 'content', label: 'H1', value: (r) => r.h1 ?? null, wide: true },
  { key: 'canonical', group: 'content', label: 'Canonical', value: (r) => r.canonical ?? null, wide: true },
  { key: 'templateId', group: 'content', label: 'Layout', value: (r) => r.templateId ?? null },

  { key: 'load', group: 'speed', label: 'Load (ms)', sort: 'load', align: 'right', value: (r) => num(r.timing?.totalMs) },
  { key: 'ttfb', group: 'speed', label: 'First byte (ms)', sort: 'ttfb', align: 'right', value: (r) => num(r.timing?.ttfbMs) },
  // Crawler S5 — the same page asked again ALONE after the crawl (the slow
  // verdicts are drawn from this); blank when it was never slow enough to re-ask.
  { key: 'ttfbQuiet', group: 'speed', label: 'First byte, re-checked alone (ms)', align: 'right', value: (r) => num(r.checks?.ttfb_quiet_ms) },
  { key: 'lcp', group: 'speed', label: 'Largest paint (ms)', align: 'right', value: (r) => num(r.timing?.lcpMs) },
  { key: 'cls', group: 'speed', label: 'Layout shift', align: 'right', value: (r) => num(r.timing?.cls) },
  { key: 'tbt', group: 'speed', label: 'Blocking time (ms)', align: 'right', value: (r) => num(r.timing?.tbtMs) },
  { key: 'transfer', group: 'speed', label: 'Transferred (bytes)', align: 'right', value: (r) => num(r.timing?.transferBytes) },
  { key: 'settle', group: 'speed', label: 'Settled after (ms)', align: 'right', value: (r) => num(r.timing?.settleMs) },
  { key: 'probe', group: 'speed', label: 'Probe (ms)', align: 'right', value: (r) => num(r.timing?.probeMs) },

  // Outlinks of a row the crawler never opened a document for are "not
  // measured", never 0: "links to nothing" is a finding, "not read" is not.
  { key: 'links', group: 'links', label: 'Links out', align: 'right', value: (r) => (r.bodyAudited === false ? null : listCount(r.links)) },
  { key: 'resources', group: 'links', label: 'Files referenced', align: 'right', value: (r) => (r.bodyAudited === false ? null : listCount(r.resources)) },
  {
    key: 'axe', group: 'links', label: 'Accessibility rule failures', align: 'right',
    // axe runs only where a browser loaded the page: an empty list from a
    // page no browser loaded is "not measured", never "none".
    value: (r) => (listCount(r.axeViolations) > 0 ? listCount(r.axeViolations) : r.renderDecision === 'rendered' ? 0 : null),
  },
  { key: 'webmcp', group: 'links', label: 'WebMCP', value: (r) => (typeof r.webmcp?.line === 'string' ? r.webmcp.line : null), wide: true },

  { key: 'render', group: 'browser', label: 'Browser', value: (r) => renderNote(r.renderDecision, r.renderReason)?.short ?? NOT_RECORDED },
  { key: 'renderDiffers', group: 'browser', label: 'Changed by scripts', value: (r, ctx) => servedAndRendered(r, ctx?.crawler).summary },

  ...JUDGEMENTS.map((j) => ({ key: j.key, group: 'model', label: j.label, value: (r) => judgementText(r.checks, j, r), modelled: () => true })),
]);

/** The columns of the groups switched on, in catalogue order. */
export function visibleColumns(on) {
  const groups = new Set(on);
  return GRID_COLUMNS.filter((c) => c.key === 'url' || groups.has(c.group));
}

/** A cell's text: the value, or the words for "not measured". Never a zero for nothing. */
export function cellText(column, row, ctx) {
  const v = column.value(row, ctx);
  if (v === null || v === undefined || v === '') return NOT_MEASURED;
  return typeof v === 'number' ? v.toLocaleString('en-US') : String(v);
}

// ── the pager ─────────────────────────────────────────────────────────

/**
 * The cursors this grid has walked. `cursors[i]` is the `after` that page i
 * was read with (null for the first), so Previous is the one before, and the
 * crawler's own `next` is Next. A new sort or filter starts again at page 0:
 * a cursor is a position in ONE order, and the crawler refuses it in another.
 */
export const pagerStart = () => ({ cursors: [null], index: 0 });
export function pagerNext(state, next) {
  if (typeof next !== 'string' || next === '') return state;
  return { cursors: [...state.cursors.slice(0, state.index + 1), next], index: state.index + 1 };
}
export function pagerPrev(state) {
  return state.index === 0 ? state : { ...state, index: state.index - 1 };
}
/* [removed when published: a note that named a real site or a private business detail] */
export function rangeText(state, shown, total) {
  if (!Number.isFinite(total)) return '';
  if (total === 0) return 'No row matches.';
  const from = state.index * GRID_PAGE + 1;
  return `Rows ${from.toLocaleString('en-US')}–${(from + shown - 1).toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;
}

/** The door's query for one page. Only the pager's own parameters, only when set. */
export function gridQuery({ ws, run, after, sort, dir, filters = {} }) {
  const q = new URLSearchParams({ ws, run, limit: String(GRID_PAGE) });
  if (after) q.set('after', after);
  if (sort && sort !== 'row') q.set('sort', sort);
  if (dir && dir !== 'asc') q.set('dir', dir);
  for (const key of ['issue', 'status', 'documents', 'q', 'template']) {
    const v = filters[key];
    if (typeof v === 'string' && v.trim() !== '') q.set(key, v.trim());
  }
  return q;
}

/**
 * The refusal the door gave, as one sentence for the screen — the door's own
 * reason where it gave one. Never "no rows": a refusal is not an empty crawl.
 */
export function refusalLine(status, body) {
  if (typeof body?.reason === 'string' && body.reason) return body.reason;
  if (status === 404) return 'This crawl is not one this workspace can read.';
  if (status === 400) return 'The crawler did not accept that filter.';
  return 'The crawler did not hand back these rows just now. Nothing about the site was concluded from that.';
}

// ── one row, opened ───────────────────────────────────────────────────

/**
 * SERVED VERSUS RENDERED, ON ONE PAGE (crawler S19).
 *
 * The crawler loads some pages in a browser and holds what the browser built
 * against what the server sent. Each comparison is a check whose finding is
 * in the catalogue, so each is shown only when that finding type is verified
 * on THIS crawl (the same two gates as every finding) and counted otherwise.
 * Three answers, kept apart: the page changed when scripts ran, it did not,
 * or the two were never compared (no browser loaded it) — and the last is
 * never "same".
 *
 * The values are the crawler's own (S22): "served “A”, rendered “B”", kept
 * where the comparison found a change.
 */
export const RENDER_COMPARISONS = Object.freeze([
  { key: 'js_title_only_rendered', issue: 'js-title-only-rendered' },
  { key: 'js_title_changed_by_script', issue: 'js-title-updated' },
  { key: 'js_description_only_rendered', issue: 'js-description-only-rendered' },
  { key: 'js_description_changed_by_script', issue: 'js-description-updated' },
  { key: 'js_h1_only_rendered', issue: 'js-h1-only-rendered' },
  { key: 'js_h1_changed_by_script', issue: 'js-h1-updated' },
  { key: 'js_canonical_only_rendered', issue: 'js-canonical-only-rendered' },
  { key: 'js_canonical_mismatch', issue: 'js-canonical-mismatch' },
  { key: 'js_noindex_only_raw', issue: 'js-noindex-only-raw' },
  { key: 'js_nofollow_removed_by_script', issue: 'js-nofollow-only-raw' },
  { key: 'js_links_only_in_rendered', issue: 'js-dependent-links' },
  { key: 'js_uncaught_errors', issue: 'js-errors', count: true },
]);

/** Measurements the comparison takes that raise nothing: numbers, not findings. */
export const RENDER_MEASURES = Object.freeze([
  { key: 'js_body_text_gained_chars', label: 'Characters of text the browser added' },
  { key: 'js_rendered_only_link_count', label: 'Links in the page’s content only the browser saw' },
  { key: 'js_console_errors', label: 'Messages scripts logged as errors (including deliberate ones)' },
  { key: 'js_robots_changed_by_script', label: 'Robots rules changed by a script', yesNo: true },
]);

export function servedAndRendered(row, crawler) {
  const checks = row?.checks && typeof row.checks === 'object' ? row.checks : {};
  const evidence = row?.evidence && typeof row.evidence === 'object' ? row.evidence : {};
  const rows = [];
  let withheld = 0;
  for (const c of RENDER_COMPARISONS) {
    if (!copyFor(c.issue) || !rendersInRoom(c.issue, crawler)) { withheld += 1; continue; }
    const v = checks[c.key];
    const answered = v !== null && v !== undefined;
    const changed = c.count ? typeof v === 'number' && v > 0 : v === true;
    rows.push({
      issue: c.issue,
      title: copyFor(c.issue).title,
      answer: !answered ? 'not compared' : changed ? (c.count ? `${v} on load` : 'changed') : 'same',
      value: changed && typeof evidence[c.issue] === 'string' ? evidence[c.issue] : null,
    });
  }
  const measures = RENDER_MEASURES.map((m) => {
    const v = checks[m.key];
    return { label: m.label, value: v === null || v === undefined ? NOT_MEASURED : m.yesNo ? yesNo(v) : String(v) };
  });
  const compared = rows.some((r) => r.answer !== 'not compared');
  const changed = rows.filter((r) => r.answer !== 'not compared' && r.answer !== 'same').length;
  return {
    decision: renderNote(row?.renderDecision, row?.renderReason),
    rows,
    withheld,
    measures,
    compared,
    summary: !compared ? 'not compared' : changed === 0 ? 'nothing shown changed' : `${changed} changed`,
  };
}

/**
 * The values the crawler kept for this page's findings (S22), for the types
 * that pass both gates on this crawl; the rest counted. NOT the page's whole
 * list of findings — a finding the crawler kept no value for is not here, so
 * the panel says "values kept", and the issue → URL table (the `issue` filter,
 * read from the crawler's findings table) is the list.
 */
export function keptValues(row, crawler) {
  const evidence = row?.evidence && typeof row.evidence === 'object' ? row.evidence : {};
  const shown = [];
  let withheld = 0;
  for (const [id, value] of Object.entries(evidence)) {
    if (typeof value !== 'string' || value === '') continue;
    if (!copyFor(id) || !rendersInRoom(id, crawler)) { withheld += 1; continue; }
    shown.push({ id, title: copyFor(id).title, value });
  }
  shown.sort((a, b) => a.title.localeCompare(b.title));
  return { shown, withheld };
}

/** The value one finding's table shows beside each address. */
export function findingValue(row, issue) {
  const v = row?.evidence?.[issue];
  return typeof v === 'string' && v !== '' ? v : 'no value kept';
}
