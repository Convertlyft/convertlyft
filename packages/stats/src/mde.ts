/**
 * THE SMALLEST CHANGE A SPLIT TEST COULD DETECT, AND WHEN NOT TO START ONE.
 *
 * `docs/DESIGN.md` §10c.3.3 and Gate 8c: "Show the minimum detectable effect
 * BEFORE the test starts — 'at your traffic, this can detect a change of about
 * 25% in three weeks; smaller than that, we won't be able to tell.' Refusing to
 * start a test that cannot conclude is more valuable than running it."
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS TYPESCRIPT WHEN §10c.7 SAYS THE STATS ENGINE IS PYTHON
 * ---------------------------------------------------------------------------
 * §10c.7's argument is precise and it is right: JavaScript has no maintained
 * SEQUENTIAL-TESTING library, and hand-porting always-valid inference — the
 * mathematics that decides whether a RESULT may be believed after somebody has
 * peeked at it fifty times — is the worst possible thing to write from scratch.
 * That work stays Python, on `gbstats` + `statsmodels` + `scipy`.
 *
 * THE PRE-TEST REFUSAL IS NOT THAT PROBLEM. It is one textbook sample-size
 * formula for two proportions, solved for the effect instead of for n. At the
 * FIXED α and power below, it needs no special function at all — only two
 * standard-normal quantiles, which are constants, and a bisection. There is no
 * distribution to evaluate, nothing to integrate, and no inference being drawn:
 * the answer is arithmetic about how much traffic exists.
 *
 * So the honest split is: the refusal ships now, in the tag's own language,
 * with no new deployable; the RESULT — an interval, always-valid under peeking
 * — waits for the Python service and for the owner's decision to stand one up.
 * Nothing here reports a result, and nothing here may be extended to.
 *
 * ---------------------------------------------------------------------------
 * α AND POWER ARE FIXED, DELIBERATELY, AND THAT IS WHAT REMOVES THE PROBIT
 * ---------------------------------------------------------------------------
 * Offering a slider for either would mean evaluating the inverse normal CDF,
 * which means shipping a rational approximation of a special function — which
 * is exactly the class of thing §10c.7 says not to hand-write. It would also be
 * a dial nobody in the target audience should touch: an owner who lowers power
 * to make a test "possible" has not made it possible, only made it likelier to
 * mislead them.
 *
 * The two constants below are Φ⁻¹(0.975) and Φ⁻¹(0.80), the standard values for
 * a two-sided 5% test at 80% power. They are quoted to ten digits so that a
 * reader can check them against any table rather than trust this file.
 */

/** Φ⁻¹(0.975) — two-sided, 5%. */
export const Z_ALPHA_TWO_SIDED_5PC = 1.959963985;
/** Φ⁻¹(0.80) — 80% power. */
export const Z_POWER_80PC = 0.8416212336;

/**
 * A test that can only detect a change this large is not a test worth starting.
 *
 * A PRODUCT JUDGEMENT, NOT A MEASUREMENT, and it is stated as one wherever it
 * is shown. 1.0 means "the conversion rate would have to double". No headline
 * swap does that, so a test whose floor is up there cannot tell the owner
 * anything they will actually observe — it can only produce a null result they
 * will misread as "the change did nothing".
 */
export const IMPLAUSIBLE_RELATIVE_MDE = 1.0;

/**
 * THE FORMULA ABOVE IS A NORMAL APPROXIMATION, AND IT STOPS BEING ONE.
 *
 * Everything here approximates a binomial by a normal, which is only sound
 * when each cell has enough expected observations in it. The conventional floor
 * is five expected successes and five expected failures per group.
 *
 * This is not pedantry, and it was found by a test rather than reasoned about
 * in advance: without it, 2 visitors a day for a week (7 per group, at a 2%
 * rate — 0.14 expected conversions) came back with "you could detect a 1,622%
 * change", which is arithmetic that is perfectly correct and completely
 * meaningless. A number this product cannot stand behind is worse than no
 * number, so below this floor the answer is "we cannot say", which is the same
 * answer every other rate in this product gives (§6.4).
 */
export const MIN_EXPECTED_PER_CELL = 5;

/**
 * A NUMBER THAT CAME OUT OF A DATABASE, WHICH IS TO SAY: POSSIBLY A STRING.
 *
 * Every source of `visitorsPerDay` is `count(*)`, which is `bigint`, which
 * node-postgres hands back as a STRING because a bigint can exceed what a
 * double holds; every rate is `numeric`, which both drivers also hand back as a
 * string. `Number.isFinite('250')` is false, so a guard written against the
 * declared type would have refused every real caller — the identical failure
 * `destination-payload.ts` shipped and Gate 8b caught, and the identical reason
 * it survived review: every test input was a TypeScript numeric literal.
 *
 * `packages/db/src/credit-ledger.ts` is the reference implementation of the fix
 * — declare the string, read it with `Number` — and this widens the READER
 * without widening the MEANING: `''`, `'NaN'` and `'Infinity'` all stay
 * missing, because that is what they are.
 */
export type Measured = number | string | null | undefined;

function measured(value: Measured): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface MdeInput {
  /** People per day, measured. Never a guess. A `bigint` column reaches this as
   *  a string; see `measured`. */
  readonly visitorsPerDay: Measured;
  /** The share of them who do the thing being counted, as 0..1. Measured, and
   *  `numeric` on the wire, which means a string. */
  readonly baselineRate: Measured;
  /** How long the test would run. */
  readonly days: Measured;
  /** How many groups the traffic is split between. Two, unless stated. */
  readonly arms?: number;
}

export interface MdeReading {
  /**
   * People in EACH group over the horizon. The denominator, always shown.
   *
   * `null` MEANS WE COULD NOT WORK IT OUT — an input was missing or unusable.
   * `0` MEANS WE WORKED IT OUT AND IT IS ZERO: a real, tiny amount of traffic
   * that leaves each group with nobody in it. These used to be the same value,
   * so one visitor a day — a measurement somebody supplied — was reported as a
   * measurement that was missing. That is the fabricated zero with its polarity
   * reversed, and it is the same lie.
   */
  readonly perArm: number | null;
  /**
   * The smallest detectable change in percentage points, as a MAGNITUDE, or
   * null. It is the figure that holds for every direction `detectable` names,
   * so where both are possible it is the HARDER of the two — a number that
   * holds one way and not the other is a number an owner would act on wrongly.
   */
  readonly absolute: number | null;
  /** The same, as a share of the baseline. 0.25 = "a 25% change". */
  readonly relative: number | null;
  /**
   * The rate `absolute` would land on. It exists so a sentence can say where
   * the rate would have to get to instead of asserting a multiple, and so the
   * direction of the answer is never left implicit.
   */
  readonly alternativeRate: number | null;
  /**
   * WHICH WAY THIS TRAFFIC CAN SEE AT ALL.
   *
   * `both` · `up` · `down` · `null` (neither, so nothing is detectable). A
   * baseline near 100% leaves no room above it for the approximation to
   * describe, and the old upward-only search called that "not enough to tell
   * any two versions apart, however different they are" — while a fall of 12
   * points was comfortably within reach. The sentence has to be able to say
   * which half of the question it is answering.
   */
  readonly detectable: 'both' | 'up' | 'down' | null;
}

/**
 * How many people PER GROUP are needed to detect `p1` vs `p2`.
 *
 * The standard two-proportion sample size, pooled under the null and unpooled
 * under the alternative:
 *
 *     n = [ z_α·√(2·p̄(1-p̄)) + z_β·√(p₁(1-p₁) + p₂(1-p₂)) ]² / (p₂-p₁)²
 *
 * with p̄ = (p₁+p₂)/2. No continuity correction — it makes the answer more
 * conservative and less comparable with what every other tool reports, and the
 * figure shown to an owner is stated as "about" regardless.
 */
export function requiredPerArm(p1: number, p2: number): number {
  const d = Math.abs(p2 - p1);
  if (d === 0) return Number.POSITIVE_INFINITY;
  const pbar = (p1 + p2) / 2;
  const nullTerm = Z_ALPHA_TWO_SIDED_5PC * Math.sqrt(2 * pbar * (1 - pbar));
  const altTerm = Z_POWER_80PC * Math.sqrt(p1 * (1 - p1) + p2 * (1 - p2));
  return ((nullTerm + altTerm) / d) ** 2;
}

/**
 * The smallest detectable change in ONE direction, or null if there is none.
 *
 * `sign` is +1 for a rise and −1 for a fall, and BOTH ARE SEARCHED because a
 * two-sided test detects both. The upper tail alone was what this module used
 * to search, and that produced a FALSE REFUSAL: at 179 people per group and a
 * 90% baseline nothing upward is describable — the alternative cell runs out of
 * non-conversions — so the answer was "not enough to tell any two versions
 * apart, however different they are", while `requiredPerArm(0.9, 0.78)` is
 * 145.3, fewer people than were available. For a module whose whole premise is
 * that refusing beats running, a false refusal is the load-bearing failure.
 *
 * The ceiling is where the ALTERNATIVE group's thinner cell hits
 * `MIN_EXPECTED_PER_CELL`: its non-conversions going up, its conversions going
 * down. Past that the normal approximation is not one and the arithmetic stops
 * meaning anything, which is the same reason the floor exists at all.
 */
function smallestDetectable(perArm: number, baselineRate: number, sign: 1 | -1): number | null {
  const ceiling =
    sign === 1
      ? 1 - MIN_EXPECTED_PER_CELL / perArm - baselineRate
      : baselineRate - MIN_EXPECTED_PER_CELL / perArm;
  if (!(ceiling > 0)) return null;

  // If even the largest change the approximation can describe needs more people
  // than will arrive, this traffic can detect nothing in this direction, and
  // saying so is the answer — not a very large number that reads like one.
  const widest = ceiling * 0.999999;
  if (requiredPerArm(baselineRate, baselineRate + sign * widest) > perArm) return null;

  // `requiredPerArm` is strictly decreasing in the effect size over the interval
  // searched, so bisection converges monotonically and 60 iterations take it far
  // past any precision worth printing.
  let low = 0;
  let high = widest;
  for (let i = 0; i < 60; i += 1) {
    const mid = (low + high) / 2;
    if (requiredPerArm(baselineRate, baselineRate + sign * mid) > perArm) low = mid;
    else high = mid;
  }
  return high;
}

/**
 * The smallest change this much traffic could detect.
 *
 * Solved by bisection rather than in closed form, because the pooled term makes
 * p̄ depend on the answer.
 *
 * Returns nulls rather than a number whenever the question is unanswerable —
 * no traffic, a baseline of exactly 0% or 100%, or a horizon so short that even
 * the largest describable change would need more people than will arrive.
 * MISSING IS NOT ZERO here as everywhere: "we cannot say" and "no effect is
 * detectable" are different answers and only one of them is true.
 *
 * AND `perArm` DISTINGUISHES A THIRD THING. `null` is "we could not work out a
 * denominator"; `0` is "we worked it out and it is nobody". Collapsing them
 * reported a supplied measurement as a missing one.
 */
export function minimumDetectableEffect(input: MdeInput): MdeReading {
  const arms = input.arms ?? 2;
  const visitorsPerDay = measured(input.visitorsPerDay);
  const baselineRate = measured(input.baselineRate);
  const days = measured(input.days);
  const unanswerable: MdeReading = {
    perArm: null,
    absolute: null,
    relative: null,
    alternativeRate: null,
    detectable: null,
  };

  if (
    visitorsPerDay === null ||
    baselineRate === null ||
    days === null ||
    visitorsPerDay <= 0 ||
    days <= 0 ||
    arms < 2 ||
    baselineRate <= 0 ||
    baselineRate >= 1
  ) {
    return unanswerable;
  }

  // A REAL DENOMINATOR FROM HERE ON, EVEN WHEN IT IS ZERO.
  const perArm = Math.floor((visitorsPerDay * days) / arms);
  const nothingDetectable: MdeReading = {
    perArm,
    absolute: null,
    relative: null,
    alternativeRate: null,
    detectable: null,
  };
  if (perArm < 1) return nothingDetectable;

  // THE APPROXIMATION HAS TO HOLD BEFORE ITS ANSWER MEANS ANYTHING, and it has
  // to hold for BOTH cells of the control group — five expected conversions and
  // five expected non-conversions. Only the first was checked, and the second
  // was caught by accident by an upward-only ceiling that no longer exists.
  if (
    perArm * baselineRate < MIN_EXPECTED_PER_CELL ||
    perArm * (1 - baselineRate) < MIN_EXPECTED_PER_CELL
  ) {
    return nothingDetectable;
  }

  const up = smallestDetectable(perArm, baselineRate, 1);
  const down = smallestDetectable(perArm, baselineRate, -1);
  if (up === null && down === null) return nothingDetectable;

  // WHERE BOTH ARE POSSIBLE, THE REPORTED FIGURE IS THE HARDER ONE. Taking the
  // easier would produce a number that holds for a fall and not for a rise —
  // and an owner making an improvement of exactly that size would run a test
  // that cannot conclude, having been told it could. Where only one direction
  // is possible, that one is reported and `detectable` says which it is, so no
  // sentence can imply the other.
  const detectable: 'both' | 'up' | 'down' =
    up !== null && down !== null ? 'both' : up !== null ? 'up' : 'down';
  const upward = up !== null && (down === null || up >= down);
  const absolute = upward ? (up as number) : (down as number);
  return {
    perArm,
    absolute,
    relative: absolute / baselineRate,
    alternativeRate: baselineRate + (upward ? absolute : -absolute),
    detectable,
  };
}

export interface TestReadiness extends MdeReading {
  /** May a split test on this traffic conclude anything? */
  readonly canConclude: boolean;
  /** The owner's sentence. Always present, always says the denominators. */
  readonly because: string;
}

/** A whole percentage where it reads as one, one decimal where it does not. */
function pct(value: number): string {
  const asPercent = value * 100;
  if (asPercent >= 10) return `${Math.round(asPercent)}%`;
  return `${Math.round(asPercent * 10) / 10}%`;
}

function people(n: number): string {
  return n === 1 ? '1 person' : `${n.toLocaleString('en-GB')} people`;
}

/** "1 day" · "21 days". A horizon of one day is not "1 days". */
function horizon(days: number): string {
  return days === 1 ? '1 day' : `${days.toLocaleString('en-GB')} days`;
}

/**
 * Whether to start, and the sentence either way.
 *
 * NOT STARTING IS A FEATURE (§10c.3.3), so the refusal is as carefully written
 * as the go-ahead, and both of them carry the denominators. A sentence about a
 * test that does not say how many people it is about is the kind of number this
 * product exists to argue against.
 *
 * FOUR BRANCHES, AND THE FIRST TWO WERE ONE. §6.4's three states, in order:
 *   never attempted        — an input is missing, so there is no denominator.
 *   attempted, no answer   — a real denominator, and it is nobody, or it is too
 *                            few for the arithmetic to mean anything.
 *   attempted, nothing met the bar — a real answer, and it is out of reach.
 *   and then the go-ahead.
 */
export function testReadiness(input: MdeInput): TestReadiness {
  const reading = minimumDetectableEffect(input);
  const days = measured(input.days);
  const over = days === null ? 'Over the window you named' : `Over ${horizon(days)}`;
  const arms = input.arms ?? 2;

  // NEVER ATTEMPTED — one of the two measurements this needs is not there.
  if (reading.perArm === null) {
    return {
      ...reading,
      canConclude: false,
      because:
        'We cannot work this out yet. That needs a measured number of visitors and a measured share of them ' +
        'doing the thing you count, and one of those is missing.',
    };
  }

  // ATTEMPTED, AND THE ANSWER IS NOBODY. A real reading, and it is zero — which
  // is a different sentence from the one above and must never borrow its words.
  if (reading.perArm === 0) {
    return {
      ...reading,
      canConclude: false,
      because:
        `${over}, splitting that traffic ${arms} ways leaves each group with nobody in it. ` +
        'There is nothing here to test with yet — this is what your traffic says, not something we could not read.',
    };
  }

  if (reading.relative === null || reading.alternativeRate === null) {
    return {
      ...reading,
      canConclude: false,
      because:
        `${over} each group would get about ${people(reading.perArm)}. That is not enough to tell any ` +
        'two versions of a page apart, however different they are — so a test here would end with no answer, ' +
        'which reads like “it made no difference” and is not the same thing.',
    };
  }

  if (reading.relative >= IMPLAUSIBLE_RELATIVE_MDE) {
    return {
      ...reading,
      canConclude: false,
      because:
        `${over} each group would get about ${people(reading.perArm)}, and the smallest change we could ` +
        `tell apart from chance is about ${pct(reading.relative)} — your rate would have to move from ` +
        // READ OFF THE READING, NOT ASSERTED. This clause used to end "the rate
        // would have to roughly double" next to a printed 263%, which is a
        // constant describing a variable and was wrong wherever the two
        // disagreed.
        `${pct(measured(input.baselineRate) as number)} to about ${pct(reading.alternativeRate)}. ` +
        'Changing some words does not usually do that, so a test here would almost certainly end with no answer. ' +
        'We would rather say that now than after you have waited.',
    };
  }

  const baseline = measured(input.baselineRate) as number;
  const denominators = `${over} each group would get about ${people(reading.perArm)}.`;

  // ONE DIRECTION ONLY, AND THE SENTENCE SAYS WHICH. A baseline near 100% has
  // no room above it for the approximation to describe; a baseline sitting on
  // the sample floor has none below. Reporting the reachable half and naming
  // the unreachable one is the whole of "we can see X, we cannot see Y, and
  // here is why".
  if (reading.detectable !== 'both') {
    const falling = reading.detectable === 'down';
    return {
      ...reading,
      canConclude: true,
      because:
        `${denominators} At your current rate that is enough to spot it ` +
        `${falling ? 'falling' : 'rising'} to about ${pct(reading.alternativeRate)} or ` +
        `${falling ? 'lower' : 'higher'}. A move the other way we could not tell apart from chance at all ` +
        `at this traffic, because there is too little room ${falling ? 'above' : 'below'} ${pct(baseline)} ` +
        'for the arithmetic to say anything.',
    };
  }

  return {
    ...reading,
    canConclude: true,
    because:
      `${denominators} At your current rate that is enough ` +
      `to spot a change of roughly ${pct(reading.relative)} or bigger, up or down — your rate reaching about ` +
      `${pct(reading.alternativeRate)}. Anything smaller than that we would not be ` +
      'able to tell apart from an ordinary quiet week.',
  };
}
