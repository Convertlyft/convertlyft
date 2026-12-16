/**
 * CAN THIS TEST EVER FINISH? — the question an A/B feature must answer before
 * it offers to run one.
 *
 * MEASURED ON REAL DATA, 2026-08-31, and the arithmetic is why this file is not
 * [removed when published: a note that named a real site or a private business detail]
 * day. Its best commerce goal, `add_to_cart`, reaches 13 visitors — a baseline
 * near 1%. No purchase event has ever been sent.
 *
 *   detecting a 50% relative lift on 1%  ≈ 7,900 per arm ≈ 290 days
 * [removed when published: a note that named a real site or a private business detail]
 *   a proximal goal at 20%, 20% lift     ≈ 1,700 per arm ≈ 9 weeks
 *
 * A conversion-goal A/B test on that site cannot conclude. Ever. So a product
 * that starts one is not measuring anything — it is generating a green arrow on
 * noise, on a live client site, which is the exact failure `voice.md` names when
 * it forbids "your traffic is up 40% because of our change".
 *
 * An A/B tool without this calculation is a random number generator with a good
 * user interface.
 *
 * WHAT IT GOVERNS, AND WHAT IT MUST NOT (D17). Experiments only. A
 * RECOMMENDATION — "your call-to-action sits below the fold" — claims no effect
 * size, so power has nothing to say about it, and gating advice behind a test
 * that 55 visitors a day can never satisfy would make the product mute exactly
 * when it has the most to say. See `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md`
 * §7.
 */

/** Two arms, control and one variant, which is the only shape §7 recommends. */
export const DEFAULT_ARMS = 2;

/**
 * The horizon past which a test is refused rather than offered.
 *
 * Ninety days is not a statistical constant — it is a judgement about what an
 * owner will actually wait for, and it is deliberately generous: a test that
 * takes a whole quarter is already a bad idea, and one taking longer is a
 * decision nobody will be around to act on. The orchestrator may never suggest
 * a test past this line; the owner may override it and the experiment then
 * carries `underpowered` for life.
 */
export const MAX_REASONABLE_DAYS = 90;

export interface PowerInput {
  /** Conversions ÷ exposed, as a proportion. 0.01 is one percent. */
  readonly baselineRate: number;
  /** The RELATIVE lift worth detecting. 0.2 is "twenty percent better". */
  readonly relativeLift: number;
  /** Visitors entering the experiment per day, across all arms. */
  readonly visitorsPerDay: number;
  readonly arms?: number;
}

export interface PowerVerdict {
  /** Visitors needed in EACH arm. */
  readonly perArm: number;
  readonly totalNeeded: number;
  /** Whole days, rounded up. `null` when no traffic arrives at all — that is
   *  "never", and a number would dress it up as a wait. */
  readonly days: number | null;
  /** Can the orchestrator offer this test unprompted? */
  readonly feasible: boolean;
  /** One sentence for the owner, in the product's voice. */
  readonly line: string;
}

/**
 * Sample size per arm for a two-proportion test at 80% power, α = 0.05
 * two-sided.
 *
 *   n ≈ 16 · p̄(1 − p̄) / δ²
 *
 * The 16 is (1.96 + 0.84)² ≈ 7.85, doubled for two arms and rounded up — the
 * standard planning approximation, and honest at this precision. Its one trap
 * is the variance term: p̄ is the POOLED rate, the midpoint of the two arms,
 * NOT the baseline. Using the baseline understates the requirement, and it
 * understates it in the dangerous direction — a test that looks reachable and
 * [removed when published: a note that named a real site or a private business detail]
 * arm and the true 7,900.
 */
export function samplePerArm(baselineRate: number, relativeLift: number): number {
  const p1 = baselineRate;
  const p2 = baselineRate * (1 + relativeLift);
  const delta = p2 - p1;
  if (!(delta > 0) || !(p1 > 0) || p2 >= 1) return Number.POSITIVE_INFINITY;
  const pooled = (p1 + p2) / 2;
  return Math.ceil((16 * pooled * (1 - pooled)) / (delta * delta));
}

/** Days as a person says them: weeks past a fortnight, months past a season. */
function humanDays(days: number): string {
  if (days <= 21) return `${days} days`;
  if (days <= 120) return `about ${Math.round(days / 7)} weeks`;
  if (days <= 730) return `about ${Math.round(days / 30)} months`;
  return `about ${(days / 365).toFixed(1)} years`;
}

/**
 * The pre-flight. Never throws — an impossible test is a VERDICT with a
 * sentence, not an exception, because the owner is owed the reason and the
 * orchestrator is owed something it can put in a suggestion.
 */
export function experimentPower(input: PowerInput): PowerVerdict {
  const arms = Math.max(2, Math.trunc(input.arms ?? DEFAULT_ARMS));
  const perArm = samplePerArm(input.baselineRate, input.relativeLift);

  if (!Number.isFinite(perArm)) {
    return {
      perArm: Number.POSITIVE_INFINITY,
      totalNeeded: Number.POSITIVE_INFINITY,
      days: null,
      feasible: false,
      line:
        'This test cannot be sized: with the baseline and the lift as given there is no difference to ' +
        'detect. Pick a goal this site actually records, and a lift worth acting on.',
    };
  }

  const totalNeeded = perArm * arms;
  const perDay = input.visitorsPerDay;

  // NO TRAFFIC IS "NEVER", NOT A BIG NUMBER. Dividing by zero would give
  // Infinity days and read as a wait; this says the true thing instead.
  if (!(perDay > 0)) {
    return {
      perArm,
      totalNeeded,
      days: null,
      feasible: false,
      line:
        `This test needs ${perArm.toLocaleString('en-GB')} visitors in each arm, and nothing is arriving ` +
        'at this page yet — so it would never finish. Get traffic to it first; the test is the easy part.',
    };
  }

  const days = Math.ceil(totalNeeded / perDay);
  const feasible = days <= MAX_REASONABLE_DAYS;
  return {
    perArm,
    totalNeeded,
    days,
    feasible,
    line: feasible
      ? `At your current traffic this needs ${perArm.toLocaleString('en-GB')} visitors in each arm — ` +
        `${humanDays(days)} before it can tell you anything.`
      : `At your current traffic this needs ${perArm.toLocaleString('en-GB')} visitors in each arm, which is ` +
        `${humanDays(days)}. That is too long to be worth starting: the site will have changed underneath it. ` +
        'A goal that happens more often — a click on the element itself rather than a purchase — is the ' +
        'test this traffic can actually finish.',
  };
}
