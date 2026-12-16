/**
 * THE TWO TESTS A PRE-REGISTERED EXPERIMENT IS JUDGED BY (S35,
 * docs/seo-s35-wall-experiment.md, from the I3 §7.3 research draft).
 *
 *   srmPValue        — sample-ratio mismatch: a chi-square goodness-of-fit of the
 *                      arm counts against the split they were CONFIGURED with.
 *                      It replaces the old fixed 20% band, which ignored the
 *                      split and was far too lax: at N = 1,000 on 50/50 a ~10%
 *                      deviation is already p < 0.001.
 *   twoProportionTest — the pooled two-sided z test behind the completion harm
 *                      stop and the one read.
 *
 * Pure numerics, no imports: the chi-square tail is the regularized upper
 * incomplete gamma Q(df/2, x/2), by series below a + 1 and by Lentz's continued
 * fraction above it (Numerical Recipes §6.2), over a Lanczos ln Γ. The tests pin
 * it to the published critical values.
 */

const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059,
  12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
];

function lnGamma(x: number): number {
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const y = x - 1;
  let a = LANCZOS[0]!;
  const t = y + 7.5;
  for (let i = 1; i < LANCZOS.length; i += 1) a += LANCZOS[i]! / (y + i);
  return 0.5 * Math.log(2 * Math.PI) + (y + 0.5) * Math.log(t) - t + Math.log(a);
}

const EPS = 1e-15;
const FPMIN = 1e-300;

/** P(a, x) by its series; converges fast for x < a + 1. */
function lowerSeries(a: number, x: number): number {
  let ap = a;
  let del = 1 / a;
  let sum = del;
  for (let n = 0; n < 1000; n += 1) {
    ap += 1;
    del *= x / ap;
    sum += del;
    if (Math.abs(del) < Math.abs(sum) * EPS) break;
  }
  return sum * Math.exp(-x + a * Math.log(x) - lnGamma(a));
}

/** Q(a, x) by its continued fraction (modified Lentz); for x ≥ a + 1. */
function upperFraction(a: number, x: number): number {
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 1000; i += 1) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return Math.exp(-x + a * Math.log(x) - lnGamma(a)) * h;
}

/** P(X ≥ x) for X ~ χ²(df). 1 at x ≤ 0; always within [0, 1]. */
export function chiSquareSf(x: number, df: number): number {
  if (!(x > 0)) return 1;
  const a = df / 2;
  const half = x / 2;
  const q = half < a + 1 ? 1 - lowerSeries(a, half) : upperFraction(a, half);
  return Math.min(1, Math.max(0, q));
}

/**
 * The sample-ratio p-value: arm counts against `split` (percentages or any
 * weights, in the same order). 1 when there is nothing to judge. An arm given 0%
 * that received traffic is a mismatch outright (p = 0).
 */
export function srmPValue(counts: readonly number[], split: readonly number[]): number {
  const total = counts.reduce((n, c) => n + c, 0);
  const weight = split.reduce((n, s) => n + s, 0);
  if (total === 0 || !(weight > 0) || counts.length !== split.length) return 1;
  let chi = 0;
  let cells = 0;
  for (let i = 0; i < counts.length; i += 1) {
    const expected = (total * split[i]!) / weight;
    if (expected > 0) {
      chi += (counts[i]! - expected) ** 2 / expected;
      cells += 1;
    } else if (counts[i]! > 0) {
      return 0;
    }
  }
  return cells < 2 ? 1 : chiSquareSf(chi, cells - 1);
}

export interface Proportion {
  /** Units in the arm. */
  readonly n: number;
  /** Of those, how many had the outcome. */
  readonly x: number;
}

/**
 * Pooled two-proportion z test, two-sided: `diff` is b − a, `z` its standard
 * score, `p` the two-sided tail. An empty arm, or a pooled rate of 0 or 1, has no
 * variance to test against: { diff: 0, z: 0, p: 1 } — "cannot say", never a
 * difference.
 */
export function twoProportionTest(a: Proportion, b: Proportion): { diff: number; z: number; p: number } {
  if (a.n === 0 || b.n === 0) return { diff: 0, z: 0, p: 1 };
  const pooled = (a.x + b.x) / (a.n + b.n);
  if (pooled <= 0 || pooled >= 1) return { diff: 0, z: 0, p: 1 };
  const diff = b.x / b.n - a.x / a.n;
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / a.n + 1 / b.n));
  const z = diff / se;
  return { diff, z, p: chiSquareSf(z * z, 1) };
}
