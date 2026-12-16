// The Analytics page's own number rules (fix batch m3-4, app audit 2026-09-30).
// Pure, so they are vitest-seamed: apps/web/tests/analytics-page.test.ts.

/** Conversion rate in percent, unrounded. 0 when there are no sessions. */
export const ratePercent = (conv, sess) => (sess > 0 ? (conv / sess) * 100 : 0);

/**
 * A rate as an owner reads it. Whole percent from 10%, one decimal from 1%, and
 * [removed when published: a note that named a real site or a private business detail]
 * where whole-percent rounding printed 0% and hid the only sale in the range.
 * A rate above zero never prints as 0%.
 */
export function formatRate(pct) {
  if (!(pct > 0)) return '0%';
  if (pct >= 10) return `${Math.round(pct)}%`;
  if (pct >= 1) return `${Number(pct.toFixed(1))}%`;
  return `${Number(pct.toPrecision(1))}%`;
}

/** The Rate column: a dash when there were no sessions to rate. */
export const rateLabel = (conv, sess) => (sess > 0 ? formatRate(ratePercent(conv, sess)) : '—');

/**
 * The Search table's on-site cells: visits from search and how many of them
 * converted (connect-server gsc-client.ts `search_sessions`). A dash when the
 * pixel never saw the page — or when the payload has no search-only count, so
 * the all-channel number can never reappear under a "from search" heading.
 */
export function searchCells(site) {
  if (!site || typeof site.search_sessions !== 'number') return { visits: '—', converted: '—' };
  return { visits: site.search_sessions, converted: site.search_conversions ?? 0 };
}
