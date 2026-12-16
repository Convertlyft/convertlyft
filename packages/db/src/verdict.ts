import type { ChangeMarkerRow } from './change-markers';
import { funnelStages } from './digest-detect-conversion';
import type { PgDriver } from './driver';
import { round4, trailingDays } from './digest';
import { MIN_PER_SIDE, diffVerdict } from './insight/math';

/** CVL-921 S14 (owner Q-S14 (3)): the whole UTC days after the change day a verdict reads, and the days before it. */
export const MARKER_AFTER_DAYS = 7;
export const MARKER_BEFORE_DAYS = 28;
/** Visitors each side needs (diffVerdict's floor), with enough of them reaching the next step to rule out chance. */
export const MARKER_MIN_VISITORS = MIN_PER_SIDE;

/**
 * CVL-77 / T2 — "I changed something. Did it help?"
 *
 * THE ONE WORKED RULE (CVL-921 S14, owner Q-S14 (1) and (3)): insight/math.ts
 * diffVerdict, the function every Worked uses, on the step's summed daily
 * visitors: the 95% interval of after minus before past 0 AND a move of at
 * least a fifth, from 100 visitors a side; otherwise no clear change, or too
 * few to tell. No next-morning verdict.
 *
 * THE WINDOWS.
 *   change day    — the UTC day the marker sits in. Never judged: it is half
 *                   before the change and half after, so it can only blur.
 *   after         — the MARKER_AFTER_DAYS whole UTC days following it, read
 *                   only once the last of them is over, on the same
 *                   `received_at` clock the rollup is grouped by.
 *   baseline      — the MARKER_BEFORE_DAYS days before the change day.
 *   Each side is the step's daily visitors summed over its days (a visitor
 *   seen on two days counts on both), from rollup_daily_stage_visitors.
 *
 * FOUR STATES, AND THE FOURTH IS THE POINT. At the traffic a small site
 * actually has, the sample floor is not met most days — and "no detectable
 * change" would then be indistinguishable from "we cannot tell", which is a
 * lie of the most expensive kind: the owner keeps a change that hurt, or
 * reverts one that helped, on the strength of a sentence the data never
 * supported. `not_enough_data` says so, and says which gate it failed.
 *
 * AND IT IS NOT AN ATTRIBUTION. This computes what the funnel did after a
 * marker. It cannot know that the marked change caused it — nothing here holds
 * a control group, and the same day carries every other thing that happened to
 * the site. The copy that renders this (apps/web/lib/verdict-copy) says so on
 * every verdict, and no sentence in it may claim otherwise.
 */

export type VerdictState = 'improved' | 'no_detectable_change' | 'worsened' | 'not_enough_data';

/**
 * Why nothing could be judged — the difference between "we looked and it is
 * the same" and "we could not look".
 *
 * `no_baseline` and `not_a_rate` are two DIFFERENT facts and were once one.
 * The first is the customer's history: there is no normal on record to compare
 * the day against. The second is OUR limit: stage order is not enforced, so a
 * workspace routinely shows more visitors at the second stage than the first
 * and the ratio cannot be stated as a percentage — with a full week of traffic
 * sitting right there. Reporting the second as the first tells an owner their
 * site is empty and sends them hunting for visitors they already have.
 */
export type VerdictBlocker =
  | 'too_soon'
  | 'below_sample_floor'
  | 'no_baseline'
  | 'not_a_rate'
  | 'no_funnel'
  // CVL-582 S17c: the day after is in a month whose events were archived; its sessions cannot be counted.
  | 'archived';

export interface TransitionVerdict {
  from_stage: string;
  to_stage: string;
  from_stage_key: string;
  to_stage_key: string;
  state: VerdictState;
  blocker: VerdictBlocker | null;
  /** Visitors at `to_stage` over visitors at `from_stage` over the after
   *  days. Null when the transition was never judged. */
  rate: number | null;
  baseline_rate: number | null;
  /** Signed: negative is worse, positive is better. */
  relative_change: number | null;
  /** The after days' visitors at `from_stage` and at `to_stage`. */
  entering_visitors: number;
  converting_visitors: number;
  /** The baseline days' visitors at `from_stage` and at `to_stage`. */
  baseline_entering: number;
  baseline_converting: number;
  /** Days of the baseline the entering stage saw traffic on. */
  baseline_days: number;
}

export interface MarkerVerdict {
  marker: ChangeMarkerRow;
  /** UTC day the marker sits in. */
  change_day: string;
  /** The first and last of the whole UTC days after it that the verdict reads. */
  after_day: string;
  after_to: string;
  /** The trailing window the baseline came from, inclusive. */
  baseline_from: string;
  baseline_to: string;
  state: VerdictState;
  blocker: VerdictBlocker | null;
  /** The transition the one-sentence verdict is about; null when none was
   *  judged and none carried traffic. */
  headline: TransitionVerdict | null;
  /** Every adjacent transition, judged or not — the disclosure's contents. */
  transitions: TransitionVerdict[];
}

const DAY_MS = 86_400_000;

function utcDay(iso: string): string {
  return new Date(Date.parse(iso)).toISOString().slice(0, 10);
}

function shiftDay(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Worse beats better beats same beats silent: an owner who broke something
 *  must not have to read past good news to find out. */
const STATE_RANK: Record<VerdictState, number> = {
  worsened: 0,
  improved: 1,
  no_detectable_change: 2,
  not_enough_data: 3,
};

function blocked(
  from: { name: string; key: string },
  to: { name: string; key: string },
  blocker: VerdictBlocker,
  numbers: Pick<TransitionVerdict, 'entering_visitors' | 'converting_visitors' | 'baseline_entering' | 'baseline_converting' | 'baseline_days'>,
): TransitionVerdict {
  return {
    from_stage: from.name,
    to_stage: to.name,
    from_stage_key: from.key,
    to_stage_key: to.key,
    state: 'not_enough_data',
    blocker,
    rate: null,
    baseline_rate: null,
    relative_change: null,
    ...numbers,
  };
}

/**
 * One marker, one verdict.
 *
 * The funnel is derived from the workspace id through the digest's own
 * `funnelStages`, and both queries below are additionally scoped by
 * workspace_id — there is no funnel id, stage id or day in this function's
 * signature that a caller could point at another tenant.
 */
export async function computeMarkerVerdict(
  db: PgDriver,
  workspaceId: string,
  marker: ChangeMarkerRow,
  asOf: string,
  archived?: (day: string) => Promise<boolean>,
): Promise<MarkerVerdict> {
  const changeDay = utcDay(marker.marked_at);
  const afterDay = shiftDay(changeDay, 1);
  const afterTo = shiftDay(changeDay, MARKER_AFTER_DAYS);
  const after = trailingDays(shiftDay(afterTo, 1), MARKER_AFTER_DAYS);
  const baseline = trailingDays(changeDay, MARKER_BEFORE_DAYS);
  const shell = {
    marker,
    change_day: changeDay,
    after_day: afterDay,
    after_to: afterTo,
    baseline_from: baseline[0]!,
    baseline_to: baseline[baseline.length - 1]!,
  };

  // Every after day has to be OVER before it is read: no next-morning verdict.
  // One read before the last day ends would judge part of a week against 28
  // whole days.
  if (Date.parse(asOf) < Date.parse(`${afterTo}T00:00:00.000Z`) + DAY_MS) {
    return { ...shell, state: 'not_enough_data', blocker: 'too_soon', headline: null, transitions: [] };
  }
  if (await archived?.(afterDay)) {
    return { ...shell, state: 'not_enough_data', blocker: 'archived', headline: null, transitions: [] };
  }

  const funnel = await funnelStages(db, workspaceId);
  if (!funnel) {
    return { ...shell, state: 'not_enough_data', blocker: 'no_funnel', headline: null, transitions: [] };
  }

  // Daily unique visitors per stage — the same rollup MV, and therefore the
  // same oracle, the funnel report and the digest both read.
  const daily = await db.query<{ stage_id: string; day: string; visitors: number }>(
    `SELECT stage_id, to_char(day, 'YYYY-MM-DD') AS day, visitors
     FROM rollup_daily_stage_visitors
     WHERE workspace_id = $1 AND funnel_id = $2
       AND day >= $3::date AND day <= $4::date`,
    [workspaceId, funnel.funnelId, baseline[0]!, afterTo],
  );
  const byStage = new Map<string, Map<string, number>>();
  for (const row of daily) {
    let days = byStage.get(row.stage_id);
    if (!days) byStage.set(row.stage_id, (days = new Map()));
    days.set(row.day, row.visitors);
  }
  const sum = (stage: Map<string, number> | undefined, days: string[]) => days.reduce((n, d) => n + (stage?.get(d) ?? 0), 0);

  const transitions: TransitionVerdict[] = [];
  for (let i = 1; i < funnel.stages.length; i++) {
    const from = funnel.stages[i - 1]!;
    const to = funnel.stages[i]!;
    const fromDays = byStage.get(from.id);
    const toDays = byStage.get(to.id);
    const numbers = {
      entering_visitors: sum(fromDays, after),
      converting_visitors: sum(toDays, after),
      baseline_entering: sum(fromDays, baseline),
      baseline_converting: sum(toDays, baseline),
      baseline_days: baseline.filter((d) => (fromDays?.get(d) ?? 0) > 0).length,
    };
    const { entering_visitors: entering, converting_visitors: converting, baseline_entering: before, baseline_converting: beforeConverting } = numbers;

    if (entering === 0) {
      transitions.push(blocked(from, to, 'below_sample_floor', numbers));
      continue;
    }
    // No normal on record to compare against: either the entering stage saw
    // nobody in the baseline (baseline_days === 0), or it saw people and the
    // next stage saw none of them.
    if (before === 0 || beforeConverting === 0) {
      transitions.push(blocked(from, to, 'no_baseline', numbers));
      continue;
    }
    // A ratio above 1 is not a conversion rate. Stage order is not enforced,
    // so this happens routinely and says nothing about the workspace's
    // history — it is the same skip S11 makes (digest-detectors), kept
    // separate from `no_baseline` so the copy can tell the truth about which
    // gate stopped the step.
    if (converting > entering || beforeConverting > before) {
      transitions.push(blocked(from, to, 'not_a_rate', numbers));
      continue;
    }

    const judged = diffVerdict(beforeConverting, before, converting, entering).verdict;
    if (judged === 'too_few') {
      transitions.push(blocked(from, to, 'below_sample_floor', numbers));
      continue;
    }
    const rate = converting / entering;
    const baselineRate = beforeConverting / before;
    const state: VerdictState =
      judged === 'worse' ? 'worsened' : judged === 'worked' ? 'improved' : 'no_detectable_change';
    transitions.push({
      from_stage: from.name,
      to_stage: to.name,
      from_stage_key: from.key,
      to_stage_key: to.key,
      state,
      blocker: null,
      rate: round4(rate),
      baseline_rate: round4(baselineRate),
      relative_change: round4((rate - baselineRate) / baselineRate),
      ...numbers,
    });
  }

  const state = transitions.reduce<VerdictState>(
    (worst, t) => (STATE_RANK[t.state] < STATE_RANK[worst] ? t.state : worst),
    'not_enough_data',
  );

  let headline: TransitionVerdict | null = null;
  if (state === 'worsened' || state === 'improved') {
    // The loudest movement in the reported direction.
    headline = transitions
      .filter((t) => t.state === state)
      .reduce((best, t) =>
        state === 'worsened'
          ? t.relative_change! < best.relative_change!
            ? t
            : best
          : t.relative_change! > best.relative_change!
            ? t
            : best,
      );
  } else if (state === 'no_detectable_change') {
    // The DEEPEST step that held — the same choice the quiet digest makes.
    headline = transitions.filter((t) => t.state === 'no_detectable_change').at(-1) ?? null;
  } else {
    // Nothing was judged: name the first step that at least saw somebody, so
    // the sentence can carry a real number instead of an abstraction.
    headline = transitions.find((t) => t.entering_visitors > 0) ?? transitions[0] ?? null;
  }

  const blocker: VerdictBlocker | null =
    state !== 'not_enough_data'
      ? null
      : transitions.length === 0
        ? 'no_funnel'
        : (headline?.blocker ?? 'below_sample_floor');

  return { ...shell, state, blocker, headline, transitions };
}

/** Every marker in `markers`, each with its own verdict — the panel's read. */
export async function computeMarkerVerdicts(
  db: PgDriver,
  workspaceId: string,
  markers: ChangeMarkerRow[],
  asOf: string,
  archived?: (day: string) => Promise<boolean>,
): Promise<MarkerVerdict[]> {
  const out: MarkerVerdict[] = [];
  for (const marker of markers) {
    out.push(await computeMarkerVerdict(db, workspaceId, marker, asOf, archived));
  }
  return out;
}
