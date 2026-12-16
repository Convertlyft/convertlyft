// Two helpers kept from Journeys' Paths page (retired into Traffic › Pages, CVL-405) for the page-type and
// product tables (pathsByType.js, topProducts.js). Pure: pinned by apps/web/tests/paths-page.test.ts.

import { dayLabel } from './homeFormat';

/** A share of a whole, one decimal: 33.2%, 34.0%; '<0.1%' for a real but tiny one; 0%. */
export function pct(ratio) {
  const p = Number(ratio) * 100;
  if (!Number.isFinite(p)) return '—';
  if (p > 0 && p < 0.1) return '<0.1%';
  if (p === 0) return '0%';
  return `${p.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`;
}

/** "Aug 8 – Oct 4"; the year on both ends when they differ. */
export function rangeText(from, to) {
  if (!from || !to) return '';
  if (from === to) return dayLabel(from);
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${dayLabel(from)}, ${from.slice(0, 4)} – ${dayLabel(to)}, ${to.slice(0, 4)}`;
  return `${dayLabel(from)} – ${dayLabel(to)}`;
}
