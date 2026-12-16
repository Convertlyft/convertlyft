/**
 * The Errors room's lifecycle arithmetic (docs/design/errors-room-2026-09-25.md §7.1–7.2, Q4;
 * Task 9). PURE: no driver, no pg, no clock of its own — `error-lifecycle-store.ts` reads the rows and
 * calls these.
 *
 * A PORT OF SENTRY, getsentry/sentry @ 5fd145cf72738975781f6e89985eb176b013e5fe:
 *   - src/sentry/issues/escalating/escalating_issues_alg.py  → `generateIssueForecast`, `STANDARD_VERSION`
 *   - src/sentry/issues/escalating/escalating.py             → `BUCKETS_PER_GROUP`; `is_escalating` is the
 *                                                              forecast half of `nextLifecycleStep`
 *   - src/sentry/issues/escalating/escalating_group_forecast.py → `GROUP_FORECAST_TTL_DAYS`,
 *                                                              `ONE_EVENT_FORECAST`, `thresholdInForce`
 *                                                              (`fetch_todays_forecast`)
 *   - src/sentry/issues/escalating/issue_velocity.py         → the "no threshold" rule of `workspaceP95PerHour`
 *   - src/sentry/tasks/post_process.py `detect_new_escalation` → `isNewIssueEscalating` and its constants
 *   - src/sentry/issues/ongoing.py                           → `TRANSITION_AFTER_DAYS`
 * Constants are Sentry's, unchanged. Sentry's own test file for the algorithm
 * (tests/sentry/issues/escalating/test_escalating_issues_alg.py) is ported case for case in
 * packages/db/tests/error-lifecycle.test.ts.
 *
 * WHAT REPLACES SENTRY'S INFRASTRUCTURE:
 *   - Snuba's hourly query → `HourlyCounts`, one count per hour from `events_v2.issue_fingerprint`.
 *     Snuba groups by `toStartOfHour` and so returns NO ROW for an hour with no events (the EAP path
 *     drops `count == 0` explicitly). `groupCountFromHours` reproduces exactly that, which is what
 *     "fewer than 168 hours of data" means (§7.2): fewer than 168 hours WITH EVENTS in the last week.
 *     The practical effect: only an issue seen in every hour of a week gets the weekly formula; every
 *     other issue's ceiling is 10x its busiest hour — Sentry's production behaviour.
 *   - nodestore → `issue_groups.forecast` (`StoredForecast`), written weekly by `forecastErrors` and,
 *     when one is missing or past its TTL, by the sweep that had to make it — as Sentry saves one.
 *   - Redis's per-project velocity threshold → the workspace's 95th percentile of events per
 *     issue-hour over the last 7 days (the plan's decision, 2026-09-29), leaving out groups first
 *     seen within the last 24 hours (controller ruling, fix round 1). Sentry's p95 is over each
 *     issue's AVERAGE hourly rate for the week; ours is over the non-empty (issue, hour) buckets.
 *
 * WHERE THIS DIFFERS FROM SENTRY, ON PURPOSE (the plan's brief is the requirement):
 *   - Sentry escalates by forecast only issues archived until-escalating; here `new` and `ongoing`
 *     escalate by it too, and `escalating` falls back to `ongoing` as soon as the last hour is back
 *     under (Sentry waits 7 days).
 *   - "The last hour" is the rolling 60 minutes before the sweep, not Sentry's clock hour: a 5-minute
 *     sweep reading a clock hour would see every escalation vanish at :00.
 *   - Set aside until a condition comes back `new` (under 7 days old) or `ongoing` — the same rule as
 *     the owner's own "bring back" (plan Task 8); Sentry's snooze expiry always reads `ongoing`.
 */
import type { ErrorKind, ErrorOwner } from './error-owner';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** issues/ongoing.py: `new` becomes `ongoing` this many days after it was first seen. */
export const TRANSITION_AFTER_DAYS = 7;
/** post_process.py: an issue younger than this escalates on the new-issue rule, never the forecast. */
export const MAX_NEW_ESCALATION_AGE_HOURS = 24;
/** post_process.py: a new issue needs at least this many events before it can escalate. */
export const MIN_EVENTS_FOR_NEW_ESCALATION = 10;
/** escalating.py: the hours of history a forecast reads — one week. */
export const BUCKETS_PER_GROUP = 7 * 24;
/** escalating_group_forecast.py: a stored forecast older than this many days is missing. */
export const GROUP_FORECAST_TTL_DAYS = 14;
/** escalating_group_forecast.py `ONE_EVENT_FORECAST = [10] * 14`: the ceiling when there is no forecast. */
export const ONE_EVENT_FORECAST = 10;
/** escalating_issues_alg.py: one ceiling per day, for 14 days. */
const FORECAST_DAYS = 14;

/** escalating_issues_alg.py `ThresholdVariables`. */
export interface ThresholdVariables {
  stdMultiplier: number;
  minSpikeMultiplier: number;
  maxSpikeMultiplier: number;
  minBurstyMultiplier: number;
  maxBurstyMultiplier: number;
}
/** escalating_issues_alg.py `standard_version`: burstiness in 2–5, spike in 5–8, 5 standard deviations. */
export const STANDARD_VERSION: Readonly<ThresholdVariables> = Object.freeze({
  stdMultiplier: 5,
  minSpikeMultiplier: 5,
  maxSpikeMultiplier: 8,
  minBurstyMultiplier: 2,
  maxBurstyMultiplier: 5,
});

/** escalating_issues_alg.py `GroupCount`: the hours that had events, ISO-stamped, and their counts. */
export interface GroupCount { intervals: string[]; data: number[] }
/** escalating_issues_alg.py `IssueForecast`. */
export interface IssueForecastDay { forecastedDate: string; forecastedValue: number }
/** One count per hour, oldest → newest; the last entry is the hour ending at `now`. */
export interface HourlyCounts { hours: number[] }
export type ForecastBasis = 'no_events' | 'under_168_hours' | 'full_week';
export interface ErrorForecast { threshold: number; basis: ForecastBasis; ceilings: number[] }
/** `issue_groups.forecast`: the forecast and when it was made. `threshold` is day 0's ceiling. */
export interface StoredForecast extends ErrorForecast { computedAt: string }

/** One transition the sweep made — the input story 13 turns into notifications (Ruling R5). */
export type StateChange = { fingerprint: string; from: string; to: string; owner: ErrorOwner; kind: ErrorKind; at: string };

const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
/** Python `statistics.stdev`: the SAMPLE standard deviation (n − 1). */
function sampleStdev(xs: number[]): number {
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
}
const ymd = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * escalating_issues_alg.py `generate_issue_forecast`, line for line: 14 daily ceilings from a week of
 * hourly counts. Under 168 hours of data every ceiling is 10x the busiest hour. Otherwise each is
 * `max(busiest × burstiness, weighted_avg + mean × spike)`: burstiness = 5·e^(−0.65·cv) held to 2–5,
 * spike = (mean + 5·sd) / mean held to 5–8, and the weighted average counts an hour on the same
 * weekday as the day being forecast twice. Empty in, empty out.
 */
export function generateIssueForecast(
  data: GroupCount,
  startTime: Date,
  algParams: ThresholdVariables = STANDARD_VERSION,
): IssueForecastDay[] {
  const output: IssueForecastDay[] = [];
  const inputDates = data.intervals.map((x) => new Date(x));
  const outputDates = Array.from({ length: FORECAST_DAYS }, (_, x) => new Date(startTime.getTime() + x * DAY_MS));
  const tsData = data.data;

  if (tsData.length === 0 || inputDates.length === 0) return output;

  const tsMax = Math.max(...tsData);

  // Less than a week's worth of data (a new issue): 10x the max, for how its pattern will change.
  if (tsData.length < BUCKETS_PER_GROUP) {
    for (const outputTs of outputDates) output.push({ forecastedDate: ymd(outputTs), forecastedValue: tsMax * 10 });
    return output;
  }

  const tsAvg = mean(tsData);
  const tsStdDev = sampleStdev(tsData);
  // The coefficient of variation: how high the variance is relative to the data.
  const tsCv = tsStdDev / tsAvg;

  // Exponential in the cv, bounded to [2, 5] — inversely related to how bursty the issue is.
  const regressionMultiplier = Math.min(
    Math.max(algParams.minBurstyMultiplier, 5 * Math.E ** (-0.65 * tsCv)),
    algParams.maxBurstyMultiplier,
  );
  const limitV1 = tsMax * regressionMultiplier;

  // 5 standard deviations above the average, truncated to [5, 8].
  const tsMultiplier = Math.min(
    Math.max((tsAvg + algParams.stdMultiplier * tsStdDev) / tsAvg, algParams.minSpikeMultiplier),
    algParams.maxSpikeMultiplier,
  );
  const baseline = tsMultiplier * tsAvg;

  for (const outputTs of outputDates) {
    const weights = inputDates.map((inputTs) => 1 + (inputTs.getUTCDay() === outputTs.getUTCDay() ? 1 : 0));
    let numerator = 0;
    for (let i = 0; i < Math.min(tsData.length, weights.length); i++) numerator += tsData[i]! * weights[i]!;
    const wavgLimit = numerator / weights.reduce((a, b) => a + b, 0);
    const limitV2 = wavgLimit + baseline;
    output.push({ forecastedDate: ymd(outputTs), forecastedValue: Math.trunc(Math.max(limitV1, limitV2)) });
  }
  return output;
}

/**
 * What Snuba would have returned for these hours: one bucket per hour WITH events, stamped with the
 * hour's start. Hour `i` of `n` starts `n − i` hours before `now` — Sentry's own test layout. Only the
 * last `BUCKETS_PER_GROUP` hours are read, the window Sentry queries.
 */
export function groupCountFromHours(history: HourlyCounts, now: Date): GroupCount {
  const hours = history.hours.slice(-BUCKETS_PER_GROUP);
  const intervals: string[] = [];
  const data: number[] = [];
  hours.forEach((count, i) => {
    if (count > 0) {
      intervals.push(new Date(now.getTime() - (hours.length - i) * HOUR_MS).toISOString());
      data.push(count);
    }
  });
  return { intervals, data };
}

/** The 14 ceilings from `now`, day 0's as the threshold, and which rule produced them. */
export function issueForecast(history: HourlyCounts, now: Date): ErrorForecast {
  const counts = groupCountFromHours(history, now);
  const days = generateIssueForecast(counts, now);
  if (days.length === 0) {
    return { threshold: ONE_EVENT_FORECAST, basis: 'no_events', ceilings: Array<number>(FORECAST_DAYS).fill(ONE_EVENT_FORECAST) };
  }
  const ceilings = days.map((d) => d.forecastedValue);
  return {
    threshold: ceilings[0]!,
    basis: counts.data.length < BUCKETS_PER_GROUP ? 'under_168_hours' : 'full_week',
    ceilings,
  };
}

/** The escalation threshold in force today for an issue with this history (§7.2). */
export function escalationThreshold(history: HourlyCounts, now: Date): number {
  return issueForecast(history, now).threshold;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * escalating_group_forecast.py `fetch_todays_forecast` over a stored `issue_groups.forecast`: the
 * ceiling for today, counted in calendar days (UTC) from the day it was computed, the last one once
 * the list runs out. Null — "missing, compute it" — when it is older than the 14-day TTL or is not a
 * forecast at all; it is jsonb, and nothing here trusts its shape.
 */
export function thresholdInForce(stored: unknown, now: Date): number | null {
  if (stored === null || typeof stored !== 'object') return null;
  const { threshold, computedAt, ceilings } = stored as Record<string, unknown>;
  if (!finite(threshold) || typeof computedAt !== 'string') return null;
  const at = Date.parse(computedAt);
  if (Number.isNaN(at) || now.getTime() - at > GROUP_FORECAST_TTL_DAYS * DAY_MS) return null;
  if (!Array.isArray(ceilings) || ceilings.length === 0 || !ceilings.every(finite)) return threshold;
  const index = Math.max(0, Math.floor(now.getTime() / DAY_MS) - Math.floor(at / DAY_MS));
  return index >= ceilings.length ? (ceilings[ceilings.length - 1] as number) : (ceilings[index] as number);
}

/**
 * The workspace's 95th percentile of events per issue-hour: one value per (issue, hour) that had
 * events in the last 7 days, interpolated linearly as `percentile_cont(0.95)` does. No buckets → 0,
 * which issue_velocity.py stores for a NaN threshold and post_process.py reads as "no threshold could
 * be calculated" — so nothing escalates on it.
 */
export function workspaceP95PerHour(bucketCounts: number[]): number {
  if (bucketCounts.length === 0) return 0;
  const sorted = [...bucketCounts].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * 0.95;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/**
 * post_process.py `detect_new_escalation`: at least 10 events, and an hourly rate above the
 * workspace's 95th percentile — which must be above 0. The rate is the events over the issue's age in
 * hours, an issue under an hour old counting as one hour. Called without an age, the count is read as
 * one hour's worth. Only for issues under `MAX_NEW_ESCALATION_AGE_HOURS`, whose events since first
 * seen are exactly their last 24 hours.
 */
export function isNewIssueEscalating(eventsLast24h: number, workspaceP95PerHour: number, ageHours = 1): boolean {
  const hours = ageHours >= 1 ? ageHours : 1;
  return (
    eventsLast24h >= MIN_EVENTS_FOR_NEW_ESCALATION &&
    workspaceP95PerHour > 0 &&
    eventsLast24h / hours > workspaceP95PerHour
  );
}

/** What the store knows about one issue at sweep time. */
export interface IssueFacts {
  status: string;
  substatus: string | null;
  /** The classifier put it in a set-aside bucket (ours / browser / network). */
  setAsideOwner: boolean;
  /** Hours since first seen. */
  ageHours: number;
  /** Events in the 60 minutes before `now`. */
  lastHour: number;
  /** Events in the 24 hours before `now`. */
  last24h: number;
  /** The forecast ceiling in force today; null for an issue under 24 hours old. */
  threshold: number | null;
  workspaceP95PerHour: number;
  /** Set aside until a condition: come back after `events` more events, or once `until` (ms) passes. */
  condition: { events: number | null; until: number | null; eventsSince: number } | null;
  now: Date;
}
export type LifecycleReason = 'after_days' | 'forecast' | 'new_issue' | 'fell_back' | 'until_escalating' | 'until_condition';
export interface LifecycleStep { to: 'new' | 'ongoing' | 'escalating'; reason: LifecycleReason }

/** Where an issue that comes back from being set aside lands: the owner's "bring back" rule. */
const backStatus = (ageHours: number): 'new' | 'ongoing' =>
  ageHours < TRANSITION_AFTER_DAYS * 24 ? 'new' : 'ongoing';

/**
 * The one transition this issue makes now, or null (§7.1). `resolved` and `regressed` are not moved
 * here, and an issue set aside forever or by a rule never comes back on its own. A set-aside owner
 * never escalates on its own; only the owner's until-escalating / until-a-condition forms come back.
 */
export function nextLifecycleStep(f: IssueFacts): LifecycleStep | null {
  const young = f.ageHours < MAX_NEW_ESCALATION_AGE_HOURS;
  // escalating.py `is_escalating`: a zero forecast never escalates.
  const overForecast = f.threshold !== null && f.threshold > 0 && f.lastHour > f.threshold;
  const escalatingNow = young ? isNewIssueEscalating(f.last24h, f.workspaceP95PerHour, f.ageHours) : overForecast;

  switch (f.status) {
    case 'ignored': {
      // post_process.py: under a day old, an until-escalating issue is not checked against a forecast.
      if (f.substatus === 'until_escalating' && !young && overForecast) return { to: 'escalating', reason: 'until_escalating' };
      const c = f.condition;
      if (f.substatus === 'until_condition' && c !== null &&
        ((c.until !== null && f.now.getTime() >= c.until) || (c.events !== null && c.eventsSince >= c.events))) {
        return { to: backStatus(f.ageHours), reason: 'until_condition' };
      }
      return null;
    }
    case 'new':
    case 'ongoing':
      if (escalatingNow && !f.setAsideOwner) return { to: 'escalating', reason: young ? 'new_issue' : 'forecast' };
      if (f.status === 'new' && f.ageHours >= TRANSITION_AFTER_DAYS * 24) return { to: 'ongoing', reason: 'after_days' };
      return null;
    case 'escalating':
      return escalatingNow ? null : { to: 'ongoing', reason: 'fell_back' };
    default:
      return null;
  }
}
