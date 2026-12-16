import { usd } from './ops.js';

// What the Metering health page (admin module A11; pricing spec §6.4, §8 step 8)
// says about the rows the server sends from metering_coverage. Pure functions.
// Amber means a leak (voice law) and always carries its words: a day whose
// coverage is under the bar, or that left more than the bar unmetered. A vendor
// figure the reconciliation could not know is said to be unavailable, with the
// reason, never shown as $0. The thresholds arrive from the server, which takes
// them from the reconciliation job's own constants.

const pct = (n) => `${Number(n).toFixed(2)}%`;

/** A day's status. Not checked (no vendor figure) is neither amber nor "within the bar". */
export function meteringRowStatus(row, thresholds) {
  const reasons = [];
  if (row.coveragePct !== null && row.coveragePct !== undefined && row.coveragePct < thresholds.coveragePct) {
    reasons.push(`Coverage under ${thresholds.coveragePct}%`);
  }
  if (row.unmeteredUsd !== null && row.unmeteredUsd !== undefined && row.unmeteredUsd > thresholds.unmeteredUsd) {
    reasons.push(`Over $${thresholds.unmeteredUsd} unmetered`);
  }
  if (reasons.length) return { amber: true, tone: 'warning', label: reasons.join(' · ') };
  if (row.vendorReportedUsd === null || row.vendorReportedUsd === undefined) {
    return { amber: false, tone: 'default', label: 'Not checked: vendor figure not available' };
  }
  return { amber: false, tone: 'default', label: 'Within the bar' };
}

/** What the vendor says it billed in the window, or why that cannot be known. */
export function vendorFigure(row) {
  if (row.vendorReportedUsd !== null && row.vendorReportedUsd !== undefined) {
    const v = usd(row.vendorReportedUsd);
    return { value: v, text: v, reason: null };
  }
  let reason;
  if (!row.hasCounter) reason = 'no figure: this vendor reports no usage total';
  else if (row.firstReading) reason = 'first run: no earlier reading to bill against';
  else reason = 'top-up or reset: the vendor’s counter moved the wrong way in this window';
  return { value: null, text: 'vendor figure not available', reason };
}

/** Coverage, or "—" when there is no vendor figure to divide by. */
export function coverageText(row) {
  return row.coveragePct === null || row.coveragePct === undefined ? '—' : pct(row.coveragePct);
}

/** Unmetered dollars, or "—" when there is no vendor figure. */
export function unmeteredText(row) {
  return row.unmeteredUsd === null || row.unmeteredUsd === undefined ? '—' : usd(row.unmeteredUsd);
}

/** estimated_usd / recorded_usd. */
export function estimatedShare(row) {
  if (!row.recordedUsd) return 'nothing recorded';
  return `${((row.estimatedUsd / row.recordedUsd) * 100).toFixed(1)}%`;
}

/** "ask 2 · content-draft 1", or "none". */
export function unpricedText(row) {
  if (!row.unpricedCalls) return 'none';
  const by = (row.unpricedByFeature ?? []).map((f) => `${f.feature} ${f.calls}`).join(' · ');
  return by ? `${row.unpricedCalls} (${by})` : String(row.unpricedCalls);
}

/**
 * The paid-plans gate figure for one vendor: the lowest coverage over its last
 * `gateRows` runs, NULL runs ignored (spec §8 step 8: ≥ 95% for 14 days).
 */
export function gateView(g, gateRows, thresholds) {
  if (!g.rowsWithFigure || g.minCoveragePct === null || g.minCoveragePct === undefined) {
    return { value: null, tone: 'default', label: 'Not available', note: 'no run with a vendor figure yet' };
  }
  const ignored = g.rowsSeen - g.rowsWithFigure;
  const note = `lowest of ${g.rowsWithFigure} ${g.rowsWithFigure === 1 ? 'run' : 'runs'} with a vendor figure, of the last ${g.rowsSeen} ${g.rowsSeen === 1 ? 'run' : 'runs'} (${g.firstDay} to ${g.lastDay} UTC)`
    + (ignored ? `; ${ignored} without a figure ignored` : '');
  const value = pct(g.minCoveragePct);
  if (g.minCoveragePct < thresholds.coveragePct) return { value, tone: 'warning', label: `Under ${thresholds.coveragePct}%`, note };
  if (g.rowsSeen < gateRows) return { value, tone: 'default', label: `Only ${g.rowsSeen} of ${gateRows} runs so far`, note };
  return { value, tone: 'success', label: `Meets ${thresholds.coveragePct}% over ${gateRows} runs`, note };
}
