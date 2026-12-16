import { DAILY_LIMIT } from './owner-words';

/**
 * CVL-446 #7 (owner decision 2026-10-22): today's limit for paid search data, ROUNDED to fixed steps, computed once
 * here and nowhere else, so nothing downstream (app, email, MCP, REST) ever sees the exact share. The bands are
 * wide: a read only tells which of a few fixed lines was crossed, so reads before and after calls cannot recover
 * the hidden limit. Each step covers the values nearest its label ("about").
 */
export type LimitStepKey = 'under_1' | 'about_5' | 'about_10' | 'about_25' | 'about_50' | 'about_75' | 'nearly_all' | 'used_up';

/** [upper bound of the share (exclusive), step, the percent sent]. */
const BANDS: ReadonlyArray<readonly [number, LimitStepKey, number]> = [
  [0.01, 'under_1', 0], [0.075, 'about_5', 5], [0.175, 'about_10', 10], [0.375, 'about_25', 25],
  [0.625, 'about_50', 50], [0.875, 'about_75', 75], [1, 'nearly_all', 90],
];
/** Every percent a read can carry. */
export const STEP_PERCENTS: readonly number[] = [...BANDS.map((b) => b[2]), 100];

export interface LimitStep {
  used_step: LimitStepKey;
  /** One of STEP_PERCENTS, never exact. */
  used_percent: number;
  used_words: string;
  /** From about 75%. */
  near_limit: boolean;
}

export function limitStep(spent: number, cap: number, opts: { paused?: string | null } = {}): LimitStep {
  // A spend that is not a number reads as nothing spent; a site with no limit (cap 0) may buy nothing, as readUsage
  // pauses it (0 >= 0): used up, the same on every reader.
  const s = Number.isFinite(spent) ? spent : 0;
  const share = Number.isFinite(cap) && cap > 0 ? s / cap : 1;
  const band = opts.paused === 'site_limit' ? undefined : BANDS.find(([upper]) => share < upper);
  const [, used_step, used_percent] = band ?? [1, 'used_up' as const, 100];
  const used_words = used_step === 'used_up' ? `${DAILY_LIMIT.used_up} ${DAILY_LIMIT.comesBack}` : DAILY_LIMIT[used_step];
  return { used_step, used_percent, used_words, near_limit: used_percent >= 75 };
}
