// TRAFFIC › PAGES (CVL-388 S15b), decided without a DOM. Every page's leave rate (visits that ended there over its
// views) against its NORM: the same rate over every page of its type, or over the whole site when the page has no
// type (apps/web/pages-sql.mjs, GET /pages and /page-detail). "Lost" visits ended on the page without a result;
// the server ranks the pages losing the most of them above what their norm expects. Pinned by
// tests/pages-model-s15b.test.ts.
import { PAGE_TYPE_NAMES } from './pageTypesCopy';
import { metricFor, rateOneDp } from './homeMetrics';
import { fullNumber } from './homeFormat';
import { FORM_PURPOSES, PAGE_FORMS, PAGE_NORM, RESULTS } from '../../../../../packages/db/src/owner-words';

const ratio = (a, b) => (Number(b) > 0 ? Number(a) / Number(b) : null);
const rate = (r) => (r == null ? '–' : rateOneDp(r));

/** A page's leave rate (exits / views), or null with no views. */
export const leaveRate = (row) => ratio(row?.exits, row?.views);
/** The leave rate of the page's norm (its type, or the site). */
export const normLeaveRate = (row) => ratio(row?.normExits, row?.normViews);

/** The pages a type's norm is over, in a sentence: "service pages", "cart pages". */
export function typePages(type) {
  const name = Object.hasOwn(PAGE_TYPE_NAMES, type) ? PAGE_TYPE_NAMES[type].toLowerCase() : null;
  if (!name) return 'pages';
  return name.endsWith('s') ? name : `${name} pages`;
}

const fill = (s, row) => s.replace('{pages}', typePages(row.type)).replace('{name}', row.custom);

/** What a page is held to (owner-words PAGE_NORM): "on service pages", "on your “Gold services” pages" (CVL-521 (a): the
 *  owner's own type), "on all service pages" (an own type too small for its own norm), or "across the site". */
export const normWords = (row) => {
  if (row?.normKind === 'custom' && row.custom) return fill(PAGE_NORM.custom, row);
  if (row?.normKind !== 'type' || !row.type) return PAGE_NORM.site;
  return fill(row.custom ? PAGE_NORM.parent : PAGE_NORM.type, row);
};

/** "60.0% leave vs 40.0% on service pages". */
export const leaveVsLine = (row) => `${rate(leaveRate(row))} leave vs ${rate(normLeaveRate(row))} ${normWords(row)}`;

/** One "Pages losing visits" row's stake, shown red beside the page: "+20 visits lost". */
export function lostWords(row) {
  const lost = Math.max(1, Math.round(Number(row?.excess) || 0));
  return `+${fullNumber(lost)} ${lost === 1 ? 'visit' : 'visits'} lost`;
}

/** CVL-395 (app-04): a losing row for a page that loses as a FIRST page (pages-sql.mjs kind 'entry'): "/x as first page". */
export const FIRST_PAGE = PAGE_NORM.firstPage;
export const firstPageTitle = (row) => `${row.path} ${FIRST_PAGE}`;
/** Its visits' result rate as a first page against its norm's, in the site's own words: "22.7% got in touch vs 27.9% across the site". */
export const firstPageLine = (row, siteType) =>
  `${rate(ratio(row?.results, row?.entries))} ${(RESULTS[siteType] ?? RESULTS.unknown).did} vs ${rate(ratio(row?.normResults, row?.normEntries))} ${normWords(row)}`;

/** The answer above the page: the page losing most, against the pages like it; a calm line when none is. A first-page
 *  row (CVL-395) is never named here: it loses results, not visitors. */
export function pagesAnswer(data) {
  const top = data?.losing?.find((r) => r.kind !== 'entry');
  // #1971 review: only first-page rows lose: no answer, never the calm line above a red row.
  if (!top) return data?.losing?.length ? { lead: null, text: null } : { lead: null, text: 'No page loses more visitors than your other pages like it.' };
  const others = top.normKind === 'custom' && top.custom ? fill(PAGE_NORM.othersCustom, top)
    : top.normKind === 'type' && top.type ? fill(PAGE_NORM.others, top) : PAGE_NORM.othersSite;
  return { lead: top.path, text: ` loses more visitors than ${others}.` };
}

/** The fewest expected lost visits /pages judges a page on: the same number as pages-sql.mjs LOSING_MIN_EXPECTED (a test holds them equal). */
export const MIN_EXPECTED = 5;
/** The list holds five rows (app-04): the pages losing visits, then the busiest pages too small to judge. */
export const LOSING_ROWS = 5;

/**
 * The grey "too few visits to judge yet" rows under the pages losing visits (app-04): the busiest pages /pages
 * left unjudged (expected = views × the norm's lost rate, under MIN_EXPECTED, as the read's tooFew), filling
 * the list to five. Only paths: no rate is shown for a page too small to judge.
 */
export function tooFewRows(data) {
  const room = LOSING_ROWS - (data?.losing?.length ?? 0);
  if (room <= 0) return [];
  const small = (p) => {
    const nv = Number(p?.normViews) || 0;
    return nv === 0 || (Number(p?.views) || 0) * (Number(p?.normLost) || 0) / nv < MIN_EXPECTED;
  };
  // #1971 review: a page judged a first-page loss (pages-sql.mjs's rule) is judged, never also too few.
  const firstLoss = (p) => {
    const ne = Number(p?.normEntries) || 0;
    const expected = ne === 0 ? 0 : (Number(p?.entries) || 0) * (Number(p?.normResults) || 0) / ne;
    return expected >= MIN_EXPECTED && (Number(p?.results) || 0) < expected;
  };
  return (data?.pages ?? []).filter((p) => small(p) && !firstLoss(p)).slice(0, room).map((p) => p.path);
}

/** "3 pages had too few visits to judge.", or null when every page had enough. */
export function tooFewLine(n) {
  const k = Number(n) || 0;
  if (k <= 0) return null;
  return k === 1 ? '1 page had too few visits to judge.' : `${fullNumber(k)} pages had too few visits to judge.`;
}

/** The All pages table's header words, in the site's own word for a result ("Enquiry rate"). */
export function columnWords(siteType) {
  const w = RESULTS[siteType] ?? RESULTS.unknown;
  return {
    result: metricFor('resultRate', siteType).label,
    resultTip: `Visits that started on the page and ended in ${w.one.includes(' or ') ? 'a sale or an enquiry' : `a ${w.one}`}.`,
    leaveTip: 'Views that were the last page of the visit.',
  };
}

/** The All pages rows: path, views, result rate (of the visits that started there), leave rate. */
export const pageRows = (pages) => (pages ?? []).map((p) => ({
  path: p.path,
  views: fullNumber(p.views),
  result: rate(ratio(p.results, p.entries)),
  leave: rate(leaveRate(p)),
}));

/** Page detail shows at most this many next pages and this many places visits came from (top 3). */
export const DETAIL_TOP = 3;

/** The Pages empty state: a site that never had a visit is sent to Install; otherwise the dates are said. */
export function pagesEmpty(everSessions, range) {
  if (everSessions === 0) {
    return { title: 'No visits recorded yet', body: 'Pages fills in after your site sends its first page view.', install: true };
  }
  return { title: 'No page views yet', body: `No page views in ${range}. They show here once your site sends them.`, install: false };
}

/** The Page detail's lines from GET /page-detail. `page` null = no views of the page in these days.
 *  Each row's `path` opens that page's own Page detail; "Start of visit" has none. */
export function detailModel(d) {
  const p = d?.page ?? null;
  if (!p) return null;
  // Came from: the top pages before it, and the visits that started on it, biggest first.
  const came = [...(d.prev ?? []).map((m) => ({ label: m.path, path: m.path, n: m.n }))];
  if (Number(p.entries) > 0) came.push({ label: 'Start of visit', path: null, n: Number(p.entries) });
  came.sort((a, b) => b.n - a.n);
  return {
    views: `${fullNumber(p.views)} ${Number(p.views) === 1 ? 'view' : 'views'}`,
    leave: `${rate(leaveRate(p))} leave here (vs ${rate(normLeaveRate(p))} ${normWords(p)})`,
    next: (d.next ?? []).slice(0, DETAIL_TOP).map((m) => ({ label: m.path, path: m.path, n: fullNumber(m.n) })),
    came: came.slice(0, DETAIL_TOP).map((m) => ({ label: m.label, path: m.path, n: fullNumber(m.n) })),
    // CVL-405 + owner Q21: the page's counted forms (pages-sql.mjs `forms`), in visits, in the order served.
    forms: (d.forms ?? []).map((f) => ({
      name: PAGE_FORMS.form.replace('{name}', FORM_PURPOSES[f.purpose] ?? FORM_PURPOSES.other),
      line: PAGE_FORMS.line.replace('{n}', fullNumber(f.started)).replace('{s}', fullNumber(f.sent)).replace('{l}', fullNumber(f.leftUnsent)),
    })),
  };
}

/** The to-do "Add to What to do" puts in What to do for one page. */
export const pageTodoText = (d) =>
  `Find out why visitors leave ${d.path}: ${leaveVsLine(d.page)}.`;
