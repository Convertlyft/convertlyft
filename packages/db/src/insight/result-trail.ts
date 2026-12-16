/**
 * S14 — RESULTS THAT STOPPED BEING RECORDED (CVL-388, owner-approved 2026-10-20).
 *
 * A site whose result event stops arriving (a removed thank-you tag, a checkout app swapped) keeps sending the steps
 * before it, and every report afterwards reads "no sales" as if nobody bought. This reads the site's own daily trail
 * of results and of the step just before them (rollup_daily_events, sessions per day and event key) and says whether
 * the silence since the last result is implausible AT THE SITE'S OWN RATE.
 *
 * Never a guess: the rate is the site's own (results per step over the 60 days up to its last result), it needs at
 * least 3 results and 10 steps to be a rate at all, and the silence must be both long (at least 20 steps since) and
 * [removed when published: a note that named a real site or a private business detail]
 * 4 checkouts since, about 0.27 sales expected — is a quiet week, not a break, and stays silent.
 *
 * Pure: windows.ts reads the rows, the rule (rules-health.ts) words the finding.
 */

/** The step a result follows, by the kind of result: a checkout before a sale, a started form before a sent one. */
export const STEPS_BEFORE: ReadonlyArray<{ results: (k: string) => boolean; steps: readonly string[]; word: string }> = [
  { results: (k) => k === 'form_submit', steps: ['form_start'], word: 'forms started' },
  { results: (k) => k !== 'form_submit' && k !== 'contact_click', steps: ['checkout_start', 'begin_checkout'], word: 'checkouts started' },
];

export const TRAIL_DAYS = 120;
export const PRIOR_DAYS = 60;
export const MIN_PRIOR_RESULTS = 3;
export const MIN_PRIOR_STEPS = 10;
export const MIN_STEPS_SINCE = 20;
export const MAX_P_ZERO = 0.01;

/** One day of one event key. A result counts by `events`: a Shopify pixel purchase can arrive unstitched to a visit
 *  (session id null, `cvl_unstitched`), which the visit count misses although the sale was recorded. Steps count by
 *  `sessions`. */
export interface TrailRow { day: string; event_key: string; sessions: number; events?: number }

const resultCount = (r: TrailRow): number => Math.max(r.sessions, r.events ?? 0);

/** A page unique to one order (Shopify's /checkouts/<token>/thank-you): no other visit can reach it, so visits to it
 *  say nothing. Shown with the token elided, and no visit count. */
export const ONE_ORDER_PAGE = /\/[A-Za-z0-9_-]{16,}(?=\/|$)/;
export const elideToken = (path: string): string => path.replace(new RegExp(ONE_ORDER_PAGE.source, 'g'), '/…');

export interface ResultTrail {
  resultKeys: string[];
  stepKey: string;
  stepWord: string;
  /** The last day (UTC, YYYY-MM-DD) a result was recorded, within TRAIL_DAYS. */
  lastResultDay: string;
  priorResults: number;
  priorSteps: number;
  /** Step sessions on the days after lastResultDay, up to `to`. */
  stepsSince: number;
  /** The page the last result was recorded on, and visits to it since (rollup_daily_paths): where the fix goes.
   *  Null when not read (the rule then names the step's visits instead). */
  lastResultPath?: string | null;
  pathVisitsSince?: number | null;
}

const dayMinus = (day: string, n: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

/** The trail for the first result family this site has (its mapped result keys), or null when there is nothing to read. */
export function resultTrailOf(rows: readonly TrailRow[], resultKeys: readonly string[]): ResultTrail | null {
  for (const family of STEPS_BEFORE) {
    const results = resultKeys.filter(family.results);
    if (results.length === 0) continue;
    const resultDays = rows.filter((r) => results.includes(r.event_key) && resultCount(r) > 0).map((r) => r.day).sort();
    const lastResultDay = resultDays.at(-1);
    if (!lastResultDay) continue; // never recorded in the trail: a set-up question, not a stop
    const priorFrom = dayMinus(lastResultDay, PRIOR_DAYS);
    const inPrior = (r: TrailRow) => r.day > priorFrom && r.day <= lastResultDay;
    // The step this site actually sends most, among the ones that come before this kind of result.
    const stepTotals = family.steps.map((k) => [k, rows.filter((r) => r.event_key === k && inPrior(r)).reduce((s, r) => s + r.sessions, 0)] as const);
    const [stepKey, priorSteps] = [...stepTotals].sort((a, b) => b[1] - a[1])[0]!;
    const priorResults = rows.filter((r) => results.includes(r.event_key) && inPrior(r)).reduce((s, r) => s + resultCount(r), 0);
    const stepsSince = rows.filter((r) => r.event_key === stepKey && r.day > lastResultDay).reduce((s, r) => s + r.sessions, 0);
    return { resultKeys: results, stepKey, stepWord: family.word, lastResultDay, priorResults, priorSteps, stepsSince };
  }
  return null;
}

export interface Silence { rate: number; expected: number; pZero: number }

/** The judgement: a silence that is long and unlikely at the site's own rate, or null. */
export function silenceOf(t: ResultTrail | null | undefined): Silence | null {
  if (!t || t.priorResults < MIN_PRIOR_RESULTS || t.priorSteps < MIN_PRIOR_STEPS || t.stepsSince < MIN_STEPS_SINCE) return null;
  const rate = Math.min(1, t.priorResults / t.priorSteps);
  const pZero = Math.pow(1 - rate, t.stepsSince);
  if (pZero >= MAX_P_ZERO) return null;
  return { rate, expected: rate * t.stepsSince, pZero };
}
