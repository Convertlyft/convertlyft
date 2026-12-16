/**
 * One workspace's alerting, for one day — suggest, check, transition, compose.
 *
 * WHERE THIS RUNS, AND WHY THERE. Inside the digest cron, after the digest for
 * the day has been computed and committed, and before the mail step. Three
 * reasons, in order of how much they matter:
 *
 *   1. Every condition reads a stored `digests` row, so there is nothing to
 *      check until that row exists. Running earlier would evaluate yesterday.
 *   2. The alerts ride the briefing (spec item 6). One scheduled message a day
 *      is a message people keep reading; a second channel firing on its own is
 *      the one that gets muted, which is the lesson every alerting product the
 *      owner named has published about itself.
 *   3. It needs no new cron, no new process and no new thing to forget to
 *      install — which is the same reasoning `next_check_at` encodes in the
 *      schema.
 *
 * NOTHING HERE SENDS. It writes check rows and returns composed lines; the mail
 * step decides who gets them and records what happened. Same separation the
 * digest job itself keeps, and for the same reason: a provider having a bad
 * morning must never be able to corrupt the record of what was true.
 */
import { nextAlertState } from './alert-state';
import { evaluateAlert } from './alert-evaluate';
import { alertCheckSentence, alertTone } from './alert-copy';
import type { DigestCheck } from './digest';
import { DIGEST_CHECK_NAMES, notJudgedSentence } from './digest-email-copy';
import { isDeliverableChannel } from './alerts';
import type { AlertStore } from './alerts';
import { suggestAlertsAndRead } from './alert-suggest';
import {
  applyAlertTransition,
  dueAlertRules,
  recordAlertCheck,
  syncSuggestedAlerts,
} from './alert-store';
import { ALERT_CONDITIONS, isAlertConditionKey } from './alerts';
import { digestsInRange } from './digest-store';
import { actionHref } from './digest-action';
import type { EmailAlertRow } from './digest-email-render';
import type { FindingTone } from './digest-email-copy';

/** One alert that needs delivering, with the check row it belongs to so the
 *  no-double-send contract has something to key on. */
export interface AlertNotice {
  checkId: string;
  ruleId: string;
  channel: string;
  transition: 'fire' | 'resolve';
  row: EmailAlertRow;
}

export interface AlertRunResult {
  checked: number;
  fired: number;
  resolved: number;
  inconclusive: number;
  suggested: number;
  /** Alerts to deliver. */
  notices: AlertNotice[];
  /** Lines that go in the briefing but are nobody's notification: the checks
   *  that reached no verdict. Shown, never sent as an alert. */
  unchecked: EmailAlertRow[];
}

const TONE_FALLBACK: FindingTone = 'leak';

/** The alert's tone as the email's dot vocabulary spells it. A resolve is always
 *  green: something the owner was told about has stopped. */
function toneOf(conditionKey: string, transition: 'fire' | 'resolve'): FindingTone {
  if (transition === 'resolve') return 'lift';
  const tone = alertTone(conditionKey);
  return tone === 'info' ? TONE_FALLBACK : tone;
}

/** Where an alert's one link points — the page that can answer it, from the
 *  condition catalogue, through the same route builder the findings use, on
 *  THIS site: without ?ws= the app opens the reader's first workspace. */
function linkFor(origin: string, conditionKey: string, workspaceId: string): { label: string; href: string } | null {
  if (!isAlertConditionKey(conditionKey)) return null;
  const page = ALERT_CONDITIONS[conditionKey].page;
  return { label: 'Take a look', href: actionHref(origin, { label: '', page, params: { ws: workspaceId } }) };
}

export interface AlertRunOptions {
  /** The instant the job ran. */
  asOf: string;
  /** The UTC day being reported on — the digest row the checks read. */
  periodEnd: string;
  /** For the links in the briefing. */
  origin: string;
}

/**
 * Suggest, check and transition every due rule for one workspace.
 *
 * ORDER MATTERS. Suggestions are synced FIRST so a workspace that has just
 * earned one sees it on the page today — but they arrive disabled, so nothing
 * synced here can fire in the same run. Then the due rules are checked against
 * the day's digest.
 */
export async function runAlertsForWorkspace(
  db: AlertStore,
  workspaceId: string,
  opts: AlertRunOptions,
): Promise<AlertRunResult> {
  const result: AlertRunResult = {
    checked: 0,
    fired: 0,
    resolved: 0,
    inconclusive: 0,
    suggested: 0,
    notices: [],
    unchecked: [],
  };
  const notChecked = new Map<DigestCheck, number>();

  // What was read rides along, so a suggestion this run no longer makes can
  // say how many days were read since (alert-store.ts syncSuggestedAlerts).
  const proposed = await suggestAlertsAndRead(db, workspaceId, { asOf: opts.asOf });
  result.suggested = await syncSuggestedAlerts(db, workspaceId, proposed.suggestions, opts.asOf, proposed.read);

  // The one digest row every condition reads. Null when the job wrote none for
  // this day, which makes every check inconclusive rather than clear.
  const digests = await digestsInRange(db, workspaceId, opts.periodEnd, opts.periodEnd);
  const digest = digests[0] ?? null;
  // CVL-634: the site's type, as Home reads it, so a funnel step is named in its words (alert-copy.ts stageName).
  const [typed] = await db.query<{ type: string }>(
    `select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`, [workspaceId]);
  const siteType = typed?.type ?? null;

  for (const rule of await dueAlertRules(db, workspaceId, opts.periodEnd)) {
    const verdict = evaluateAlert(rule, digest);
    const transition = nextAlertState(
      {
        enabled: rule.enabled,
        dismissedAt: rule.dismissed_at,
        state: rule.state,
        consecutiveBreaches: rule.consecutive_breaches,
        forDays: rule.for_days,
        throttleDays: rule.throttle_days,
        snoozedUntil: rule.snoozed_until,
        lastNotifiedAt: rule.last_notified_at,
      },
      verdict.outcome,
      opts.asOf,
    );

    const checkId = await recordAlertCheck(db, {
      alertRuleId: rule.id,
      workspaceId,
      periodEnd: opts.periodEnd,
      checkedAt: opts.asOf,
      outcome: verdict.outcome,
      reason: verdict.reason,
      stateBefore: rule.state,
      stateAfter: transition.state,
      notification: transition.notification,
      suppressed: transition.suppressed,
    });
    await applyAlertTransition(db, rule.id, {
      state: transition.state,
      consecutiveBreaches: transition.consecutiveBreaches,
      lastNotifiedAt: transition.lastNotifiedAt,
      outcome: verdict.outcome,
      reason: verdict.reason,
      checkedAt: opts.asOf,
    });

    result.checked += 1;
    if (verdict.outcome === 'inconclusive') {
      result.inconclusive += 1;
      // CVL-863 (owner Q45): alerts whose digest check did not run are one line per check, with a count, below.
      const check = verdict.reason.why === 'not_checked' ? String(verdict.reason.check) : '';
      if (check in DIGEST_CHECK_NAMES) {
        notChecked.set(check as DigestCheck, (notChecked.get(check as DigestCheck) ?? 0) + 1);
        continue;
      }
      // Shown in the briefing, never sent as an alert: "we could not check
      // this" is information the owner is owed, and it is not a fire.
      result.unchecked.push({
        sentence: alertCheckSentence(rule, {
          outcome: verdict.outcome,
          reason: verdict.reason,
          period_end: opts.periodEnd,
        }, siteType),
        tone: 'info',
        kind: 'unchecked',
        link: null,
      });
      continue;
    }

    if (transition.notification === 'none') continue;
    const kind = transition.notification === 'fire' ? ('fire' as const) : ('resolve' as const);
    if (kind === 'fire') result.fired += 1;
    else result.resolved += 1;

    result.notices.push({
      checkId,
      ruleId: rule.id,
      channel: rule.channel,
      transition: kind,
      row: {
        sentence: alertCheckSentence(rule, {
          outcome: verdict.outcome,
          reason: verdict.reason,
          period_end: opts.periodEnd,
        }, siteType),
        tone: toneOf(rule.condition_key, kind),
        kind,
        // A rule on a channel this build cannot deliver to still gets a line in
        // the briefing (the owner should see that it fired), and the delivery
        // step records why it went nowhere.
        link: isDeliverableChannel(rule.channel) ? linkFor(opts.origin, rule.condition_key, workspaceId) : null,
      },
    });
  }
  for (const [check, n] of notChecked) {
    result.unchecked.push({ sentence: notJudgedSentence(check, opts.periodEnd, n), tone: 'info', kind: 'unchecked', link: null });
  }

  return result;
}
