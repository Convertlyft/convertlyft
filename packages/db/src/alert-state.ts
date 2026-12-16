/**
 * The alert lifecycle — one pure function, no database, no clock of its own.
 *
 * The owner asked us to build this "based on different alert systems … such as
 * Posthog, Sentry IO". Three were read before a line was written, and each one
 * contributed exactly one thing this file would otherwise have got wrong:
 *
 *   PostHog `products/alerts/backend/state_machine.py` — `CheckInput` carries
 *     `is_inconclusive`, documented as "Evaluation couldn't reach a verdict
 *     (e.g. source data not settled yet): state and failure counter are left
 *     unchanged and no notification is emitted." Without it, an alert that
 *     cannot be evaluated and an alert whose condition is false are the same
 *     silence. They are not the same thing and they need different words.
 *     Their `AlertPolicy` also separates `renotify_while_firing` from
 *     `cooldown_gates_initial_fire`; both distinctions are honoured below.
 *
 *   Grafana `alerting/fundamentals/alert-rules/rule-evaluation` — the "Pending
 *     period" ("how long the condition must be met to start firing") and the
 *     Alerting → Normal transition that is "marked as `Resolved`" and routed
 *     for notification. An alert that never tells you it stopped is an alert
 *     you have to go and check, which is the thing it was supposed to replace.
 *
 *   Sentry `src/sentry/models/rule.py` — `DEFAULT_FREQUENCY = 30  # minutes`,
 *     the minimum gap between repeat notifications for one rule. Minutes are
 *     meaningless here (the only delivery this product has is a once-a-day
 *     briefing), so the same idea is expressed in days.
 *
 * TWO DELIBERATE DIVERGENCES, both because the reader is a site's owner rather
 * than an on-call engineer:
 *
 *   1. An inconclusive check moves `state` to `inconclusive` where PostHog
 *      leaves state untouched. Their reader watches a dashboard; ours has to be
 *      TOLD that we could not check something, or the absence of an alert reads
 *      as good news.
 *   2. A snoozed alert is still evaluated and its history still recorded — only
 *      the notification is withheld. PostHog skips the check entirely. Keeping
 *      the check means "this was true on four of the days you had it quiet" is
 *      answerable afterwards, which is the honest thing to be able to say.
 */

/** What one evaluation of a condition concluded. */
export type AlertOutcome =
  /** The condition held. */
  | 'fire'
  /** The condition did not hold, and we could see enough to say so. */
  | 'clear'
  /** We could NOT see enough to say either way. Never a silent 'clear'. */
  | 'inconclusive';

/**
 * Where the rule stands.
 *
 * `ok` nothing to say · `pending` breached, pending period not elapsed ·
 * `firing` breached and notified · `inconclusive` we could not check it.
 * Muting is NOT a state: `enabled` and `snoozed_until` are separate fields, so
 * un-muting restores what the alert already knew rather than resetting it.
 */
export type AlertState = 'ok' | 'pending' | 'firing' | 'inconclusive';

export type AlertNotification = 'none' | 'fire' | 'resolve';

/** Why nothing was sent when something did happen. Never null alongside a
 *  notification, and never non-null when one was sent. */
export type AlertSuppression = 'disabled' | 'dismissed' | 'snoozed' | 'pending' | 'throttled';

/** Fire on the first breach. The pending period is opt-in, not the default:
 *  most of what this product detects is already a trailing comparison, so
 *  requiring two days would delay every alert by one to smooth noise that the
 *  detectors have mostly smoothed already. */
export const ALERT_DEFAULT_FOR_DAYS = 1;

/**
 * A week between reminders while a condition STAYS true.
 *
 * One day would be the same as no throttle at all — the job runs daily, so a
 * leak that lasts a fortnight would send a fortnight of identical alerts, and
 * the well-documented end of that road is the owner muting the channel. The
 * daily briefing already lists the finding every morning; the ALERT exists to
 * mark the change, and then to remind rather than to nag.
 */
export const ALERT_DEFAULT_THROTTLE_DAYS = 7;

const DAY_MS = 86_400_000;

export interface AlertLifecycleSnapshot {
  enabled: boolean;
  /** Set on a suggestion the owner turned down. Item 3 of the spec. */
  dismissedAt: string | null;
  state: AlertState;
  consecutiveBreaches: number;
  /** Grafana's pending period, in days. */
  forDays: number;
  /** Sentry's frequency, in days. */
  throttleDays: number;
  /** PostHog's `snoozed_until`. */
  snoozedUntil: string | null;
  lastNotifiedAt: string | null;
}

export interface AlertTransition {
  state: AlertState;
  consecutiveBreaches: number;
  notification: AlertNotification;
  suppressed: AlertSuppression | null;
  /** The throttle anchor AFTER this check. Unchanged unless we notified. */
  lastNotifiedAt: string | null;
}

const unchanged = (
  snap: AlertLifecycleSnapshot,
  suppressed: AlertSuppression,
): AlertTransition => ({
  state: snap.state,
  consecutiveBreaches: snap.consecutiveBreaches,
  notification: 'none',
  suppressed,
  lastNotifiedAt: snap.lastNotifiedAt,
});

/** True while the owner has asked for quiet. An expired snooze mutes nothing,
 *  which is what makes "quiet until Monday" expressible without a second job
 *  to un-mute it. */
function isSnoozed(snap: AlertLifecycleSnapshot, now: string): boolean {
  return snap.snoozedUntil !== null && Date.parse(snap.snoozedUntil) > Date.parse(now);
}

/**
 * One check → what the rule becomes and what, if anything, to say.
 *
 * Pure: the caller supplies the clock and persists the result. That is what
 * makes every branch above testable without a database, a fixture or a wait.
 */
export function nextAlertState(
  snap: AlertLifecycleSnapshot,
  outcome: AlertOutcome,
  now: string,
): AlertTransition {
  // A rule the owner switched off, or a suggestion they turned down, is not
  // evaluated at all: its history freezes where they left it rather than
  // accumulating a streak they never asked us to count.
  if (!snap.enabled) return unchanged(snap, 'disabled');
  if (snap.dismissedAt !== null) return unchanged(snap, 'dismissed');

  const snoozed = isSnoozed(snap, now);

  if (outcome === 'inconclusive') {
    // The counter is deliberately preserved (PostHog's rule): a day we could
    // not read is not a day the condition stopped, and zeroing the streak here
    // would let an outage quietly reset a pending period.
    return {
      state: 'inconclusive',
      consecutiveBreaches: snap.consecutiveBreaches,
      notification: 'none',
      suppressed: snoozed ? 'snoozed' : null,
      lastNotifiedAt: snap.lastNotifiedAt,
    };
  }

  if (outcome === 'clear') {
    // A resolve is never throttled and never snoozed. The owner asked for
    // quiet about a problem; being left believing a fixed problem is still
    // broken is not quiet, it is wrong.
    const resolving = snap.state === 'firing';
    return {
      state: 'ok',
      consecutiveBreaches: 0,
      notification: resolving ? 'resolve' : 'none',
      suppressed: null,
      lastNotifiedAt: snap.lastNotifiedAt,
    };
  }

  const breaches = snap.consecutiveBreaches + 1;

  // Grafana's pending period: breached, but not for long enough yet.
  if (breaches < snap.forDays) {
    return {
      state: 'pending',
      consecutiveBreaches: breaches,
      notification: 'none',
      suppressed: snoozed ? 'snoozed' : 'pending',
      lastNotifiedAt: snap.lastNotifiedAt,
    };
  }

  if (snoozed) {
    return {
      state: 'firing',
      consecutiveBreaches: breaches,
      notification: 'none',
      suppressed: 'snoozed',
      lastNotifiedAt: snap.lastNotifiedAt,
    };
  }

  // The throttle gates only a RE-notification of an alert that is already
  // firing. A condition that cleared and came back is news, whenever it last
  // fired — Sentry calls the other choice `cooldown_gates_initial_fire`, and
  // PostHog's billing policy turns it off for the same reason.
  const rearming = snap.state !== 'firing';
  const within =
    snap.lastNotifiedAt !== null &&
    Date.parse(now) - Date.parse(snap.lastNotifiedAt) < snap.throttleDays * DAY_MS;
  if (!rearming && within) {
    return {
      state: 'firing',
      consecutiveBreaches: breaches,
      notification: 'none',
      suppressed: 'throttled',
      lastNotifiedAt: snap.lastNotifiedAt,
    };
  }

  return {
    state: 'firing',
    consecutiveBreaches: breaches,
    notification: 'fire',
    suppressed: null,
    lastNotifiedAt: now,
  };
}
