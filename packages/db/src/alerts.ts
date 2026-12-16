/**
 * The alert vocabulary: what can be watched, on what, and where it can be sent.
 *
 * This module deliberately imports only types, so the catalogue a reviewer has
 * to audit sits in one short file — the same reason `digest.ts` is built that
 * way.
 *
 * EVERY CONDITION READS EVIDENCE A DETECTOR ALREADY PRODUCED. There is no new
 * statistic here: no z-score, no rolling window, no anomaly model. The digest's
 * detectors (`digest.ts`) already compare each number to its own trailing
 * normal and store the arithmetic that justifies the comparison, and the house
 * statistic for a proportion is the Wilson lower bound in `insight/math.ts`.
 * An alert is therefore a SUBSCRIPTION to a finding this product can already
 * defend, not a second opinion about the same data. The only number an alert
 * introduces is one the owner types in themselves (`traffic_outside`), and that
 * one is theirs to defend.
 */
import type { AlertOutcome, AlertState } from './alert-state';
import type { DigestFindingType } from './digest';

/**
 * The channels this build can actually deliver to.
 *
 * Email first, exactly as the spec asks. The list is code rather than a check
 * constraint on the column so that adding the second one is a code change with
 * a test rather than a migration — see the header of 0119. A rule whose channel
 * is not in this list is never silently dropped: delivery records it as
 * `skipped_unsupported_channel` and the page says so.
 */
export const ALERT_CHANNELS = ['email'] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

export function isDeliverableChannel(channel: string): channel is AlertChannel {
  return (ALERT_CHANNELS as readonly string[]).includes(channel);
}

/**
 * What the alert functions actually need from a database handle.
 *
 * NARROWED ON PURPOSE, not for tidiness. `packages/db`'s own `PgDriver`
 * additionally requires `transaction()` and `close()`, and
 * `apps/connect-server/lib/connections-store.ts` deliberately declares a driver
 * WITHOUT `close()` because that module does not own the pool lifecycle — the
 * server does. Demanding a full `PgDriver` here would force one of two bad
 * outcomes: connect-server pretending to own a pool it does not, or a cast at
 * every call site that silences a real difference.
 *
 * Declaring the two methods these functions genuinely call fixes it honestly,
 * and it is backwards-compatible: a full `PgDriver` still satisfies this, so no
 * existing caller changes. It also documents the real dependency — nothing in
 * the alerts feature opens a transaction or closes a connection.
 */
export interface AlertStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
}

export type AlertConditionKey =
  | 'conversion_leak'
  | 'conversion_lift'
  | 'new_error'
  | 'vitals_regression'
  | 'dead_page'
  | 'channel_disconnected'
  | 'traffic_outside'
  | 'error_escalating'
  | 'error_came_back';

/** What the rule's `subject` column holds. `none` means the empty string. */
export type AlertSubjectKind = 'none' | 'stage' | 'path' | 'provider';

export interface AlertCondition {
  key: AlertConditionKey;
  subjectKind: AlertSubjectKind;
  /** The digest finding it subscribes to, or null when it reads `watched`. */
  readsFinding: DigestFindingType | null;
  /**
   * True when the owner has to supply a number before this can be judged at
   * all. Such a rule is inconclusive, never clear, until they do.
   *
   * The bounds are TWO independent nullable numbers, `lower` and `upper`,
   * copied from PostHog's `Threshold` (`InsightThreshold.bounds.lower` /
   * `.upper`, validated in `Threshold.clean` with "Lower threshold must be
   * less than upper threshold"). A single threshold plus a direction flag —
   * the shape Sentry's `AlertRuleTrigger` uses — cannot express "tell me if
   * it leaves this band" without two rules that then have to be kept in step
   * by hand.
   */
  needsThreshold: boolean;
  /** The dashboard page that can answer the alert. */
  page: string;
}

export const ALERT_CONDITIONS: Record<AlertConditionKey, AlertCondition> = {
  conversion_leak: { key: 'conversion_leak', subjectKind: 'stage', readsFinding: 'leak', needsThreshold: false, page: 'funnels' },
  conversion_lift: { key: 'conversion_lift', subjectKind: 'stage', readsFinding: 'lift', needsThreshold: false, page: 'funnels' },
  new_error: { key: 'new_error', subjectKind: 'none', readsFinding: 'new_issue', needsThreshold: false, page: 'errors' },
  vitals_regression: { key: 'vitals_regression', subjectKind: 'path', readsFinding: 'vitals_regression', needsThreshold: false, page: 'health' },
  dead_page: { key: 'dead_page', subjectKind: 'path', readsFinding: 'dead_page', needsThreshold: false, page: 'heatmaps' },
  channel_disconnected: { key: 'channel_disconnected', subjectKind: 'provider', readsFinding: 'channel_reauth', needsThreshold: false, page: 'channels' },
  traffic_outside: { key: 'traffic_outside', subjectKind: 'none', readsFinding: null, needsThreshold: true, page: 'analytics' },
  // Errors room (spec §12): an issue in the owner's own code that escalated, or came back after it was
  // marked fixed — the lifecycle's own moves, read by `digest-detect-error-states.ts`.
  error_escalating: { key: 'error_escalating', subjectKind: 'none', readsFinding: 'error_escalating', needsThreshold: false, page: 'errors' },
  error_came_back: { key: 'error_came_back', subjectKind: 'none', readsFinding: 'error_came_back', needsThreshold: false, page: 'errors' },
};

export const ALERT_CONDITION_KEYS = Object.keys(ALERT_CONDITIONS) as AlertConditionKey[];

export function isAlertConditionKey(key: string): key is AlertConditionKey {
  return Object.prototype.hasOwnProperty.call(ALERT_CONDITIONS, key);
}

/** One row of `alert_rules` (migration 0119), as every consumer reads it. */
export interface AlertRuleRow {
  id: string;
  /** How often this rule is checked. One, because the evidence it reads is a
   *  once-a-day digest row — a shorter interval would re-read the same day. */
  check_interval_days: number;
  /** PostHog's scheduler, copied: the poller selects rules whose next check is
   *  due rather than keeping a queue table or a cron entry per rule. */
  next_check_at: string | null;
  workspace_id: string;
  condition_key: string;
  subject: string;
  params: Record<string, unknown>;
  channel: string;
  user_id: string | null;
  enabled: boolean;
  origin: 'suggested' | 'custom';
  suggested_because: Record<string, unknown> | null;
  dismissed_at: string | null;
  for_days: number;
  throttle_days: number;
  snoozed_until: string | null;
  state: AlertState;
  consecutive_breaches: number;
  last_checked_at: string | null;
  last_outcome: AlertOutcome | null;
  last_reason: Record<string, unknown> | null;
  last_notified_at: string | null;
  /** When the rule was made — the Alerts page tells "no check ran" from "the
   *  rule did not exist yet" by it. Optional: a row read by an older build. */
  created_at?: string;
  updated_at?: string;
}

/** What one evaluation concluded, and the numbers it concluded it from. */
export interface AlertCheckResult {
  outcome: AlertOutcome;
  /**
   * Structured evidence — never prose, same invariant as `digests.findings`
   * (0027). Every inconclusive result carries a `why`, because "we could not
   * check this" is only useful with the reason attached.
   */
  reason: Record<string, unknown>;
}
