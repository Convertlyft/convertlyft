import type { Candidate } from './types';

/**
 * CVL-388 S11 (owner rulings Q5/Q9; Appendix B "the insight contract on every to-do"). What every
 * finding says, in the same shape on the What to do room, the MCP door and the emails:
 *   lever        what to change (a page, a source, an element, a form, a funnel step, an error)
 *   rate         the rate with its own counts (never a rate without its denominator)
 *   comparison   like for like: the site's own rate, or the same thing in the period before
 *   at_stake     how many visits or page views ride on it, and whether that is a count or a model
 *   early_signal the engine called it early, or the site has under 14 days of data
 *   gate         at least 30 visits or 5 results to be shown at all
 */
export const GATE_MIN_VISITS = 30;
export const GATE_MIN_RESULTS = 5;
export const EARLY_SIGNAL_DAYS = 14;

export interface InsightContract {
  lever: { kind: Candidate['subjectKind']; subject: string };
  rate: { value: number; numerator: number | null; denominator: number; unit: string } | null;
  comparison: { basis: 'site' | 'source' | 'bar' | 'previous_period'; value: number; n: number | null; label?: string } | null;
  /** `unit` is what `count` counts. CVL-846 S20: `says` is the rule's own words for it when that is not the rate's unit
   *  (then `rate_unit` keeps the rate's word for a reader that has only this, todos-read's stored row). */
  at_stake: { count: number; unit: string; estimated: boolean; days: number | null; what?: string; says?: string; rate_unit?: string;
    /** CVL-889 S9: the visits the problem touched over the same days (visits-affected.ts); null when not counted. */
    visits?: number | null };
  early_signal: boolean;
  gate: { shown: boolean; visits: number | null; results: number | null };
}

/** `dataDays`: how many days of this site's data the window could read. `maxDays` (CVL-846 S20): the days from the site's
 *  first day to the window's last, so a finding's window never starts before the site had data. `visits` (CVL-889 S9):
 *  the visits affected the run counted, null when not counted; left out when the caller did not count them. */
export function contractOf(c: Candidate, { dataDays, maxDays, visits: affected }: { dataDays: number; maxDays?: number; visits?: number | null }): InsightContract {
  const unit = c.unit ?? 'visits';
  const test = c.test;
  const rate = c.rate != null && c.denominator != null && c.denominator > 0
    ? { value: c.rate, numerator: c.metricValue ?? null, denominator: c.denominator, unit } : null;
  // pp1006 QA-079: a level is the site's own rate only when the rule says so (with its N); else a bar.
  const comparison = test?.claim === 'level'
    ? (test.basis === 'site' ? { basis: 'site' as const, value: test.baseline, n: test.baseN ?? null }
      // CVL-388 S14: the same source's other landing pages (cro.source-landing), named.
      : test.basis === 'source' ? { basis: 'source' as const, value: test.baseline, n: test.baseN ?? null, label: test.baseLabel }
      : { basis: 'bar' as const, value: test.baseline, n: null })
    : test?.claim === 'change' && test.prior[1] > 0 ? { basis: 'previous_period' as const, value: test.prior[0] / test.prior[1], n: test.prior[1] }
    : c.siteRate && rate !== null ? { basis: 'site' as const, value: c.siteRate.value, n: c.siteRate.n }
    : null;
  // A fact (an error seen, a crawl finding) is not a sample: nothing to gate.
  const sampled = rate !== null || test?.claim === 'level' || test?.claim === 'change';
  const visits = sampled ? (test?.claim === 'level' ? test.trials : test?.claim === 'change' ? test.now[1] : c.denominator) : null;
  const results = sampled ? (test?.claim === 'level' ? test.successes : test?.claim === 'change' ? test.now[0] : c.metricValue) : null;
  const short = shortfallOf(test);
  const shown = !sampled || (visits ?? 0) >= GATE_MIN_VISITS || (results ?? 0) >= GATE_MIN_RESULTS;
  const days = c.windowDays == null ? null : Math.min(c.windowDays, maxDays ?? Number.POSITIVE_INFINITY);
  const seen = affected === undefined ? {} : { visits: affected };
  // A rule that names its stake's word says the stake in its own words (a count that is not a flow through the page);
  // where that word is not the rate's, the rate's word rides along for a reader that has only at_stake (todos-read).
  const own = c.stakeUnit ? { says: c.impactNote ?? c.stakeUnit, ...(c.stakeUnit !== unit ? { rate_unit: unit } : {}) } : {};
  const what = test?.claim === 'level' ? test.result : undefined;
  return {
    lever: { kind: c.subjectKind, subject: c.subject },
    rate,
    comparison,
    // pp1006 QA-083: the stake is a shortfall (a model, so estimated) only where it can be one: the subject
    // falls short of this site's own rate. Then it is how many more results it would have had at that rate,
    // in the result's own word. Anywhere else it is the plain count of what went through it, not an estimate.
    // CVL-846 S20: a stake counted in something other than the rate's unit says so, in the rule's own words.
    at_stake: short === null
      ? { count: c.stakeCount ?? c.impactSessions, unit: c.stakeUnit ?? unit, estimated: false, days, ...own, ...seen }
      // The shortfall is counted in the result it would have been (what), so that is its word; the rate keeps its own.
      : { count: short, unit: what ?? unit, estimated: true, days, what, ...(what && what !== unit ? { rate_unit: unit } : {}), ...seen },
    early_signal: c.strength === 'early' || dataDays < EARLY_SIGNAL_DAYS,
    gate: { shown, visits: visits ?? null, results: results ?? null },
  };
}

/** pp1006 QA-083: more results the subject would have had at the site's own rate; null when not a shortfall. */
export function shortfallOf(test: Candidate['test']): number | null {
  if (test?.claim !== 'level' || (test.basis !== 'site' && test.basis !== 'source') || test.side !== 'below' || !test.result) return null;
  const n = Math.round(test.trials * test.baseline - test.successes);
  return n > 0 ? n : null;
}
