/**
 * WORKED (CVL-388 S13b; grill Q8, 2026-10-17): did a confirmed fix move its number?
 *
 * Confirmed fixed (todos.ts) says the check no longer finds the problem. Worked says whether the rate the finding
 * was about moved the right way, read ONCE by the first weekly insight run 28 days after the fix
 * (scripts/insight/run-workspace.ts) and stored on the to-do (todos.worked, 0410).
 *
 *   before  CVL-921 S14 (owner Q-S14 (2)): the 28 days ending the day before the finding was first raised, the
 *           first-raise baseline persistRun stores (insights.baseline, `firstRaise`): its rate × visits and visits. A
 *           row stored before that (no first-raise baseline) keeps its last reading: insights.metric_value /
 *           denominator over its rule's own window, which ends at or before the run that confirmed the fix.
 *   after   the same metric over the same kind of window (insight/store.ts readMetric, as persistRun's readNow), one
 *           that starts the day after the fix: like for like.
 *
 * The rule (Orchestrator from research, 2026-10-20, worked-threshold-research.md) is insight/math.ts diffVerdict,
 * the one function every "Worked" uses so to-dos and content briefs agree: 100 visits a side and 5 expected results,
 * else "Too few visits to tell yet"; then the Agresti-Caffo 95% interval of after minus before, past 0, AND a move of
 * at least a fifth (CVL-921 S14, owner Q-S14 (1)). Here it is read in
 * the finding's direction: up for results per visit, down for a problem's rate (dead clicks per page view), where a
 * fall is the one that Worked.
 * A finding that is a bare count (no denominator, or an error's reports: verdict-band.ts isCountMetric) is not two
 * proportions: it gets no Worked line. Errors keep their
 * own "Stayed fixed" (error-verdict.ts); live alerts and own to-dos say Confirmed fixed and nothing more.
 * Worked is a before-and-after reading, not a controlled test: the words never say the fix caused it.
 */
import type { PgDriver } from './driver';
import { diffVerdict } from './insight/math';
import { isCountMetric } from './insight/verdict-band';

export const WORKED_DAYS = 28;

export type WorkedState = 'worked' | 'no_change' | 'worse' | 'too_few';
type Side = { results: number; visits: number; rate: number; from: string | null; to: string | null };
export interface Worked {
  state: WorkedState;
  metric: string;
  direction: 'up' | 'down';
  /** Days each side covers (the rule's window). */
  days: number;
  before: Side;
  after: Side;
  /** The Agresti-Caffo 95% interval of after minus before, as rates; null when there were too few to tell. */
  interval: { lo: number | null; hi: number | null };
  checked_at: string;
}

/** diffVerdict, read in the finding's direction: for a rate where lower is better, a rise is the one that got worse. */
export function workedVerdict(x: { r0: number; v0: number; r1: number; v1: number; direction: 'up' | 'down' }): {
  state: WorkedState; lo: number | null; hi: number | null;
} {
  const v = diffVerdict(x.r0, x.v0, x.r1, x.v1);
  const flip = x.direction === 'down' ? ({ worked: 'worse', worse: 'worked' } as const)[v.verdict as 'worked' | 'worse'] : undefined;
  return { state: flip ?? v.verdict, lo: v.lo, hi: v.hi };
}

type Due = {
  id: string; verified_at: string; rule_id: string; metric: string; direction: 'up' | 'down';
  results: number | null; visits: number | null; from: string | null; to: string | null;
  baseline: { value?: number | null; denominator?: number | null; firstRaise?: boolean; window?: { from?: string; to?: string } } | null;
};

/** "Before": the first-raise baseline when the row has one (CVL-921 S14), else the finding's last reading. */
function beforeOf(d: Due): { results: number; visits: number; from: string | null; to: string | null } | null {
  const b = d.baseline;
  if (b?.firstRaise && b.value != null && b.denominator != null && b.denominator > 0) {
    return { results: Math.round(b.value * b.denominator), visits: b.denominator, from: b.window?.from ?? null, to: b.window?.to ?? null };
  }
  return d.results != null && d.visits != null && d.visits > 0 ? { results: d.results, visits: d.visits, from: d.from, to: d.to } : null;
}

/**
 * Read Worked for every confirmed fix on this site whose after-window is whole, once. `read` and `win` are the run's
 * own (the window a rule fires on, as persistRun's readNow). Never throws: Worked must not cost the run.
 */
export async function workedDue(
  db: PgDriver,
  ws: string,
  read: (metric: string, ruleId: string) => { value: number | null; denominator: number | null },
  win: (ruleId: string) => { from: string; to: string; days: number },
  now = new Date(),
): Promise<number> {
  try {
    const rows = await db.query<Due>(
      `select t.id, t.verified_at, i.rule_id, i.predicted_metric metric, i.predicted_direction direction,
              i.metric_value::float8 results, i.denominator::float8 visits, i.baseline,
              r.window_from::text "from", r.window_to::text "to"
         from todos t
         join insights i on i.workspace_id = t.workspace_id and 'insight:' || i.stable_key = t.problem_key
         left join insight_runs r on r.id = i.run_id
        where t.workspace_id = $1 and t.status = 'confirmed_fixed' and t.verified_at is not null and t.worked is null
          and i.predicted_metric is not null and i.predicted_direction is not null
          and ((i.metric_value is not null and i.denominator > 0) or (i.baseline ->> 'firstRaise')::boolean is true)`,
      [ws]);
    let n = 0;
    for (const d of rows) {
      const w = win(d.rule_id);
      // 28 days after the fix, and a window that starts the day after it: one that starts on the fix day still holds
      // the hours before it.
      const fixed = new Date(d.verified_at);
      if (now.getTime() - fixed.getTime() < WORKED_DAYS * 86_400_000 || w.from <= fixed.toISOString().slice(0, 10)) continue;
      // Q-S14 (4): an error's reports are a bare count, whatever its signal divides them by.
      const before = isCountMetric(d.metric) ? null : beforeOf(d);
      if (!before) continue;
      const after = read(d.metric, d.rule_id);
      // The same metric must still be a rate: a bare count, or none, is not two proportions.
      if (after.value == null || after.denominator == null || after.denominator <= 0) continue;
      const r1 = Math.round(after.value * after.denominator);
      const v = workedVerdict({ r0: before.results, v0: before.visits, r1, v1: after.denominator, direction: d.direction });
      const worked: Worked = {
        state: v.state, metric: d.metric, direction: d.direction, days: w.days,
        before: { ...before, rate: before.results / before.visits },
        after: { results: r1, visits: after.denominator, rate: r1 / after.denominator, from: w.from, to: w.to },
        interval: { lo: v.lo, hi: v.hi },
        checked_at: now.toISOString(),
      };
      await db.exec(`update todos set worked = $3 where workspace_id = $1 and id = $2`, [ws, d.id, JSON.stringify(worked)]);
      n++;
    }
    return n;
  } catch (err) {
    console.error(`todos worked on ${ws}: ${(err as Error).message}`);
    return 0;
  }
}
