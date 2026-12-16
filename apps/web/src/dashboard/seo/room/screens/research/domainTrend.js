// Touch-ups #14 — the Domain overview's 12-month trend, read honestly:
// straight lines with a marker on every real reading, whole-number axes, a gap
// (not a drop to zero, not a bridge) where the source has no figure, and the
// site's own measured organic visits laid beside the model's estimate.
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const key = (year, month) => `${year}-${String(month).padStart(2, '0')}`;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The history on a continuous calendar: a month the source skipped is a row of nulls, last 12 at most. */
export function trendMonths(history) {
  const have = new Map();
  for (const m of history ?? []) if (m?.year && m?.month) have.set(key(m.year, m.month), m);
  if (have.size === 0) return [];
  const sorted = [...have.values()].sort((a, b) => a.year - b.year || a.month - b.month);
  const first = sorted[0];
  const last = sorted.at(-1);
  const out = [];
  let y = first.year;
  let mo = first.month;
  while (y < last.year || (y === last.year && mo <= last.month)) {
    const m = have.get(key(y, mo));
    out.push({ year: y, month: mo, key: key(y, mo), label: `${MONTHS[mo - 1]} ${String(y).slice(2)}`, keywords: num(m?.keywords), traffic: num(m?.traffic) });
    mo += 1;
    if (mo > 12) { mo = 1; y += 1; }
  }
  return out.slice(-12);
}

/** How many months the source actually has a figure for (the "{m} months of history" sentence). */
export function monthsOfHistory(history) {
  return trendMonths(history).filter((m) => m.keywords != null || m.traffic != null).length;
}

const whole = (v) => (v == null ? '' : String(Math.round(v)));

/** The LineChart props: straight segments, a marker on each reading, whole-number ticks, gaps left open. */
export function trendChartProps(history) {
  const months = trendMonths(history);
  return {
    xAxis: [{ scaleType: 'point', data: months.map((m) => m.label) }],
    series: [
      { data: months.map((m) => m.keywords), label: 'Organic keywords', curve: 'linear', showMark: true, connectNulls: false, valueFormatter: whole },
      { data: months.map((m) => m.traffic), label: 'Traffic (estimated)', curve: 'linear', showMark: true, connectNulls: false, yAxisId: 'traffic', valueFormatter: whole },
    ],
    yAxis: [
      { id: 'left', tickMinStep: 1, valueFormatter: whole, min: 0 },
      { id: 'traffic', position: 'right', tickMinStep: 1, valueFormatter: whole, min: 0 },
    ],
  };
}

/**
 * One row per trend month: the estimate beside the two measured counts. A month
 * with no stored figure is null, never 0. `measured` is the server's block, or
 * null/own:false when the lookup is not the site's own domain.
 */
export function comparisonRows(history, measured) {
  if (!measured?.own) return [];
  let months = trendMonths(history);
  if (months.length === 0) {
    // No estimate history in this lookup: the measured months stand alone.
    months = [...new Set([...Object.keys(measured.gsc ?? {}), ...Object.keys(measured.sessions ?? {})])].sort().slice(-12).map((k) => {
      const [y, mo] = k.split('-').map(Number);
      return { key: k, label: `${MONTHS[mo - 1]} ${String(y).slice(2)}`, traffic: null };
    });
  }
  return months.map((m) => ({
    key: m.key,
    label: m.label,
    estimate: m.traffic,
    gsc: num(measured.gsc?.[m.key]),
    sessions: num(measured.sessions?.[m.key]),
  }));
}
