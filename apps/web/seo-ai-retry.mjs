// CVL-446 #16c (owner GO 2026-10-23): a failed automatic AI-visibility read tries once more within 7 days, then
// waits for the 1st of next month. One rule for the run (lib/ai-visibility-run.ts), the room (AiVisibility.jsx)
// and cvl_seo_ai, so what the owner reads is what the run does. Pure: no I/O. Days are UTC YYYY-MM-DD.

/** After a failed read, the one retry falls within this many days of it. */
export const AI_RETRY_DAYS = 7;

const dayNo = (d) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
const firstOfNextMonth = (d) => {
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(5, 7)); // 1-12; month m (0-based) is next month
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
};
const longDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });

/**
 * `failedOn`: the days automatic reads failed (seo_ai_visibility_attempts), `lastRead`: the newest stored read's
 * day or null, `today`: the run date. One entry per failed read (the same day twice is two). Only this month's failures after the newest read count. Null when none do;
 * else { failedOn, waiting, nextTryOn, sentence }: `waiting` is true once the one retry is used or its 7 days
 * passed, and `nextTryOn` is then the 1st of next month (the run's next Monday on or after it reads).
 */
export function aiRetryState(failedOn, lastRead, today) {
  const month = today.slice(0, 7);
  const counted = failedOn.filter((d) => d.slice(0, 7) === month && d <= today && (!lastRead || d > lastRead)).sort();
  if (counted.length === 0) return null;
  const first = counted[0];
  const waiting = counted.length >= 2 || dayNo(today) - dayNo(first) > AI_RETRY_DAYS;
  const nextTryOn = waiting ? firstOfNextMonth(today) : null;
  const sentence = waiting
    ? `We couldn’t read the assistant panel this month. Next try on or after ${longDay(nextTryOn)}.`
    : `We couldn’t read the assistant panel on ${longDay(first)}. We try once more within ${AI_RETRY_DAYS} days, then wait for next month.`;
  return { failedOn: counted, waiting, nextTryOn, sentence };
}
