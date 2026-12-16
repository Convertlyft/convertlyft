/**
 * TOP PRODUCTS AND TOP CATEGORY PAGES, PURE (Page types epic, slice PT12). What the Page types room
 * draws from the /top-products payload (apps/web/page-types-sql.mjs TOP_PRODUCTS_SQL): one row per
 * product (or category page), its name and price from the page's own markup or else its address, and
 * every figure with its denominator. No fetch, no React; apps/web/tests/top-products.test.ts pins it.
 * Every word is pageTypesCopy.js; every number is the payload's.
 */
import {
  ATC_NOT_TRACKED, NOUN_ADDED, NOUN_VIEWS, TOP_EMPTY, TOP_TITLE, addedLine, atcSince, convertedLine, topCaption, viewsLine,
} from './pageTypesCopy';
import { conversionsFigure, figureOf } from './pathsByType';
import { dayLabel } from './homeFormat';
import { rangeText } from './pathsPage';

const num = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
const PRICE_RE = /^-?\d+(?:\.\d+)?$/;

/* [removed when published: a note that named a real site or a private business detail] */
export function priceText(identity) {
  const raw = identity?.price;
  if (raw == null || String(raw).trim() === '') return null;
  const s = String(raw).trim();
  const amount = PRICE_RE.test(s)
    ? Number(s).toLocaleString('en-US', s.includes('.') ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })
    : s;
  return identity.currency ? `${identity.currency} ${amount}` : amount;
}

/** One address's own figures, in a line. */
function addressLine(p, tracked) {
  return [viewsLine(num(p.pageviews)), tracked ? addedLine(num(p.addToCarts)) : null, convertedLine(num(p.conversions), num(p.sessions))]
    .filter(Boolean).join(' · ');
}

/**
 * The list: its title, its rows (most viewed first, as the payload ranks them), the add-to-cart note
 * (not tracked, or tracked only from a day inside the window), the not-counted count, and the caption
 * that says the dates and the denominators.
 */
export function topProductsModel(data) {
  const kind = data?.kind === 'category' ? 'category' : 'product';
  const t = data?.totals ?? {};
  const tracked = data?.addToCart?.tracked === true;
  const rows = (data?.groups ?? []).map((g) => {
    const pages = g.pages ?? [];
    const first = pages[0]?.path ?? g.key;
    const name = g.identity?.name ?? null;
    // One product sold in two currencies (a locale's copy): each address says its own price.
    const mixed = new Set(pages.map((p) => p.identity?.currency).filter(Boolean)).size > 1;
    return {
      key: g.key,
      // No markup, no name: the row is its address, said once — never a name made up from the page.
      name: name ?? first,
      address: name ? first : null,
      price: priceText(g.identity),
      views: figureOf(g.pageviews, t.pageviews, NOUN_VIEWS),
      addToCarts: tracked ? figureOf(g.addToCarts, t.addToCarts, NOUN_ADDED) : null,
      conversions: conversionsFigure(g.conversions, g.sessions),
      counts: { pageviews: num(g.pageviews), addToCarts: tracked ? num(g.addToCarts) : null, sessions: num(g.sessions), conversions: num(g.conversions) },
      addresses: pages.length > 1 ? pages.map((p) => ({ path: p.path, price: mixed ? priceText(p.identity) : null, line: addressLine(p, tracked) })) : [],
    };
  });
  const since = data?.addToCart?.since;
  let atcNote = null;
  if (!tracked) atcNote = ATC_NOT_TRACKED;
  else if (since && data?.window?.from && since > data.window.from) atcNote = atcSince(dayLabel(since));
  return {
    kind,
    title: TOP_TITLE[kind],
    tracked,
    rows,
    total: num(data?.groupsTotal),
    atcNote,
    notCounted: { needsYou: num(data?.notCounted?.needsYou), estimated: num(data?.notCounted?.estimated) },
    empty: rows.length === 0 ? TOP_EMPTY[kind] : null,
    caption: topCaption(rangeText(data?.window?.from, data?.window?.to), num(t.pageviews), tracked ? num(t.addToCarts) : null, num(t.sessions)),
  };
}
