/**
 * G5 (SPEED-SCALE-BUILD) — the results engine for an owner's test.
 *
 * ALWAYS-VALID INTERVALS. Owners look every day. A fixed-sample z test read
 * daily "finds" a winner in an A/A test far more often than 5% of the time;
 * a mixture sequential test (mSPRT, normal mixture over the effect) gives an
 * interval that holds at every look, so checking early never fakes a win.
 *
 *   half-width = sqrt( 2·v·(v+τ²)/τ² · ln( sqrt((v+τ²)/v) / α ) )
 *
 * with v the variance of the difference and τ the absolute effect the owner
 * said was worth acting on (minEffect × the original's rate).
 *
 * CUPED. Each exposed visitor's own pre-period (did the goal in the 28 days
 * before first seeing the test) is a covariate: θ = cov(X,Y)/var(X), pooled,
 * and each arm's rate is adjusted by θ·(x̄_arm − x̄). Same expected effect,
 * less noise — so results arrive sooner on the same traffic.
 *
 * Pure: every figure comes from the counts one query returned
 * (experiment-results.ts readArmStats), and every sentence carries only those.
 */
import { srmPValue } from './experiment-stats';
import { SRM_ALPHA } from './experiment-results';

export interface ArmStats {
  readonly arm: string;
  readonly control: boolean;
  /** People exposed. */
  readonly n: number;
  /** Of those, did the goal after first exposure. */
  readonly y: number;
  /** Of those, did the goal in the pre-period (the CUPED covariate). */
  readonly xs: number;
  /** Of those, both. */
  readonly xy: number;
}

export type Verdict = 'ship' | 'roll_back' | 'keep_running' | 'look';

export interface VariantJudgement {
  readonly arm: string;
  readonly verdict: Verdict;
  /** Relative change against the original, as fractions (0.05 = +5%). */
  readonly low: number;
  readonly high: number;
  readonly point: number;
  /** People the comparison rests on (this version + the original). */
  readonly people: number;
  /** For keep_running: about how many more people (all arms) before it can be called. */
  readonly morePeople: number | null;
  /** roll_back because it does worse — not merely "no gain worth acting on". */
  readonly harm: boolean;
  readonly line: string;
}

export interface TestJudgement {
  readonly srm: boolean;
  readonly variants: VariantJudgement[];
}

export interface JudgeOptions {
  readonly split: readonly number[];
  /** Smallest relative improvement worth acting on, set at launch (0.1 = 10%). */
  readonly minEffect: number;
  readonly alpha?: number;
}

const ALPHA = 0.05;
/** Below this many people in an arm nothing is called. */
const MIN_PER_ARM = 100;

export const versionLabel = (arm: string): string =>
  arm === 'control' ? 'the original' : `Version ${String.fromCharCode(65 + Number(arm.replace(/\D/g, '') || 1))}`;

const pct = (f: number): string => `${f >= 0 ? '+' : '−'}${Math.abs(Math.round(f * 100))}%`;
const n = (x: number): string => x.toLocaleString('en-GB');

/** The always-valid half-width for a difference with variance `v` (mSPRT, mixing variance `tau2`). */
export function halfWidth(v: number, tau2: number, alpha: number = ALPHA): number {
  if (!(v > 0)) return Number.POSITIVE_INFINITY;
  return Math.sqrt(((2 * v * (v + tau2)) / tau2) * Math.log(Math.sqrt((v + tau2) / v) / alpha));
}

export function judgeTest(arms: readonly ArmStats[], opts: JudgeOptions): TestJudgement {
  const alpha = opts.alpha ?? ALPHA;
  const weights = opts.split.length === arms.length ? opts.split : arms.map(() => 1);
  const srm = srmPValue(arms.map((a) => a.n), weights) < SRM_ALPHA;
  const control = arms.find((a) => a.control);
  const variants = arms.filter((a) => !a.control);
  if (!control) return { srm, variants: [] };

  // CUPED θ, pooled over every exposed person.
  const N = arms.reduce((s, a) => s + a.n, 0);
  const mx = N > 0 ? arms.reduce((s, a) => s + a.xs, 0) / N : 0;
  const my = N > 0 ? arms.reduce((s, a) => s + a.y, 0) / N : 0;
  const cov = N > 0 ? arms.reduce((s, a) => s + a.xy, 0) / N - mx * my : 0;
  const varX = mx * (1 - mx);
  const theta = varX > 0 ? cov / varX : 0;

  const adjusted = (a: ArmStats) => {
    if (a.n === 0) return { mean: 0, varUnit: 0 };
    const py = a.y / a.n;
    const px = a.xs / a.n;
    const cxy = a.xy / a.n - px * py;
    const varUnit = py * (1 - py) + theta * theta * px * (1 - px) - 2 * theta * cxy;
    return { mean: py - theta * (px - mx), varUnit: Math.max(varUnit, 1e-9) };
  };
  const c = adjusted(control);
  const base = control.n > 0 ? control.y / control.n : 0;

  return {
    srm,
    variants: variants.map((vArm) => {
      const v = adjusted(vArm);
      const people = control.n + vArm.n;
      const label = versionLabel(vArm.arm);
      const variance = (vArm.n > 0 ? v.varUnit / vArm.n : Infinity) + (control.n > 0 ? c.varUnit / control.n : Infinity);
      const tauAbs = Math.max(opts.minEffect * base, 1e-4);
      const half = halfWidth(variance, tauAbs * tauAbs, alpha);
      const diff = v.mean - c.mean;
      const rel = (x: number) => (base > 0 ? x / base : 0);
      const low = rel(diff - half);
      const high = rel(diff + half);
      const point = rel(diff);
      const out = (verdict: Verdict, line: string, extra: Partial<VariantJudgement> = {}): VariantJudgement => ({
        arm: vArm.arm, verdict, low: Number.isFinite(low) ? low : -1, high: Number.isFinite(high) ? high : 1, point,
        people, morePeople: null, harm: false, line, ...extra,
      });

      if (srm) {
        return out('look', 'Needs a look: people are not arriving in the split you set, so something is filtering one version. Results are paused until that is explained.');
      }
      if (control.n < MIN_PER_ARM || vArm.n < MIN_PER_ARM || control.y === 0 || !Number.isFinite(half)) {
        return out('keep_running', `Keep running: ${label} and the original need at least ${n(MIN_PER_ARM)} people each, and some of them doing the goal, before anything can be said.`);
      }
      const range = `${pct(low)} to ${pct(high)}`;
      if (low > 0 && high >= opts.minEffect) {
        return out('ship', `Ship ${label}: it gets more people to the goal than the original — ${range}, on ${n(people)} people.`);
      }
      if (high < 0) {
        return out('roll_back', `Roll back ${label}: it gets fewer people to the goal than the original — ${range}, on ${n(people)} people.`, { harm: true });
      }
      if (high < opts.minEffect) {
        return out('roll_back', `Roll back ${label}: it will not beat the original by the ${Math.round(opts.minEffect * 100)}% you set — ${range}, on ${n(people)} people.`);
      }
      // About how many more people until the interval is narrower than the effect that matters.
      const target = (opts.minEffect * base) / 2;
      const scale = (half / target) ** 2;
      const more = Math.max(0, Math.ceil((scale - 1) * people));
      return out(
        'keep_running',
        `Keep running: about ${n(more)} more people before this can be called. So far ${label} is between ${pct(low)} and ${pct(high)} against the original.`,
        { morePeople: more },
      );
    }),
  };
}
