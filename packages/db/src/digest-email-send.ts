/**
 * The briefing, delivered — ported from the delivery half of
 * `.archive/web/lib/digest-email.ts`.
 *
 * THIS FILE IS THE REPOINT. `scripts/digest-cron.ts` imported `sendDigestEmails`
 * from `../.archive/web/lib/digest-email`: a live daily cron reaching into an
 * archived Next application, marked in that file as "repoint when the new site
 * lands". It lands here.
 *
 * SENDING IS DOWNSTREAM OF COMPUTING, on purpose. `runDigestJob` has finished
 * and committed before a single message is rendered, so a provider outage can
 * only ever cost the morning's mail — never the briefing itself, and never a
 * half-written `digests` row. Failures are caught per recipient and written to
 * `digest_email_log`.
 *
 * THE UNSUBSCRIBE PREFLIGHT IS INSURANCE, NOT A REPAIR. The route is live and
 * has been (see digest-unsubscribe.ts for the probe that establishes it). What
 * this guard buys is the morning after somebody changes a rewrite rule, retires
 * the app currently serving that path, or provisions a host with a different
 * signing secret — a break that would otherwise be invisible, because
 * `status = 'sent'` means the provider accepted the request and nothing more.
 * So the batch is probed before a single message is rendered and REFUSED
 * entirely on anything but a 200. It proves reachability and signature, not that
 * the write behind the link works; the probe is a GET and the write is a POST
 * that needs a database password the probe never exercises.
 */
import {
  NO_RECIPIENT,
  alreadyDelivered,
  digestMemberCount,
  isUnmailableAddress,
  logDelivery,
  type DigestEdition,
} from './digest-email-store';
import { digestsInRange } from './digest-store';
import { seoDigestSection } from './digest-seo';
import { type EmailCategory, emailRecipients } from './email-prefs';
import { numbersBlock, reviewBlock, todoBlock } from './monday-blocks';
import { siteLabel } from './site-label';

/** The UTC day after a `YYYY-MM-DD`. String in, string out — a Date here would
 *  drag a timezone into an answer that has none. */
function dayAfter(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
}
import { previousUtcDay } from './digest';
import { getEmailProvider } from './digest-email-provider';
import {
  WEEKLY_EDITION_DAYS,
  renderDailyEmail,
  renderWeeklyEmail,
  type EmailAlertRow,
} from './digest-email-render';
import { assertUnsubscribeReachable, unsubscribeUrl } from './digest-unsubscribe';
import { runAlertsForWorkspace, type AlertNotice } from './alert-run';
import { alertAlreadyNotified, logAlertDelivery } from './alert-store';
import { isDeliverableChannel } from './alerts';
import type { PgDriver } from './driver';

export interface DigestEmailSummary {
  edition: DigestEdition;
  /** The last UTC day the edition covers. */
  period_end: string;
  /** Workspaces that had something to send. */
  workspaces: number;
  sent: number;
  failed: number;
  /** Skipped with nothing wrong: no digest row for the period, or nobody
   *  subscribed, or this exact edition already reached them. */
  skipped_no_digest: number;
  /**
   * The two ways a computed briefing reaches nobody, BY WORKSPACE ID rather
   * than as one number, because they need different people. No members at all
   * is an onboarding gap that is ours; members who have all unsubscribed is the
   * customer's own choice and the product behaving. Both also leave a row in
   * `digest_email_log`, so the answer outlives the process that counted it.
   */
  skipped_no_members: string[];
  skipped_no_recipients: string[];
  /** The THIRD way, and the only one where the send would have been accepted:
   *  every address is in a domain that cannot exist in the public DNS. */
  skipped_unmailable: string[];
  /** Owner 2026-10-20: sites whose day (or week) had nothing to say, so no email went. */
  skipped_nothing_new: string[];
  skipped_already_sent: number;
  /** Workspaces whose send threw, by id — one bad tenant never costs the rest of
   *  the estate its mail. */
  errored: string[];
  /** Alerts that changed state this period, across the estate. */
  alerts_fired: number;
  alerts_resolved: number;
  alerts_unchecked: number;
  /**
   * Set when the batch was REFUSED because the unsubscribe link could not be
   * proven to work. Null on a normal run. When this is set, nothing was sent.
   */
  refused: string | null;
}

export interface DigestEmailOptions {
  edition: DigestEdition;
  /** The instant the send ran. */
  asOf: string;
  /** Last UTC day covered; defaults to the day before `asOf`. It is also the send's key: one email per person per edition per periodEnd. */
  periodEnd?: string;
  /**
   * The Monday report (S22): the last stored day its findings read, when that is not periodEnd
   * (a site east of UTC sends before the estate's 06:00 UTC compute has stored its Sunday).
   */
  findingsEnd?: string;
  /** Only these sites (the Monday report sends each site at its own 07:30). */
  workspaceIds?: string[];
  /** Injected in tests so no branch here needs a network. */
  fetchImpl?: typeof fetch;
  /**
   * Run the alert checks as part of this step. On by default; the cron's
   * `--skip-compute` send-only mode turns it off, because re-checking alerts
   * against a day whose digest was not recomputed would re-transition rules
   * from a stale read.
   */
  runAlerts?: boolean;
  /**
   * CVL-863: sites this run leaves alone, alerts included (`mailHeldForRetry`). Their digest failed on an attempt
   * that will be retried, and the retry checks their alerts and mails them.
   */
  holdWorkspaceIds?: string[];
}

/** Where the deep links point. A relative href is unclickable in an inbox. */
export function appOrigin(): string {
  return (process.env.CONVERTLYFT_APP_URL || 'https://convertlyft.example').replace(/\/$/, '');
}

/** The first UTC day of a `days`-long window ending ON `end`. */
function windowStart(end: string, days: number): string {
  return new Date(Date.parse(`${end}T00:00:00.000Z`) - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function emptySummary(edition: DigestEdition, periodEnd: string): DigestEmailSummary {
  return {
    edition,
    period_end: periodEnd,
    workspaces: 0,
    sent: 0,
    failed: 0,
    skipped_no_digest: 0,
    skipped_no_members: [],
    skipped_no_recipients: [],
    skipped_unmailable: [],
    skipped_nothing_new: [],
    skipped_already_sent: 0,
    errored: [],
    alerts_fired: 0,
    alerts_resolved: 0,
    alerts_unchecked: 0,
    refused: null,
  };
}

/** Record what happened to every alert in this message, for one recipient. The
 *  primary key on `alert_notifications` is what makes a retry safe. */
async function logAlerts(
  db: PgDriver,
  workspaceId: string,
  notices: AlertNotice[],
  recipient: string,
  ok: boolean,
  error: string | null,
  at: string,
): Promise<void> {
  for (const notice of notices) {
    await logAlertDelivery(db, {
      checkId: notice.checkId,
      workspaceId,
      recipient,
      transition: notice.transition,
      status: ok ? 'sent' : 'failed',
      error,
      attemptedAt: at,
    });
  }
}

export async function sendDigestEmails(
  db: PgDriver,
  opts: DigestEmailOptions,
): Promise<DigestEmailSummary> {
  const periodEnd = opts.periodEnd ?? previousUtcDay(opts.asOf);
  const findingsEnd = opts.findingsEnd ?? periodEnd;
  const from = opts.edition === 'weekly' ? windowStart(findingsEnd, WEEKLY_EDITION_DAYS) : findingsEnd;
  // S22: each kind of email reads its own switch (0391). The daily email is opt-in now.
  const category: EmailCategory = opts.edition === 'weekly' ? 'weekly_report' : 'daily_brief';
  const origin = appOrigin();
  const provider = getEmailProvider();
  const summary = emptySummary(opts.edition, periodEnd);

  // BEFORE ANYTHING IS RENDERED. A batch whose unsubscribe link cannot work is
  // a batch that must not go out — see this file's header.
  const reachable = await assertUnsubscribeReachable(origin, opts.fetchImpl);
  if (!reachable.ok) {
    summary.refused =
      `no mail was sent: the unsubscribe link would not work — ${reachable.detail}. ` +
      `Sending a briefing nobody can switch off is not something this job will do.`;
    return summary;
  }

  const workspaces = await db.query<{ id: string; name: string; site_url: string | null; report_timezone: string | null }>(
    'SELECT id, name, site_url, report_timezone FROM workspaces WHERE $1::uuid[] IS NULL OR id = ANY($1::uuid[]) ORDER BY created_at ASC, ctid ASC',
    [opts.workspaceIds ?? null],
  );

  const held = new Set(opts.holdWorkspaceIds ?? []);
  for (const workspace of workspaces) {
    if (held.has(workspace.id)) continue;
    try {
      // The alerts for this period, checked and committed before any decision
      // about who receives them. A workspace with no recipients still gets its
      // checks recorded, so the page can answer "did this fire?" either way.
      let notices: AlertNotice[] = [];
      let alertRows: EmailAlertRow[] = [];
      let alertsJudged = 0;
      if (opts.runAlerts !== false) {
        const run = await runAlertsForWorkspace(db, workspace.id, {
          asOf: opts.asOf,
          periodEnd,
          origin,
        });
        summary.alerts_fired += run.fired;
        summary.alerts_resolved += run.resolved;
        summary.alerts_unchecked += run.inconclusive;
        // The lead may say "nothing changed" only when no alert changed for anyone: a reader with alert emails off
        // gets no fire row, so a count of judged rules alone would clear an alert that fired.
        alertsJudged = run.fired + run.resolved > 0 ? 0 : run.checked - run.inconclusive;
        // Only alerts on a channel this build can deliver ride the mail; the
        // rest are recorded against their check as unsupported rather than
        // silently dropped.
        notices = run.notices.filter((n) => isDeliverableChannel(n.channel));
        for (const undeliverable of run.notices.filter((n) => !isDeliverableChannel(n.channel))) {
          await logAlertDelivery(db, {
            checkId: undeliverable.checkId,
            workspaceId: workspace.id,
            recipient: NO_RECIPIENT,
            transition: undeliverable.transition,
            status: 'skipped_unsupported_channel',
            error: `this build cannot deliver to "${undeliverable.channel}"`,
            attemptedAt: opts.asOf,
          });
        }
        alertRows = [...notices.map((n) => n.row), ...run.unchecked];
      }

      const digests = await digestsInRange(db, workspace.id, from, findingsEnd);
      // No briefing for the period means no mail. A workspace whose job has
      // never run must not receive an empty envelope promising a digest.
      if (digests.length === 0) {
        summary.skipped_no_digest += 1;
        continue;
      }
      // OWNER 2026-10-20 (support@ audit): no email when nothing happened. The daily email needs a
      // finding or an alert; the weekly needs a week with data (a quiet week WITH data still gets its
      // numbers line). The day's row says why, for Settings › Email updates.
      const nothingNew =
        opts.edition === 'daily'
          ? digests[digests.length - 1]!.findings.length === 0 && alertRows.length === 0
          : digests.every((d) => Number(d.watched?.visits ?? 0) === 0);
      if (nothingNew) {
        summary.skipped_nothing_new.push(workspace.id);
        await logDelivery(db, {
          workspaceId: workspace.id,
          edition: opts.edition,
          periodEnd,
          recipient: NO_RECIPIENT,
          status: 'skipped_nothing_new',
          error: null,
          attemptedAt: opts.asOf,
        });
        continue;
      }
      // S20 — read once per workspace, not once per recipient: it is the same
      // week for everyone on the list.
      // THE SEO WINDOW IS NOT THE DIGEST WINDOW, and the difference is a day
      // at each end.
      //
      // The briefing reports COMPLETE days, so it ends at `periodEnd` — the
      // day before it runs. The cycle's own work happens on the MORNING OF
      // THE SEND: the rank batch at 02:00, the drafts at 07:00. With the
      // digest window, every one of those fell outside by one day and
      // Monday's Search block carried the PREVIOUS Monday's sentence, or on
      // the first week nothing at all.
      //
      // So it ends on the send day and starts the day after the last send's
      // end. Each Monday is then counted exactly once: this window is
      // (from, asOf] and the previous one was (…, from].
      const seo =
        opts.edition === 'weekly'
          ? await seoDigestSection(db, workspace.id, dayAfter(from), opts.asOf.slice(0, 10))
          : null;
      // S22: the Monday report's own blocks, read once per site (the same for everyone on the list).
      const blocks = opts.edition === 'weekly'
        ? [await reviewBlock(db, workspace.id, periodEnd, origin), await numbersBlock(db, workspace.id, periodEnd, origin), await todoBlock(db, workspace.id, origin)].filter((b) => b !== null)
        : [];
      const wanted = (await emailRecipients(db, workspace.id, category)).map((r) => ({ ...r, category }));
      // Alerts still ride the daily email until S23's urgent alert, and reach only the people with
      // Urgent alerts on: inside their daily email, or — daily off — in this day's email only when
      // an alert fired for them.
      const urgent = notices.length > 0 ? await emailRecipients(db, workspace.id, 'urgent_alerts') : [];
      const alertsOn = new Set(urgent.map((r) => r.user_id));
      const alertsOnly =
        category === 'daily_brief'
          ? urgent
              .filter((r) => !wanted.some((w) => w.user_id === r.user_id))
              .map((r) => ({ ...r, category: 'urgent_alerts' as EmailCategory }))
          : [];
      const subscribed = [...wanted, ...alertsOnly];
      // An address in a reserved domain cannot receive mail and the provider
      // would accept the request anyway, so the row would say `sent`. Filtered
      // HERE, before the emptiness check, so a mixed workspace still mails the
      // members who can be reached.
      const recipients = subscribed.filter((r) => !isUnmailableAddress(r.email));
      if (recipients.length === 0) {
        const status =
          subscribed.length > 0
            ? 'skipped_unmailable'
            : (await digestMemberCount(db, workspace.id)) === 0
              ? 'skipped_no_members'
              : 'skipped_no_recipients';
        summary[status].push(workspace.id);
        await logDelivery(db, {
          workspaceId: workspace.id,
          edition: opts.edition,
          periodEnd,
          recipient: NO_RECIPIENT,
          status,
          error: null,
          attemptedAt: opts.asOf,
        });
        // The alerts that fired reached nobody, and the reason is the same one.
        await logAlerts(db, workspace.id, notices, NO_RECIPIENT, false, null, opts.asOf);
        for (const notice of notices) {
          await logAlertDelivery(db, {
            checkId: notice.checkId,
            workspaceId: workspace.id,
            recipient: NO_RECIPIENT,
            transition: notice.transition,
            status: status === 'skipped_unmailable' ? 'skipped_unmailable' : 'skipped_no_recipients',
            error: null,
            attemptedAt: opts.asOf,
          });
        }
        continue;
      }
      summary.workspaces += 1;

      for (const recipient of recipients) {
        if (await alreadyDelivered(db, workspace.id, opts.edition, periodEnd, recipient.email)) {
          summary.skipped_already_sent += 1;
          continue;
        }
        // An alert already delivered to this person for this check is dropped
        // from THIS message rather than repeated — the same contract, one level
        // down, so a retry after a partial night cannot re-alert anybody.
        const pending: AlertNotice[] = [];
        for (const notice of alertsOn.has(recipient.user_id) ? notices : []) {
          if (!(await alertAlreadyNotified(db, notice.checkId, recipient.email))) pending.push(notice);
        }
        if (recipient.category === 'urgent_alerts' && pending.length === 0) continue;
        const rowsForThisPerson = [
          ...pending.map((n) => n.row),
          ...alertRows.filter((r) => r.kind === 'unchecked'),
        ];

        const url = unsubscribeUrl(origin, workspace.id, recipient.user_id, recipient.category);
        const ctx = {
          origin,
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          site: siteLabel(workspace),
          reportZone: workspace.report_timezone ?? 'UTC',
          unsubscribeUrl: url,
          alerts: rowsForThisPerson,
          alertsJudged,
          // S20. Weekly only, and the same window the briefing already reads
          // its stored digests over — a Search block covering a different
          // seven days from the rest of the email is a paragraph nobody can
          // reconcile with the one above it.
          seo: opts.edition === 'weekly' ? seo : null,
          blocks,
        };
        const email =
          opts.edition === 'weekly'
            ? renderWeeklyEmail(digests, ctx)
            : renderDailyEmail(digests[digests.length - 1]!, ctx);

        // The provider contract says it never throws; this catch exists for the
        // case where it does anyway. Either way the failure is OURS to record,
        // and the stored digest is already safe.
        let result: { ok: true } | { ok: false; error: string };
        try {
          result = await provider.send({
            to: recipient.email,
            subject: email.subject,
            text: email.text,
            html: email.html,
            unsubscribeUrl: url,
            log: { lane: 'digest', workspaceId: workspace.id, userId: recipient.user_id },
          });
        } catch (cause) {
          result = { ok: false, error: `we could not send this briefing: ${String(cause)}` };
        }

        await logDelivery(db, {
          workspaceId: workspace.id,
          edition: opts.edition,
          periodEnd,
          recipient: recipient.email,
          status: result.ok ? 'sent' : 'failed',
          error: result.ok ? null : result.error,
          attemptedAt: opts.asOf,
        });
        await logAlerts(
          db,
          workspace.id,
          pending,
          recipient.email,
          result.ok,
          result.ok ? null : result.error,
          opts.asOf,
        );
        if (result.ok) summary.sent += 1;
        else summary.failed += 1;
      }
    } catch (cause) {
      // [removed when published: a note that named a real site or a private business detail]
      // in production with "(no attempt recorded)" as the only trace, and the
      // real reason never reached a log a human would read after the fact.
      console.error(`[cvl-digest] workspace ${workspace.id} errored:`, cause);
      summary.errored.push(workspace.id);
    }
  }

  return summary;
}
