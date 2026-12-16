/**
 * The small amount of statistics the engine is allowed to do.
 *
 * There is exactly one idea here and it is stage 2's whole job: a rate is not
 * a rate until the sample can carry it. Three conversions out of four is not a
 * 75% conversion rate, and the old engine ranked it as one. The Wilson lower
 * bound is the cheapest honest answer — it asks "what is the worst rate still
 * consistent with what we saw?", and at n=4 that answer is low enough to stop
 * the finding outranking a leak measured over 900 sessions.
 */

import type { StrengthTest, Tier } from './types';
import { MOVE_BAND } from './verdict-band';

/** Wilson score interval, lower bound, at ~95% (z = 1.96).
 *  Returns 0 for an empty sample — never NaN, never a bare ratio. */
export function wilsonLower(successes: number, trials: number, z = 1.96): number {
  if (!(trials > 0) || successes < 0) return 0;
  const s = Math.min(successes, trials);
  const p = s / trials;
  const z2 = z * z;
  const denom = 1 + z2 / trials;
  const centre = p + z2 / (2 * trials);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
  return Math.max(0, (centre - margin) / denom);
}

/** Wilson score interval [lower, upper] at `z`. [0, 1] for an empty sample. */
export function wilsonInterval(successes: number, trials: number, z = 1.96): [number, number] {
  if (!(trials > 0) || successes < 0) return [0, 1];
  const s = Math.min(successes, trials);
  const p = s / trials;
  const z2 = z * z;
  const denom = 1 + z2 / trials;
  const centre = p + z2 / (2 * trials);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * trials)) / trials);
  return [Math.max(0, (centre - margin) / denom), Math.min(1, (centre + margin) / denom)];
}

/** Newcombe's hybrid score interval (1998, method 10) for p1 − p2, built from
 *  the two Wilson intervals. The house method for "this week against before". */
export function newcombeDiff(s1: number, n1: number, s2: number, n2: number, z = 1.96): [number, number] {
  const p1 = n1 > 0 ? Math.min(s1, n1) / n1 : 0;
  const p2 = n2 > 0 ? Math.min(s2, n2) / n2 : 0;
  const [l1, u1] = wilsonInterval(s1, n1, z);
  const [l2, u2] = wilsonInterval(s2, n2, z);
  const d = p1 - p2;
  return [d - Math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2), d + Math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2)];
}

/** Interval on the RATIO of two count rates, (a / ta) / (b / tb), for a count
 *  with no denominator of its own. Conditional on the total, a is binomial in
 *  a + b, so the Wilson interval on that share converts to a ratio. */
export function countRatioInterval(a: number, ta: number, b: number, tb: number, z = 1.96): [number, number] {
  if (!(ta > 0) || !(tb > 0) || a + b <= 0) return [0, Number.POSITIVE_INFINITY];
  const [lo, hi] = wilsonInterval(a, a + b, z);
  const ratio = (p: number) => (p >= 1 ? Number.POSITIVE_INFINITY : (p / (1 - p)) * (tb / ta));
  return [ratio(lo), ratio(hi)];
}

/** Visits each side of a before-and-after needs before it is judged at all (diffVerdict's gate 1). */
export const MIN_PER_SIDE = 100;

/**
 * BEFORE AND AFTER (CVL-388 S13b/S27, worked-threshold-research.md, owner 2026-10-20; CVL-921 S14, owner Q-S14 (1)):
 * did a rate move, on a site's own counts? r0 of v0 before, r1 of v1 after. Gate 1, enough data: at least 100 on
 * each side and at least 5 expected results on the smaller side at the pooled rate; else 'too_few'. Gate 2: the
 * Agresti-Caffo 95% interval of after − before (one success and one failure added to each side, then Wald) wholly
 * above 0 'worked', wholly below 0 'worse', AND the move of the raw rates, |r1/v1 − r0/v0| / (r0/v0), at least
 * MOVE_BAND (a fifth; from nothing, any rise); otherwise 'no_change'. ONE function for every "Worked" and every
 * verdict, so to-dos, findings, change markers and briefs agree.
 */
export function diffVerdict(r0: number, v0: number, r1: number, v1: number, min = MIN_PER_SIDE): { verdict: 'too_few' | 'worked' | 'worse' | 'no_change'; lo: number | null; hi: number | null } {
  if (!(v0 >= min) || !(v1 >= min) || (Math.min(v0, v1) * (r0 + r1)) / (v0 + v1) < 5) return { verdict: 'too_few', lo: null, hi: null };
  const p0 = (r0 + 1) / (v0 + 2);
  const p1 = (r1 + 1) / (v1 + 2);
  const se = Math.sqrt((p0 * (1 - p0)) / (v0 + 2) + (p1 * (1 - p1)) / (v1 + 2));
  const lo = p1 - p0 - 1.96 * se;
  const hi = p1 - p0 + 1.96 * se;
  // The move is read on the raw rates; the tolerance keeps an exact fifth (10% → 12%) from losing to float noise.
  const [raw0, raw1] = [r0 / v0, r1 / v1];
  const moved = Math.abs(raw1 - raw0) + 1e-12 >= MOVE_BAND * raw0;
  return { verdict: moved && lo > 0 ? 'worked' : moved && hi < 0 ? 'worse' : 'no_change', lo, hi };
}

/** The unadjusted two-sided 80% range — what an EARLY signal must clear. */
export const Z80 = 1.2816;

/** The 95% range, widened for how many subjects a rule compared in one run.
 *  The steps are the spec's table (owner 2026-10-11), Bonferroni-like at an
 *  EFFECTIVE k of about 3, 10 and 30 (two-sided 0.05/k): 2.39 for up to 10
 *  subjects, 2.81 up to 100, 3.14 beyond. That damps luck from checking many
 *  pages; it is not a family-wise 95% guarantee at k = 100 or above. */
export function zFor(k: number): number {
  if (k <= 1) return 1.96;
  if (k <= 10) return 2.39;
  if (k <= 100) return 2.81;
  return 3.14;
}

/**
 * The strength tier of one claim (#4, touch-ups 2026-10-11).
 *
 * LIKELY — the widened 95% range sits wholly on the claimed side (presence:
 * three or more distinct sessions). EARLY — only the unadjusted 80% range does
 * (presence: one or two). CHANCE — neither; held back and counted, never listed.
 *
 * `excess` is the conservative distance past the baseline at the tier that was
 * reached — the number the ranking multiplies by volume. It is in the claim's
 * own unit (a share for level and change, a ratio for counts) and null where
 * there is no interval (fact, presence).
 */
export function tierOf(test: StrengthTest): { tier: Tier; excess: number | null } {
  switch (test.claim) {
    case 'fact':
      return { tier: 'likely', excess: null };
    case 'presence': {
      if (test.sessions == null) return { tier: 'early', excess: null };
      return { tier: test.sessions >= 3 ? 'likely' : test.sessions >= 1 ? 'early' : 'chance', excess: null };
    }
    case 'level': {
      const past = (z: number): number => {
        const [lo, hi] = wilsonInterval(test.successes, test.trials, z);
        return test.side === 'above' ? lo - test.baseline : test.baseline - hi;
      };
      const strict = past(zFor(test.k ?? 1));
      if (strict > 0) return { tier: 'likely', excess: strict };
      const loose = past(Z80);
      if (loose > 0) return { tier: 'early', excess: loose };
      return { tier: test.minTier ?? 'chance', excess: 0 };
    }
    case 'change': {
      const past = (z: number): number => {
        const [lo, hi] = newcombeDiff(test.now[0], test.now[1], test.prior[0], test.prior[1], z);
        return test.side === 'up' ? lo : -hi;
      };
      const strict = past(zFor(test.k ?? 1));
      if (strict > 0) return { tier: 'likely', excess: strict };
      const loose = past(Z80);
      return loose > 0 ? { tier: 'early', excess: loose } : { tier: 'chance', excess: 0 };
    }
    case 'count-change': {
      const past = (z: number): number => {
        const [lo, hi] = countRatioInterval(test.now, test.nowDays, test.prior, test.priorDays, z);
        return test.side === 'up' ? lo - 1 : 1 - hi;
      };
      const strict = past(zFor(test.k ?? 1));
      if (strict > 0) return { tier: 'likely', excess: strict };
      const loose = past(Z80);
      return loose > 0 ? { tier: 'early', excess: loose } : { tier: 'chance', excess: 0 };
    }
  }
}

/** Confidence for a COUNT with no natural denominator (rage clicks, errors).
 *  Grows with the count and saturates: 3 occurrences is a hint, 30 is a fact.
 *  Deliberately not a p-value — there is no null hypothesis here, only "have
 *  we seen this enough times to say it out loud". */
export function countConfidence(n: number, saturateAt = 30): number {
  if (!(n > 0)) return 0;
  return Math.min(1, Math.log1p(n) / Math.log1p(saturateAt));
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Whole percent, safe on a null or zero denominator. */
export const pct = (n: number, d: number | null | undefined): number | null =>
  d != null && d > 0 ? Math.round((n / d) * 100) : null;

/** Signed whole-percent change; null when there is no base to rate against. */
export function deltaPct(now: number | null, before: number | null | undefined): number | null {
  if (now == null || before == null || before === 0) return null;
  return Math.round(((now - before) / before) * 100);
}

/** Median of a numeric list; null when empty. Used to compare a page against
 *  the site's OWN distribution rather than against a constant in source. */
export function median(values: number[]): number | null {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 === 1 ? (xs[mid] as number) : ((xs[mid - 1] as number) + (xs[mid] as number)) / 2;
}

/** The value at `p` (0..1) of a sorted-on-the-fly list; null when empty. */
export function percentile(values: number[], p: number): number | null {
  const xs = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const idx = clamp(Math.ceil(p * xs.length) - 1, 0, xs.length - 1);
  return xs[idx] as number;
}

export const secs = (ms: number): string => `${(ms / 1000).toFixed(2)}s`;
export const millis = (ms: number): string => `${Math.round(ms)}ms`;
