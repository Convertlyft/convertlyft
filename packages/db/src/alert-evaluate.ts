/**
 * One condition, one day's stored digest, one verdict.
 *
 * PURE, AND READ-ONLY OVER STORED EVIDENCE. The digest job has already run and
 * committed by the time this is called, so an alert can only ever say something
 * the morning's briefing could also say. That is the point: two surfaces, one
 * set of claims, and no second detector to drift away from the first.
 *
 * THE PROMISE THIS FILE KEEPS. Three verdicts, not two. `clear` means "we read
 * the day and the condition did not hold". `inconclusive` means "we could not
 * read enough to say", and it is returned wherever a `clear` would be a claim
 * we did not earn — no digest row, a funnel where no step cleared its sample
 * floor, a people-count the detector could not attribute, a dead-page list the
 * detector capped, a threshold nobody set. PostHog models the same idea as
 * `CheckInput.is_inconclusive`: "Evaluation couldn't reach a verdict (e.g.
 * source data not settled yet)".
 */
import { ALERT_CONDITIONS, isAlertConditionKey, type AlertCheckResult } from './alerts';
import {
  DEAD_PAGE_MAX_FINDINGS,
  type ConversionFinding,
  type DeadPageFinding,
  type DigestCheck,
  type DigestFinding,
  type ErrorStateFinding,
  type NewIssueFinding,
  type VitalsRegressionFinding,
} from './digest';
import type { StoredDigest } from './digest-store';

/** The parts of a rule a verdict depends on. Lifecycle is somebody else's job. */
export interface AlertConditionRef {
  condition_key: string;
  /** '' means "anywhere in this workspace". */
  subject: string;
  params: Record<string, unknown>;
}

const fire = (reason: Record<string, unknown>): AlertCheckResult => ({ outcome: 'fire', reason });
const clear = (reason: Record<string, unknown> = {}): AlertCheckResult => ({ outcome: 'clear', reason });
const unknown = (why: string, extra: Record<string, unknown> = {}): AlertCheckResult => ({
  outcome: 'inconclusive',
  reason: { why, ...extra },
});

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/**
 * A number off the `watched` blob, defensively.
 *
 * `DigestWatched` is an interface over a jsonb column, and a row stored by an
 * older build carries whatever that build wrote — so this reads through
 * `unknown` rather than trusting the declared shape. A missing key is null, not
 * zero, because every caller here treats the two differently on purpose.
 */
const watchedNumber = (digest: StoredDigest, key: string): number | null =>
  num((digest.watched as unknown as Record<string, unknown> | null)?.[key]);

/** CVL-863: the digest check each condition reads. */
const CONDITION_CHECK: Record<keyof typeof ALERT_CONDITIONS, DigestCheck> = {
  conversion_leak: 'funnel',
  conversion_lift: 'funnel',
  new_error: 'new_errors',
  vitals_regression: 'page_speed',
  dead_page: 'unused_pages',
  channel_disconnected: 'connected_accounts',
  traffic_outside: 'watched_numbers',
  error_escalating: 'error_states',
  error_came_back: 'error_states',
};

function findingsOfType<T extends DigestFinding>(digest: StoredDigest, type: string): T[] {
  const list = Array.isArray(digest.findings) ? digest.findings : [];
  return list.filter((f): f is T => f != null && typeof f === 'object' && f.type === type);
}

/** The subject a rule matches against, per finding. Null = the finding carries
 *  no subject of that kind and can never match a subject-scoped rule. */
function subjectOf(finding: DigestFinding): string | null {
  switch (finding.type) {
    case 'leak':
    case 'lift':
      return (finding as ConversionFinding).to_stage_key;
    case 'vitals_regression':
      return (finding as VitalsRegressionFinding).path;
    case 'dead_page':
      return (finding as DeadPageFinding).path;
    case 'channel_reauth':
      return finding.provider;
    default:
      return null;
  }
}

function conversion(rule: AlertConditionRef, digest: StoredDigest, type: 'leak' | 'lift'): AlertCheckResult {
  const hit = findingsOfType<ConversionFinding>(digest, type).find(
    (f) => rule.subject === '' || subjectOf(f) === rule.subject,
  );
  if (hit) {
    return fire({
      from_stage_key: hit.from_stage_key,
      to_stage_key: hit.to_stage_key,
      rate: hit.rate,
      baseline_rate: hit.baseline_rate,
      baseline_days: hit.baseline_days,
      entering_sessions: hit.entering_sessions,
    });
  }
  // A funnel where nothing cleared the entering-session floor was not judged.
  // Reporting that as "no leak" would turn an absence of measurement into a
  // clean bill of health — the single most expensive mistake this file can make.
  const checked = watchedNumber(digest, 'transitions_checked');
  if (checked === 0) return unknown('no_transition_cleared_the_sample_floor', { transitions_checked: 0 });
  if (checked === null) return unknown('no_transition_count');
  return clear({ transitions_checked: checked });
}

function newError(rule: AlertConditionRef, digest: StoredDigest): AlertCheckResult {
  const floor = num(rule.params.min_people);
  const issues = findingsOfType<NewIssueFinding>(digest, 'new_issue');
  if (issues.length === 0) return clear({ new_issues: 0 });
  if (floor === null) {
    const first = issues[0]!;
    return fire({ fingerprint: first.fingerprint, people: first.people, new_issues: issues.length });
  }
  const over = issues.find((i) => (num(i.people) ?? -1) >= floor);
  if (over) return fire({ fingerprint: over.fingerprint, people: over.people, min_people: floor });
  // `people` is null — not zero — when no occurrence inside the window could be
  // attributed to the group. Comparing that to a floor is comparing a number we
  // do not have, so the rule says so instead of clearing.
  if (issues.some((i) => i.people == null)) {
    return unknown('new_error_without_a_people_count', { min_people: floor, new_issues: issues.length });
  }
  return clear({ min_people: floor, new_issues: issues.length });
}

/**
 * An error in the owner's own code escalated, or came back, on the day (Errors room §12). The detector
 * already kept only "your code", never set aside; this subscribes to what it found. `clear` is earned the
 * way `new_error`'s is: the detector read the day's state rows and none was of this kind.
 */
function errorState(digest: StoredDigest, type: 'error_escalating' | 'error_came_back'): AlertCheckResult {
  const moved = findingsOfType<ErrorStateFinding>(digest, type);
  if (moved.length === 0) return clear({ issues: 0 });
  return fire({ fingerprint: moved[0]!.fingerprint, issues: moved.length });
}

function vitals(rule: AlertConditionRef, digest: StoredDigest): AlertCheckResult {
  const metric = typeof rule.params.metric === 'string' ? rule.params.metric : null;
  const hit = findingsOfType<VitalsRegressionFinding>(digest, 'vitals_regression').find(
    (f) => (rule.subject === '' || f.path === rule.subject) && (metric === null || f.metric === metric),
  );
  if (!hit) return clear(metric === null ? {} : { metric });
  return fire({
    path: hit.path,
    metric: hit.metric,
    p75: hit.p75,
    baseline_p75: hit.baseline_p75,
    samples: hit.samples,
    baseline_samples: hit.baseline_samples,
  });
}

function deadPage(rule: AlertConditionRef, digest: StoredDigest): AlertCheckResult {
  const found = findingsOfType<DeadPageFinding>(digest, 'dead_page');
  const hit = found.find((f) => rule.subject === '' || f.path === rule.subject);
  if (hit) return fire({ path: hit.path, pageviews: hit.pageviews, days: hit.days });
  // The detector prints at most DEAD_PAGE_MAX_FINDINGS pages, ordered by
  // traffic. A rule watching one path that is not in a FULL list is watching a
  // path the detector may simply not have reached.
  if (rule.subject !== '' && found.length >= DEAD_PAGE_MAX_FINDINGS) {
    return unknown('dead_page_list_was_capped', { cap: DEAD_PAGE_MAX_FINDINGS, reported: found.length });
  }
  return clear({ dead_pages: found.length });
}

function channelDisconnected(rule: AlertConditionRef, digest: StoredDigest): AlertCheckResult {
  const hit = findingsOfType(digest, 'channel_reauth').find(
    (f) => rule.subject === '' || subjectOf(f) === rule.subject,
  );
  if (!hit) return clear();
  return fire({ provider: subjectOf(hit) });
}

/**
 * Visits outside a band the owner drew.
 *
 * TWO INDEPENDENT NULLABLE BOUNDS, copied from PostHog's `Threshold`
 * (`InsightThreshold.bounds.lower` / `.upper`). Either may be omitted, which
 * makes "never below 200", "never above 5000" and "stay between the two" one
 * rule rather than three shapes. A single threshold plus a direction flag —
 * Sentry's `AlertRuleTrigger.threshold_type` — needs two rules for the band,
 * and two rules drift.
 */
function trafficOutside(rule: AlertConditionRef, digest: StoredDigest): AlertCheckResult {
  const lower = num(rule.params.lower);
  const upper = num(rule.params.upper);
  // A threshold nobody chose is not a threshold. This never guesses one from
  // the workspace's own history: a number we invented and then alerted on would
  // be a number the owner never agreed to be woken for.
  if (lower === null && upper === null) return unknown('no_threshold_set');
  // PostHog refuses this at write time; a row that got in another way must not
  // read as a band nothing can satisfy, which would fire every single day.
  if (lower !== null && upper !== null && lower > upper) {
    return unknown('bounds_inverted', { lower, upper });
  }
  const visits = watchedNumber(digest, 'visits');
  if (visits === null) return unknown('no_visit_count', { lower, upper });
  const bounds = {
    visits,
    ...(lower === null ? {} : { lower }),
    ...(upper === null ? {} : { upper }),
  };
  if (lower !== null && visits < lower) return fire({ ...bounds, breached: 'lower' });
  if (upper !== null && visits > upper) return fire({ ...bounds, breached: 'upper' });
  return clear(bounds);
}

/**
 * The verdict for one rule on one day.
 *
 * `digest` is null when the job wrote no row for that day at all — a missed
 * cron night, a workspace created after it. Every condition is inconclusive
 * then, because none of them has anything to read.
 */
export function evaluateAlert(rule: AlertConditionRef, digest: StoredDigest | null): AlertCheckResult {
  if (!isAlertConditionKey(rule.condition_key)) {
    // A rule whose condition this build no longer ships still has to account
    // for itself. Silently clearing it would leave the owner subscribed to
    // nothing, believing they were covered.
    return unknown('unknown_condition', { condition_key: rule.condition_key });
  }
  if (digest === null) return unknown('no_digest');
  // CVL-863: the check this rule reads did not run that day. Its findings are missing, not absent, so a clear would
  // be a claim nobody earned.
  const notChecked = (digest.watched as { not_checked?: unknown } | null)?.not_checked;
  const check = CONDITION_CHECK[rule.condition_key];
  if (Array.isArray(notChecked) && notChecked.includes(check)) return unknown('not_checked', { check });

  switch (ALERT_CONDITIONS[rule.condition_key].key) {
    case 'conversion_leak':
      return conversion(rule, digest, 'leak');
    case 'conversion_lift':
      return conversion(rule, digest, 'lift');
    case 'new_error':
      return newError(rule, digest);
    case 'vitals_regression':
      return vitals(rule, digest);
    case 'dead_page':
      return deadPage(rule, digest);
    case 'channel_disconnected':
      return channelDisconnected(rule, digest);
    case 'traffic_outside':
      return trafficOutside(rule, digest);
    case 'error_escalating':
      return errorState(digest, 'error_escalating');
    case 'error_came_back':
      return errorState(digest, 'error_came_back');
  }
}
