/** How far a predicted metric must move, in its direction, for verifyDue's judge() (store.ts) to call it improved.
 *  Its own file so the to-do's "How we'll check" (check-line.ts) says the same bar without importing the store.
 *  CVL-921 S14 (owner Q-S14 (1)): it is also math.ts diffVerdict's bar, so every Worked and every verdict needs it. */
export const MOVE_BAND = 0.2;

/** CVL-921 S14 (owner Q-S14 (4)): metrics that are bare counts, not a share of visits, even when a signal carries a
 *  denominator (an error's reports per visit can pass 1). They get no verdict and no Worked line. */
const COUNT_METRICS = new Set(['error.thrown', 'seo.brand_unrecognised']);

/** Whether a prediction's metric (`signalKey[:subject]`) is a bare count. */
export const isCountMetric = (metric: string | null | undefined): boolean =>
  COUNT_METRICS.has(String(metric ?? '').split(':')[0]!);
