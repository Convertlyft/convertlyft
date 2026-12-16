/**
 * The three tables migration 0119 adds, and the queries over them.
 *
 * ONE INVARIANT RUNS THROUGH THIS FILE: a suggestion may never overwrite a
 * decision the owner made. `syncSuggestedAlerts` refreshes only a suggestion
 * nobody has touched, so a rule they disabled stays disabled, a rule they
 * dismissed stays dismissed, and a threshold they edited stays theirs — for as
 * long as the row exists, which is forever, because nothing here deletes one.
 */
import type { AlertOutcome, AlertState, AlertSuppression, AlertNotification } from './alert-state';
import type { AlertRuleRow, AlertStore } from './alerts';
import type { AlertSuggestion, SuggestionRead } from './alert-suggest';

/** Checks older than this are pruned. Long enough to answer "why did I not hear
 *  about that last week", short enough that the table cannot become a second
 *  copy of the digest history. */
export const ALERT_CHECK_RETENTION_DAYS = 14;

const RULE_COLUMNS = `
  id, workspace_id, condition_key, subject, params, channel, user_id, enabled,
  origin, suggested_because,
  to_char(dismissed_at    AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS dismissed_at,
  for_days, throttle_days, check_interval_days,
  to_char(next_check_at   AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS next_check_at,
  to_char(snoozed_until   AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS snoozed_until,
  state, consecutive_breaches,
  to_char(last_checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_checked_at,
  last_outcome, last_reason,
  to_char(last_notified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_notified_at,
  to_char(created_at      AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
  to_char(updated_at      AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at`;

/** Every rule this workspace has, suggested and custom, dismissed included —
 *  the page needs to show the ones that were turned down, or "dismissed" would
 *  look identical to "never offered". */
export async function listAlertRules(db: AlertStore, workspaceId: string): Promise<AlertRuleRow[]> {
  return db.query<AlertRuleRow>(
    `SELECT ${RULE_COLUMNS} FROM alert_rules
      WHERE workspace_id = $1
      ORDER BY condition_key ASC, subject ASC`,
    [workspaceId],
  );
}

/**
 * A suggestion NOBODY HAS TOUCHED: still ours, still off, never turned down.
 * The only rows a run may rewrite. A rule the owner switched on became
 * origin 'custom' (`setAlertEnabled`, `upsertAlertRule`), and one they turned
 * down carries dismissed_at — neither matches, so neither is ever touched.
 */
const UNTOUCHED = `alert_rules.origin = 'suggested' AND NOT alert_rules.enabled AND alert_rules.dismissed_at IS NULL`;

/** What the suggestion said when it was made, kept across every refresh. */
const FIRST = `jsonb_build_object('first', coalesce(alert_rules.suggested_because -> 'first', alert_rules.suggested_because))`;

/**
 * Write the proposals, and keep the untouched ones current.
 *
 * A NEW proposal is inserted DISABLED. A proposal that started sending mail on
 * its own would not be a proposal; item 3 of the spec is that the choice is
 * theirs.
 *
 * AN EXISTING ONE NOBODY HAS TOUCHED takes today's evidence and floor, with
 * what it first said kept under `first` (app audit 2026-09-30: every
 * production suggestion still showed the day it was made, undated, and some of
 * it was no longer true). Anything the owner touched is left alone by the
 * conflict's WHERE — the guarantee `ON CONFLICT DO NOTHING` used to give, kept
 * for every row it was ever about.
 *
 * GIVEN `read` (what this run read), an untouched suggestion this run no
 * longer proposes is marked `lapsed` with that read, so the page can say "No
 * new error in the 18 days we have read" instead of last month's reason. A run
 * that read no days lapses nothing: it knows nothing new.
 *
 * Returns how many were new.
 */
export async function syncSuggestedAlerts(
  db: AlertStore,
  workspaceId: string,
  suggestions: AlertSuggestion[],
  now: string,
  read?: SuggestionRead,
): Promise<number> {
  let added = 0;
  for (const s of suggestions) {
    const rows = await db.query<{ inserted: boolean }>(
      `INSERT INTO alert_rules
         (workspace_id, condition_key, subject, params, channel, enabled, origin,
          suggested_because, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, 'email', false, 'suggested', $5::jsonb,
               $6::timestamptz, $6::timestamptz)
       ON CONFLICT (workspace_id, condition_key, subject, channel,
                    coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid))
       DO UPDATE SET
         params            = EXCLUDED.params,
         suggested_because = EXCLUDED.suggested_because || ${FIRST},
         updated_at        = EXCLUDED.updated_at
       WHERE ${UNTOUCHED}
       RETURNING (xmax = 0) AS inserted`,
      [workspaceId, s.condition_key, s.subject, JSON.stringify(s.params), JSON.stringify(s.because), now],
    );
    if (rows[0]?.inserted) added += 1;
  }
  if (read && read.days_read > 0) {
    // ASCII unit separator between key and subject: a path may hold any printable character.
    const proposed = suggestions.map((s) => `${s.condition_key}${s.subject}`);
    await db.exec(
      `UPDATE alert_rules SET
         suggested_because = jsonb_build_object('lapsed', true, 'days_read', $3::int,
                                                'window_from', $4::text, 'window_to', $5::text) || ${FIRST},
         updated_at        = $6::timestamptz
       WHERE workspace_id = $1 AND ${UNTOUCHED}
         AND NOT ((condition_key || chr(31) || subject) = ANY($2::text[]))`,
      [workspaceId, proposed, read.days_read, read.window_from, read.window_to, now],
    );
  }
  return added;
}

/**
 * The rules due for a check on one day: on, not turned down, and with NO CHECK
 * ROW FOR THAT DAY yet.
 *
 * KEYED ON THE PERIOD, NOT ON THE CLOCK. This used to be PostHog's scheduler
 * shape — `next_check_at <= now`, with next_check_at = checked_at + 1 day — and
 * that skipped days: the briefing run starts anywhere from 06:01 to 06:04 UTC,
 * so a morning that started earlier than the one before found the rule not due,
 * [removed when published: a note that named a real site or a private business detail]
 * 4 Oct, app audit 2026-09-30). "This day has no check yet" cannot drift with
 * the start time, it lets a `--date=` repair run fill exactly the days that
 * were missed, and a second run on the same day (the weekly edition) finds
 * nothing left to do. `next_check_at` is still written; nothing selects on it.
 *
 * Disabled and dismissed rules are excluded HERE rather than inside the state
 * machine, so a workspace with fifty switched-off rules does not read fifty
 * digests to decide fifty times to do nothing. The state machine still refuses
 * them (`alert-state.ts`), because a guard that exists in one place is a guard
 * that will eventually be called from somewhere else.
 */
export async function dueAlertRules(
  db: AlertStore,
  workspaceId: string,
  periodEnd: string,
): Promise<AlertRuleRow[]> {
  return db.query<AlertRuleRow>(
    `SELECT ${RULE_COLUMNS} FROM alert_rules r
      WHERE r.workspace_id = $1
        AND r.enabled
        AND r.dismissed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM alert_checks c
                         WHERE c.alert_rule_id = r.id AND c.period_end = $2::date)
      ORDER BY r.condition_key ASC, r.subject ASC`,
    [workspaceId, periodEnd],
  );
}

export interface AlertCheckRecord {
  alertRuleId: string;
  workspaceId: string;
  periodEnd: string;
  checkedAt: string;
  outcome: AlertOutcome;
  reason: Record<string, unknown>;
  stateBefore: AlertState;
  stateAfter: AlertState;
  notification: AlertNotification;
  suppressed: AlertSuppression | null;
}

/**
 * Record one evaluation and return its id.
 *
 * UPSERT ON (rule, period), so re-running a day replaces its check rather than
 * appending a second one — the same contract `digests`' primary key gives the
 * briefing. The id survives the replacement, which is what keeps
 * `alert_notifications`' primary key meaningful across a repair: the send that
 * already happened is still keyed to the same check.
 */
export async function recordAlertCheck(db: AlertStore, check: AlertCheckRecord): Promise<string> {
  const rows = await db.query<{ id: string }>(
    `INSERT INTO alert_checks
       (alert_rule_id, workspace_id, period_end, checked_at, outcome, reason,
        state_before, state_after, notification, suppressed)
     VALUES ($1, $2, $3::date, $4::timestamptz, $5, $6::jsonb, $7, $8, $9, $10)
     ON CONFLICT (alert_rule_id, period_end) DO UPDATE SET
       checked_at   = EXCLUDED.checked_at,
       outcome      = EXCLUDED.outcome,
       reason       = EXCLUDED.reason,
       state_before = EXCLUDED.state_before,
       state_after  = EXCLUDED.state_after,
       notification = EXCLUDED.notification,
       suppressed   = EXCLUDED.suppressed
     RETURNING id`,
    [
      check.alertRuleId,
      check.workspaceId,
      check.periodEnd,
      check.checkedAt,
      check.outcome,
      JSON.stringify(check.reason),
      check.stateBefore,
      check.stateAfter,
      check.notification,
      check.suppressed,
    ],
  );
  return rows[0]!.id;
}

/** Move the rule to where the state machine says it now is, and set the next
 *  appointment. The clock is the caller's, so a `--date=` repair cannot
 *  accidentally schedule from today. */
export async function applyAlertTransition(
  db: AlertStore,
  ruleId: string,
  next: {
    state: AlertState;
    consecutiveBreaches: number;
    lastNotifiedAt: string | null;
    outcome: AlertOutcome;
    reason: Record<string, unknown>;
    checkedAt: string;
  },
): Promise<void> {
  await db.exec(
    `UPDATE alert_rules SET
       state                = $2,
       consecutive_breaches = $3,
       last_notified_at     = $4::timestamptz,
       last_outcome         = $5,
       last_reason          = $6::jsonb,
       last_checked_at      = $7::timestamptz,
       next_check_at        = $7::timestamptz + (check_interval_days * interval '1 day'),
       updated_at           = $7::timestamptz
     WHERE id = $1`,
    [
      ruleId,
      next.state,
      next.consecutiveBreaches,
      next.lastNotifiedAt,
      next.outcome,
      JSON.stringify(next.reason),
      next.checkedAt,
    ],
  );
}

export type AlertDeliveryStatus =
  | 'sent'
  | 'failed'
  | 'skipped_no_recipients'
  | 'skipped_unmailable'
  | 'skipped_unsupported_channel';

/** Has this exact alert already reached this address? Only a 'sent' row
 *  suppresses a send, so a retry after a failed night reaches the people who
 *  missed it and leaves alone the people who did not. */
export async function alertAlreadyNotified(
  db: AlertStore,
  checkId: string,
  recipient: string,
): Promise<boolean> {
  const rows = await db.query<{ status: string }>(
    `SELECT status FROM alert_notifications WHERE check_id = $1 AND recipient = $2`,
    [checkId, recipient],
  );
  return rows[0]?.status === 'sent';
}

export interface AlertDeliveryAttempt {
  checkId: string;
  workspaceId: string;
  /** The empty string on a skip row: there is nobody to name. */
  recipient: string;
  transition: 'fire' | 'resolve';
  status: AlertDeliveryStatus;
  error: string | null;
  attemptedAt: string;
}

/** Record the outcome. The latest attempt replaces the previous one, so a retry
 *  that succeeds clears the failure rather than stacking behind it. */
export async function logAlertDelivery(db: AlertStore, attempt: AlertDeliveryAttempt): Promise<void> {
  await db.exec(
    `INSERT INTO alert_notifications
       (check_id, recipient, workspace_id, transition, status, error, attempted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz)
     ON CONFLICT (check_id, recipient) DO UPDATE SET
       transition   = EXCLUDED.transition,
       status       = EXCLUDED.status,
       error        = EXCLUDED.error,
       attempted_at = EXCLUDED.attempted_at`,
    [
      attempt.checkId,
      attempt.recipient,
      attempt.workspaceId,
      attempt.transition,
      attempt.status,
      attempt.error,
      attempt.attemptedAt,
    ],
  );
}

export interface AlertCheckRow {
  id: string;
  alert_rule_id: string;
  period_end: string;
  checked_at: string;
  outcome: AlertOutcome;
  reason: Record<string, unknown>;
  state_before: AlertState;
  state_after: AlertState;
  notification: AlertNotification;
  suppressed: AlertSuppression | null;
}

/** This workspace's recent checks, newest first — the "why did I not hear about
 *  that?" history the page renders under each rule. */
export async function recentAlertChecks(
  db: AlertStore,
  workspaceId: string,
  sinceDate: string,
): Promise<AlertCheckRow[]> {
  return db.query<AlertCheckRow>(
    `SELECT id, alert_rule_id,
            to_char(period_end, 'YYYY-MM-DD') AS period_end,
            to_char(checked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS checked_at,
            outcome, reason, state_before, state_after, notification, suppressed
       FROM alert_checks
      WHERE workspace_id = $1 AND period_end >= $2::date
      ORDER BY period_end DESC, alert_rule_id ASC`,
    [workspaceId, sinceDate],
  );
}

/** Drop checks past the retention window. Notifications cascade with them,
 *  which is correct: a send nobody can trace back to a check is not evidence. */
export async function pruneAlertChecks(db: AlertStore, before: string): Promise<void> {
  await db.exec(`DELETE FROM alert_checks WHERE period_end < $1::date`, [before]);
}

// --- the owner's own controls ------------------------------------------------
//
// Every one of these is scoped by workspace_id as well as by id, so no request
// can reach across tenants even holding a valid row id.

/** Switch a rule on or off. Enabling a suggestion PROMOTES it to the owner's
 *  own: from that moment the suggester must never touch it again, and a
 *  dismissal is cleared because they have plainly changed their mind. */
export async function setAlertEnabled(
  db: AlertStore,
  workspaceId: string,
  ruleId: string,
  enabled: boolean,
  now: string,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE alert_rules SET
       enabled      = $3,
       origin       = CASE WHEN $3 THEN 'custom' ELSE origin END,
       dismissed_at = CASE WHEN $3 THEN NULL ELSE dismissed_at END,
       updated_at   = $4::timestamptz
     WHERE id = $2 AND workspace_id = $1
     RETURNING id`,
    [workspaceId, ruleId, enabled, now],
  );
  return rows.length > 0;
}

/** Turn a suggestion down (item 3). A row, never a delete, so tomorrow's sync
 *  cannot propose it again. Undismissing is `setAlertEnabled(.., true)`. */
export async function dismissAlertRule(
  db: AlertStore,
  workspaceId: string,
  ruleId: string,
  now: string,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE alert_rules SET dismissed_at = $3::timestamptz, enabled = false, updated_at = $3::timestamptz
      WHERE id = $2 AND workspace_id = $1
      RETURNING id`,
    [workspaceId, ruleId, now],
  );
  return rows.length > 0;
}

/** Quiet until an instant, or immediately again when `until` is null. */
export async function snoozeAlertRule(
  db: AlertStore,
  workspaceId: string,
  ruleId: string,
  until: string | null,
  now: string,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE alert_rules SET snoozed_until = $3::timestamptz, updated_at = $4::timestamptz
      WHERE id = $2 AND workspace_id = $1
      RETURNING id`,
    [workspaceId, ruleId, until, now],
  );
  return rows.length > 0;
}

export interface NewAlertRule {
  conditionKey: string;
  subject: string;
  params: Record<string, unknown>;
  channel: string;
  forDays: number;
  throttleDays: number;
}

/**
 * The owner adds one of their own (item 3, second half).
 *
 * ON CONFLICT it UPDATES, unlike the suggester: this IS the owner speaking, so
 * re-submitting the same condition with a new threshold is an edit, not a
 * duplicate. It also enables the rule and clears any dismissal, because
 * choosing to add something you previously turned down is unambiguous.
 */
export async function upsertAlertRule(
  db: AlertStore,
  workspaceId: string,
  rule: NewAlertRule,
  now: string,
): Promise<string> {
  const rows = await db.query<{ id: string }>(
    `INSERT INTO alert_rules
       (workspace_id, condition_key, subject, params, channel, enabled, origin,
        for_days, throttle_days, created_at, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, true, 'custom', $6, $7, $8::timestamptz, $8::timestamptz)
     ON CONFLICT (workspace_id, condition_key, subject, channel,
                  coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid))
     DO UPDATE SET
       params        = EXCLUDED.params,
       enabled       = true,
       origin        = 'custom',
       dismissed_at  = NULL,
       for_days      = EXCLUDED.for_days,
       throttle_days = EXCLUDED.throttle_days,
       updated_at    = EXCLUDED.updated_at
     RETURNING id`,
    [
      workspaceId,
      rule.conditionKey,
      rule.subject,
      JSON.stringify(rule.params),
      rule.channel,
      rule.forDays,
      rule.throttleDays,
      now,
    ],
  );
  return rows[0]!.id;
}
