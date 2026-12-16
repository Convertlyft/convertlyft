import { describe, expect, it } from 'vitest';
import { fitsToday } from '../lib/tools/spend';
import { limitStep } from '../../../packages/db/src/daily-limit';

/**
 * CVL-446 #7 (owner decision c; review of #1485): a dry run says whether a call fits today from the ROUNDED state
 * only. It takes no estimate, so dry runs at different sizes (research `limit` 1..200) cannot measure what is left.
 */
const at = (spent: number, cap = 40, paused: string | null = null) => ({ ...limitStep(spent, cap, { paused }), paused });
describe('fits_today', () => {
  it('yes under about 75%, unsure from about 75%, no when used up or paused', () => {
    expect(fitsToday(at(5))).toBe('yes');
    expect(fitsToday(at(24))).toBe('yes');
    expect(fitsToday(at(26))).toBe('unsure');
    expect(fitsToday(at(39))).toBe('unsure');
    expect(fitsToday(at(40))).toBe('no');
    expect(fitsToday(at(1, 40, 'platform'))).toBe('no');
  });
  it('is the same for every spend inside one step, so it cannot measure what is left', () => {
    const answers = new Set<string>();
    for (let spent = 15; spent < 24.9; spent += 0.13) answers.add(fitsToday(at(spent)));
    expect([...answers]).toEqual(['yes']);
    // fitsToday takes no estimate at all: there is no input an agent could vary.
    expect(fitsToday.length).toBe(1);
  });
});
