import { describe, expect, it } from 'vitest';
import {
  IMPLAUSIBLE_RELATIVE_MDE,
  MIN_EXPECTED_PER_CELL,
  Z_ALPHA_TWO_SIDED_5PC,
  Z_POWER_80PC,
  minimumDetectableEffect,
  requiredPerArm,
  testReadiness,
} from '../src/mde';

/**
 * REFUSING A TEST THAT CANNOT CONCLUDE — §10c.3.3, and Gate 8c's second half.
 *
 * The whole point of this file is that the arithmetic is CHECKABLE AGAINST
 * PUBLISHED TABLES rather than trusted. Every expected number below is either a
 * textbook sample size somebody can look up, or an internal-consistency
 * property (round-tripping the solver against the formula it solves), never a
 * number this suite invented to match what the code happened to produce.
 */

describe('the two constants', () => {
  it('are the standard normal quantiles, to the digits every table agrees on', () => {
    // Φ⁻¹(0.975) and Φ⁻¹(0.80). Quoted rather than computed precisely so that
    // no probit implementation has to ship — see the module header.
    expect(Z_ALPHA_TWO_SIDED_5PC).toBeCloseTo(1.959964, 6);
    expect(Z_POWER_80PC).toBeCloseTo(0.8416212, 7);
  });
});

describe('the sample size, against published values', () => {
  it('matches the textbook figure for 10% vs 15% at 5% / 80%', () => {
    // The standard worked example for two proportions, pooled under the null:
    // ~686 per group. Every published calculator lands between 681 and 690
    // depending on rounding and continuity correction; ours must be in that
    // band or it is not the same formula.
    const n = requiredPerArm(0.1, 0.15);
    expect(n).toBeGreaterThan(680);
    expect(n).toBeLessThan(700);
  });

  it('matches the textbook figure for 50% vs 60%', () => {
    // ~388 per group at 5% / 80%, two-sided.
    const n = requiredPerArm(0.5, 0.6);
    expect(n).toBeGreaterThan(380);
    expect(n).toBeLessThan(400);
  });

  it('is symmetric, and explodes as the difference vanishes', () => {
    expect(requiredPerArm(0.1, 0.15)).toBeCloseTo(requiredPerArm(0.15, 0.1), 6);
    expect(requiredPerArm(0.1, 0.1)).toBe(Number.POSITIVE_INFINITY);
    expect(requiredPerArm(0.1, 0.1001)).toBeGreaterThan(requiredPerArm(0.1, 0.11));
  });
});

describe('solving it for the effect instead of for n', () => {
  it('round-trips: the effect it returns needs exactly the traffic available', () => {
    // The strongest check available without a second implementation — the
    // answer is fed back into the formula it was solved from.
    const reading = minimumDetectableEffect({ visitorsPerDay: 500, baselineRate: 0.03, days: 21 });
    expect(reading.absolute).not.toBeNull();
    const needed = requiredPerArm(0.03, 0.03 + (reading.absolute as number));
    const perArm = reading.perArm as number;
    expect(needed).toBeLessThanOrEqual(perArm);
    expect(needed).toBeGreaterThan(perArm * 0.999);
  });

  it('more traffic detects a smaller change, and less detects a bigger one', () => {
    const small = minimumDetectableEffect({ visitorsPerDay: 100, baselineRate: 0.03, days: 21 });
    const large = minimumDetectableEffect({ visitorsPerDay: 10_000, baselineRate: 0.03, days: 21 });
    expect(large.relative as number).toBeLessThan(small.relative as number);
  });

  it('splits the traffic between the arms, and says the per-arm denominator', () => {
    const two = minimumDetectableEffect({ visitorsPerDay: 1000, baselineRate: 0.05, days: 20 });
    expect(two.perArm).toBe(10_000);
    const three = minimumDetectableEffect({ visitorsPerDay: 1000, baselineRate: 0.05, days: 20, arms: 3 });
    expect(three.perArm).toBe(6_666);
    expect(three.relative as number).toBeGreaterThan(two.relative as number);
  });

  it('answers "we cannot say" rather than a number it cannot support', () => {
    // MISSING IS NOT ZERO. Each of these is unanswerable, and none of them is
    // "no effect is detectable".
    for (const input of [
      { visitorsPerDay: 0, baselineRate: 0.03, days: 21 },
      { visitorsPerDay: 500, baselineRate: 0, days: 21 },
      { visitorsPerDay: 500, baselineRate: 1, days: 21 },
      { visitorsPerDay: 500, baselineRate: 0.03, days: 0 },
      { visitorsPerDay: Number.NaN, baselineRate: 0.03, days: 21 },
    ]) {
      expect(minimumDetectableEffect(input).relative, JSON.stringify(input)).toBeNull();
    }
  });

  it('refuses to answer where the normal approximation is not one', () => {
    // FOUND BY THIS TEST, not reasoned about in advance. 7 people per group at
    // a 2% rate is 0.14 expected conversions; the arithmetic happily returned
    // "you could detect a 1,622% change", which is correct and meaningless. The
    // floor is five expected conversions per group (MIN_EXPECTED_PER_CELL), and
    // below it the answer is "we cannot say" — never a very large number that
    // reads like one.
    const reading = minimumDetectableEffect({ visitorsPerDay: 2, baselineRate: 0.02, days: 7 });
    expect(reading.perArm).toBe(7);
    expect((reading.perArm as number) * 0.02).toBeLessThan(MIN_EXPECTED_PER_CELL);
    expect(reading.relative).toBeNull();
  });

  it('answers at exactly the floor, so the floor is a floor and not a fog', () => {
    // 250 per group at 2% is exactly 5 expected conversions: the first traffic
    // this function will answer for.
    const just = minimumDetectableEffect({ visitorsPerDay: 25, baselineRate: 0.02, days: 20 });
    expect(just.perArm).toBe(250);
    expect(just.relative).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// NOT STARTING IS A FEATURE
// ---------------------------------------------------------------------------

describe('whether to start at all', () => {
  it('a busy site is told what it could detect, with its denominators', () => {
    const ready = testReadiness({ visitorsPerDay: 4000, baselineRate: 0.03, days: 21 });
    expect(ready.canConclude).toBe(true);
    expect(ready.because).toContain('42,000 people');
    expect(ready.because).toMatch(/change of roughly \d+(\.\d)?%/);
    // The limit, in the same breath as the finding.
    expect(ready.because).toContain('Anything smaller than that we would not be able to tell');
  });

  it('a small shop is REFUSED, and told why before it waits three weeks', () => {
    const ready = testReadiness({ visitorsPerDay: 40, baselineRate: 0.02, days: 21 });
    expect(ready.canConclude).toBe(false);
    expect(ready.because).toContain('420 people');
    expect(ready.because).toContain('rather say that now than after you have waited');
    // It still states the floor rather than only saying no.
    expect(ready.relative === null || ready.relative >= IMPLAUSIBLE_RELATIVE_MDE).toBe(true);
  });

  it('a refusal never reads as "the change did nothing"', () => {
    // The single most dangerous misreading of an underpowered test, and the
    // reason the refusal exists at all.
    const ready = testReadiness({ visitorsPerDay: 3, baselineRate: 0.02, days: 14 });
    expect(ready.canConclude).toBe(false);
    expect(ready.because).toContain('reads like “it made no difference” and is not the same thing');
  });

  it('says "we cannot work this out" when a denominator is missing', () => {
    const ready = testReadiness({ visitorsPerDay: 0, baselineRate: 0.03, days: 21 });
    expect(ready.canConclude).toBe(false);
    expect(ready.because).toContain('cannot work this out yet');
    // Never a fabricated figure to fill the gap.
    expect(ready.relative).toBeNull();
  });

  it('every sentence carries a denominator or says it has none', () => {
    for (const input of [
      { visitorsPerDay: 4000, baselineRate: 0.03, days: 21 },
      { visitorsPerDay: 40, baselineRate: 0.02, days: 21 },
      { visitorsPerDay: 3, baselineRate: 0.02, days: 14 },
    ]) {
      expect(testReadiness(input).because, JSON.stringify(input)).toMatch(/people|visitors/);
    }
  });

  it('reports NOTHING about a result — that is the Python service, and it is not built', () => {
    // §10c.4: a split test may report an interval, bounded by its own power.
    // This module is the PRE-test refusal and must never grow into the other
    // half by accident.
    const ready = testReadiness({ visitorsPerDay: 4000, baselineRate: 0.03, days: 21 });
    for (const banned of ['won', 'winner', 'better', 'worked', 'improved', 'significant']) {
      expect(ready.because.toLowerCase(), banned).not.toContain(banned);
    }
  });
});

// ---------------------------------------------------------------------------
// THE FOUR FAILURES A REVIEW FOUND IN THIS MODULE, BEFORE ANYTHING IMPORTS IT
// ---------------------------------------------------------------------------

/**
 * `perArm: 0` MEANT TWO OPPOSITE THINGS, and one of them was the fabricated
 * zero this product exists to argue against.
 *
 * It was returned for unusable input AND for a real, tiny sample — so one
 * visitor a day for a day, a measurement somebody actually supplied, came back
 * as "one of those is missing". A supplied number reported as absent is the
 * exact polarity of the invented `crash_free_rate: 1`, pointing the other way.
 */
describe('a supplied measurement is never reported as a missing one', () => {
  it('separates "we could not work out a denominator" from "the denominator is zero"', () => {
    const missing = minimumDetectableEffect({ visitorsPerDay: 0, baselineRate: 0.02, days: 1 });
    const tiny = minimumDetectableEffect({ visitorsPerDay: 1, baselineRate: 0.02, days: 1 });
    expect(missing.perArm).toBeNull();
    // One visitor split two ways really is nobody per group. That is an answer.
    expect(tiny.perArm).toBe(0);
  });

  it('and the two get different sentences, neither of which is the other', () => {
    const missing = testReadiness({ visitorsPerDay: 0, baselineRate: 0.02, days: 1 });
    const tiny = testReadiness({ visitorsPerDay: 1, baselineRate: 0.02, days: 1 });
    expect(missing.because).toContain('cannot work this out yet');
    expect(tiny.because).not.toContain('is missing');
    expect(tiny.because).toContain('nobody');
    expect(missing.canConclude).toBe(false);
    expect(tiny.canConclude).toBe(false);
  });
});

/**
 * `Number.isFinite` ON A VALUE THE DOC CALLS "MEASURED, NEVER A GUESS".
 *
 * Every source of `visitorsPerDay` is `count(*)`, which is `bigint`, which BOTH
 * drivers hand back as a STRING — node-postgres leaves it unparsed because a
 * bigint can exceed what a double holds. `Number.isFinite('250')` is false, so
 * the first real caller would have got "we cannot work this out" for a busy
 * site. `packages/db/src/credit-ledger.ts` is the reference: declare the string,
 * read it with `Number`.
 *
 * Every input in the tests above is a TypeScript numeric literal, which is
 * precisely the blind spot that hid the same bug in `destination-payload.ts`
 * until Gate 8b ran it against a database.
 */
describe('the inputs arrive from a driver, not from a literal', () => {
  it('reads a numeric column handed back as a string', () => {
    const asStrings = minimumDetectableEffect({
      visitorsPerDay: '250',
      baselineRate: '0.03',
      days: '21',
    });
    const asNumbers = minimumDetectableEffect({ visitorsPerDay: 250, baselineRate: 0.03, days: 21 });
    expect(asStrings).toEqual(asNumbers);
    expect(asStrings.relative).not.toBeNull();
  });

  it('a string that is not a finite number is still missing, not zero', () => {
    for (const bad of ['', '  ', 'NaN', 'Infinity', 'lots']) {
      expect(minimumDetectableEffect({ visitorsPerDay: bad, baselineRate: 0.03, days: 21 }).perArm).toBeNull();
    }
  });
});

/**
 * THE BISECTION SEARCHED ONLY UPWARDS, so it could refuse a test it could run.
 *
 * At 179 people per group and a 90% baseline it answered "not enough to tell
 * any two versions apart, however different they are" — while
 * `requiredPerArm(0.9, 0.78) = 145.3`, which is fewer people than were
 * available. For a module whose whole premise is that refusing beats running,
 * a FALSE refusal is the load-bearing failure.
 */
describe('a refusal is never false', () => {
  it('finds a change it can detect downwards when it cannot detect one upwards', () => {
    const reading = minimumDetectableEffect({ visitorsPerDay: 358, baselineRate: 0.9, days: 1 });
    expect(reading.perArm).toBe(179);
    expect(requiredPerArm(0.9, 0.78)).toBeLessThan(179);
    expect(reading.relative).not.toBeNull();
    // And what it found is no bigger than the change we know is detectable.
    expect(reading.absolute as number).toBeLessThanOrEqual(0.12);
    expect(reading.alternativeRate as number).toBeLessThan(0.9);
  });

  it('the answer round-trips through the formula, in whichever direction it came from', () => {
    const reading = minimumDetectableEffect({ visitorsPerDay: 358, baselineRate: 0.9, days: 1 });
    const needed = requiredPerArm(0.9, reading.alternativeRate as number);
    expect(needed).toBeLessThanOrEqual(reading.perArm as number);
    expect(needed).toBeGreaterThan((reading.perArm as number) * 0.999);
  });

  it('still refuses where nothing at all is detectable, in either direction', () => {
    const reading = minimumDetectableEffect({ visitorsPerDay: 30, baselineRate: 0.5, days: 1 });
    expect(reading.perArm).toBe(15);
    expect(reading.relative).toBeNull();
    expect(testReadiness({ visitorsPerDay: 30, baselineRate: 0.5, days: 1 }).canConclude).toBe(false);
  });
});

/**
 * "THE RATE WOULD HAVE TO ROUGHLY DOUBLE" DESCRIBED A CONSTANT, NOT THE NUMBER
 * PRINTED BESIDE IT. 263% is not doubling.
 */
describe('every clause of the refusal is derived from the reading', () => {
  it('names the two rates instead of asserting a multiple', () => {
    const ready = testReadiness({ visitorsPerDay: 500, baselineRate: 0.02, days: 1 });
    expect(ready.canConclude).toBe(false);
    expect(ready.because).not.toContain('double');
    // 2% -> about 7.3%, both read off the reading itself rather than asserted.
    expect(ready.because).toContain('from 2% to about 7.3%');
  });

  it('counts one day as one day', () => {
    expect(testReadiness({ visitorsPerDay: 500, baselineRate: 0.02, days: 1 }).because).toContain('1 day');
    expect(testReadiness({ visitorsPerDay: 500, baselineRate: 0.02, days: 1 }).because).not.toContain('1 days');
  });

  it('a go-ahead names where the rate would have to land, too', () => {
    const ready = testReadiness({ visitorsPerDay: 4000, baselineRate: 0.03, days: 21 });
    expect(ready.canConclude).toBe(true);
    expect(ready.alternativeRate).not.toBeNull();
    expect(ready.because).toContain('42,000 people');
  });
});

describe('a figure that holds one way and not the other is not reported as if it holds both', () => {
  it('reports the HARDER direction when both are reachable', () => {
    const reading = minimumDetectableEffect({ visitorsPerDay: 500, baselineRate: 0.03, days: 21 });
    expect(reading.detectable).toBe('both');
    const absolute = reading.absolute as number;
    // Both round-trips must fit inside the traffic, or the figure is a promise
    // this traffic cannot keep in one of the two directions.
    expect(requiredPerArm(0.03, 0.03 + absolute)).toBeLessThanOrEqual(reading.perArm as number);
    expect(requiredPerArm(0.03, 0.03 - absolute)).toBeLessThanOrEqual(reading.perArm as number);
  });

  it('names the one direction it can see, and why the other is out of reach', () => {
    const ready = testReadiness({ visitorsPerDay: 358, baselineRate: 0.9, days: 1 });
    expect(ready.detectable).toBe('down');
    expect(ready.canConclude).toBe(true);
    expect(ready.because).toContain('falling to about 79%');
    expect(ready.because).toContain('too little room above 90%');
    // And it never claims the unreachable half.
    expect(ready.because).not.toContain('however different they are');
  });
});
