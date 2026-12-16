import type { PgDriver } from './driver';
import type { EmailMessage, EmailSendResult } from './digest-email-provider';
import type { TransactionalMessage, TransactionalSendResult } from './transactional-email';
import type { EmailCategory } from './email-prefs';
import { sendReadyForYou } from './ready-notices';
import { sendReviewEmails } from './review-emails';
import { isUnmailableAddress } from './digest-email-store';
import { unsubscribeUrl } from './digest-unsubscribe';
import { renderNothingArrivedEmail, renderTagSendingEmail } from './install-email-templates';
import {
  renderMeterEmail,
  renderPaymentFailedEmail,
  renderPlanCancelledEmail,
  renderPlanChangedEmail,
  renderPlanStartedEmail,
  renderQuietAccountEmail,
} from './billing-email-templates';
import { getWorkspacePlan } from './workspace-plan';
import { PAID_PLANS_OPEN } from './paid-plans';
import { accountUsageMonth, onExtraVisits, previousMonth, usageMeters, utcMonth } from './usage-counters';
import type { RenderedEmail } from './w7-email';
import { priceNoticeSender, sendDuePriceNotices } from './price-book-notices';
import { EXTRA_VISITS_USD_PER_1000, PRO_STEPS, pricingV2On } from './pricing-v2';
import { getAutoScaleCap } from './auto-scale';
import { sendAutoScaleNotices, type AutoScaleKind } from './auto-scale-notices';
import { sendLimit80Notices, sendMonthlyLimitNotices, type MonthlyLimitKind } from './monthly-limit-notice';
import { siteLabel } from './site-label';
import { sendAuditReadyNotices } from './audit-ready-notice';
import { limitAlertsOn, sendLimitAlerts } from './limit-alerts';
import { sendReoffers, sendTrialEmails, trialEmailsOn, type TrialKind } from './trial-emails';

/**
 * The lifecycle sweep (2026-10-11): the sender four built templates never had.
 * Runs every five minutes from `scripts/lifecycle-email.ts`.
 *
 *   tag_sending      a workspace under 14 days old whose first event arrived in the last 2 days
 *   nothing_arrived  a workspace 1–7 days old that has never received an event (from one day: owner, 17 Nov, CVL-964)
 *   plan_* / payment_failed   one per `stripe_events` row since BILLING_NOTICES_FROM
 *   meter_near / meter_over   a visits or pages meter at 80% / at its limit (0270, spec §5.5) —
 *                    once per meter per month, only while quotas are enforced (PAID_PLANS_OPEN)
 *   price notices    a price book move's notice and reminder, once each when due (0256,
 *                    `price-book-notices.ts`; its own claim is the notice row's status)
 *
 * CLAIM, THEN SEND. Each mail inserts its `lifecycle_email_log` row first and
 * sends only when the insert won; a second pass, or two passes at once, finds
 * the row and sends nothing. A failed send keeps its row (outcome 'failed') and
 * is not retried — one missed notice beats a notice every five minutes.
 *
 * THE ONE EXCEPTION IS THE QUIET-ACCOUNT NOTICE, because a deletion date hangs
 * on it: only a claim whose outcome is 'sent' counts as the owner being told,
 * and a 'failed' claim is taken again on the next pass (the UPDATE that re-takes
 * it is conditional, so two passes cannot both win). The transactional lane's
 * idempotency key keeps a send that landed but answered late from going twice.
 *
 * WHO: install notices go to members still subscribed to Convertlyft mail
 * (`digest_recipient_emails`) with a one-click unsubscribe. (CVL-448: the credit
 * notices are gone — credits are a hidden cost meter, never mailed.) Billing
 * notices go to owners whatever their mail preference, on the transactional
 * lane — a failed payment is an account notice, not a list. So do contractual
 * price-change notices (owner sign-off 2026-10-14, §10a widened to them and
 * nothing else), to the billing account's owner.
 */

/** Stripe rows before this were never promised a mail; the sweep must not mail history. */
export const BILLING_NOTICES_FROM = '2026-10-11T00:00:00Z';

/**
 * 0269 / spec §8.4c — QUIET FREE ACCOUNTS: no visit on any site and no
 * sign-in by any member for QUIET_AFTER (365 days, owner 2026-10-14; was six
 * months), on Free with no subscription, older than QUIET_AFTER. One notice
 * (transactional, to the owners), then `delete_after` QUIET_GRACE_DAYS on; a
 * visit or a sign-in before then clears it; past it, the account is erased
 * through the admin module's one eraser (`deps.eraseAccount` — A10's runGdpr,
 * wired by the script, acting as 0307's system admin GDPR_SYSTEM_ACTOR_ID).
 * Without an eraser the due accounts are counted, never half-deleted by a
 * second tool.
 */
export const QUIET_AFTER = '365 days';
export const QUIET_GRACE_DAYS = 30;

export type LifecycleKind =
  | 'tag_sending'
  | 'nothing_arrived'
  | 'audit_ready' // CVL-872 S4c (0582)
  | 'plan_started'
  | 'plan_changed'
  | 'plan_cancelled'
  | 'payment_failed'
  | 'quiet_account'
  | 'meter_near'
  | 'meter_over'
  | 'auto_topup' // history only: auto top-up was removed (CVL-388 S30); the CHECK and old email_log rows keep it
  | AutoScaleKind
  | MonthlyLimitKind
  | TrialKind;

export interface SweepDeps {
  origin: string;
  now?: Date;
  /** Tests pass it; production reads the one switch (paid-plans.ts). Quotas off = no meter notice. */
  enforceQuotas?: boolean;
  /** The digest lane: requires an unsubscribe URL. */
  sendNotice: (m: EmailMessage) => Promise<EmailSendResult>;
  /** The transactional lane: no unsubscribe exists to forget. */
  sendTransactional: (m: TransactionalMessage) => Promise<TransactionalSendResult>;
  /** The admin module's eraser (A10 runGdpr) for an account past its date; absent = count it, erase nothing. */
  eraseAccount?: (accountId: string, reason: string) => Promise<{ ok: boolean; detail?: string }>;
  log?: (line: string) => void;
}

export interface QuietCounts {
  /** Quiet accounts found this pass. */
  quiet: number;
  /** Notices sent this pass. */
  noticed: number;
  /** delete_after set this pass (after a notice was sent, now or by an earlier pass). */
  scheduled: number;
  /** Quiet, told nothing and given no date, because no eraser is wired: the notice would promise a deletion nothing performs. */
  withheld: number;
  /** delete_after cleared this pass: the account is active again. */
  cleared: number;
  /** Past their date and still quiet. */
  due: number;
  erased: number;
  /** Due, with no eraser wired: left for the next pass, said out loud. */
  erase_pending: number;
}

export interface SweepCounts {
  sent: number;
  failed: number;
  skipped: number;
  quiet?: QuietCounts;
}

interface Recipient {
  user_id: string;
  email: string;
}

interface Workspace {
  id: string;
  name: string;
  site_url: string | null;
  created_at: string;
  /** CVL-872 S4c, the nothing_arrived read only: the site claimed a free scan. */
  audit?: boolean;
}

/**
 * Pricing v2 V8: whether the site's account is being deleted ("Delete everything", 0357), asked
 * through 0357's cvl_account_deleting — the only thing this cron's role may know about it. Before
 * 0357 is applied the function does not exist: the answer is false and the mail goes as it always
 * did. A sweep never fails for it.
 */
async function deletingAccount(db: PgDriver, workspaceId: string): Promise<boolean> {
  try {
    // Two statements: a call to a function that does not exist fails at parse time, whatever a CASE says.
    const [has] = await db.query<{ ok: boolean }>(`SELECT to_regprocedure('public.cvl_account_deleting(uuid)') IS NOT NULL AS ok`);
    if (!has?.ok) return false;
    const [r] = await db.query<{ deleting: boolean | null }>('SELECT public.cvl_account_deleting($1::uuid) AS deleting', [workspaceId]);
    return r?.deleting === true;
  } catch {
    return false;
  }
}

export async function runLifecycleSweep(db: PgDriver, deps: SweepDeps): Promise<SweepCounts> {
  const now = deps.now ?? new Date();
  const at = now.toISOString();
  const base = deps.origin.replace(/\/$/, '');
  const room = (route: string, ws: string) => `${base}/app/#/${route}?ws=${encodeURIComponent(ws)}`;
  const counts: SweepCounts = { sent: 0, failed: 0, skipped: 0 };

  /**
   * Claim the row; send only if this pass won it; record what the provider said.
   * Answers what this recipient's claim now says: sent or failed by this pass,
   * `already_sent` by an earlier one, or `held` (claimed and unsent elsewhere, or
   * failed and not retried). With `retryFailed`, a failed claim is taken again.
   */
  async function deliver(
    ws: string,
    to: Recipient,
    kind: LifecycleKind,
    key: string,
    send: () => Promise<EmailSendResult | TransactionalSendResult>,
    retryFailed = false,
  ): Promise<'sent' | 'failed' | 'already_sent' | 'held'> {
    // CVA-10: an address no mail can reach (a reserved domain, a shop's internal identity) is never
    // sent to: the provider would accept it, log it sent, and bounce it.
    if (isUnmailableAddress(to.email)) {
      counts.skipped++;
      return 'held';
    }
    let claimed = await db.query<{ kind: string }>(
      `INSERT INTO lifecycle_email_log (workspace_id, user_id, kind, key)
            VALUES ($1::uuid, $2::uuid, $3, $4)
       ON CONFLICT DO NOTHING RETURNING kind`,
      [ws, to.user_id, kind, key],
    );
    if (claimed.length === 0) {
      const [prior] = await db.query<{ outcome: string | null }>(
        `SELECT outcome FROM lifecycle_email_log
          WHERE workspace_id = $1::uuid AND user_id = $2::uuid AND kind = $3 AND key = $4`,
        [ws, to.user_id, kind, key],
      );
      if (prior?.outcome === 'sent') {
        counts.skipped++;
        return 'already_sent';
      }
      if (prior?.outcome !== 'failed' || !retryFailed) {
        counts.skipped++;
        return 'held';
      }
      claimed = await db.query<{ kind: string }>(
        `UPDATE lifecycle_email_log SET outcome = NULL, provider_id = NULL, error = NULL, claimed_at = now()
          WHERE workspace_id = $1::uuid AND user_id = $2::uuid AND kind = $3 AND key = $4 AND outcome = 'failed'
          RETURNING kind`,
        [ws, to.user_id, kind, key],
      );
      if (claimed.length === 0) {
        counts.skipped++;
        return 'held';
      }
    }
    let result: EmailSendResult | TransactionalSendResult;
    try {
      result = await send();
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    await db.exec(
      `UPDATE lifecycle_email_log SET outcome = $5, provider_id = $6, error = $7
        WHERE workspace_id = $1::uuid AND user_id = $2::uuid AND kind = $3 AND key = $4`,
      [ws, to.user_id, kind, key, result.ok ? 'sent' : 'failed', result.ok ? (result.id ?? null) : null,
        result.ok ? null : result.error.slice(0, 500)],
    );
    if (result.ok) {
      counts.sent++;
      return 'sent';
    }
    counts.failed++;
    deps.log?.(`lifecycle-email: ${kind} for ${ws} failed: ${result.error.slice(0, 200)}`);
    return 'failed';
  }

  const subscribed = (ws: string) =>
    db.query<Recipient>('SELECT user_id::text, email FROM digest_recipient_emails($1::uuid)', [ws]);
  // CVL-388 S22: the getting-started mails follow their own switch (0391), and their link stops only them.
  const gettingStarted = (ws: string) =>
    db.query<Recipient>(`SELECT user_id::text, email FROM email_recipients($1::uuid, 'getting_started')`, [ws]);
  const owners = (ws: string) =>
    db.query<Recipient>('SELECT user_id::text, email FROM workspace_owner_emails($1::uuid)', [ws]);

  async function notice(ws: Workspace, to: Recipient, kind: LifecycleKind, key: string, render: (unsub: string) => RenderedEmail, category?: EmailCategory) {
    const unsub = unsubscribeUrl(base, ws.id, to.user_id, category);
    await deliver(ws.id, to, kind, key, () => {
      const r = render(unsub);
      return deps.sendNotice({ to: to.email, subject: r.subject, text: r.text, html: r.html, unsubscribeUrl: unsub });
    });
  }

  // --- the tag is sending --------------------------------------------------
  const sending = await db.query<Workspace>(
    `SELECT w.id::text, w.name, w.site_url, w.created_at::text FROM workspaces w
      WHERE w.created_at > $1::timestamptz - interval '14 days'
        AND EXISTS (SELECT 1 FROM events_v2 e WHERE e.workspace_id = w.id)
        AND NOT EXISTS (SELECT 1 FROM events_v2 e WHERE e.workspace_id = w.id
                          AND e.received_at < $1::timestamptz - interval '2 days')`,
    [at],
  );
  for (const ws of sending) {
    for (const to of await gettingStarted(ws.id)) {
      await notice(ws, to, 'tag_sending', '', (unsub) =>
        renderTagSendingEmail({ workspaceName: siteLabel(ws), siteUrl: ws.site_url, dashboardUrl: `${base}/app/#/?ws=${encodeURIComponent(ws.id)}`,unsubscribeUrl: unsub }), 'getting_started');
    }
  }

  // --- nothing has arrived -------------------------------------------------
  const silent = await db.query<Workspace>(
    `SELECT w.id::text, w.name, w.site_url, to_char(w.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created_at,
            EXISTS (SELECT 1 FROM seo_audit_runs r WHERE r.workspace_id = w.id AND r.source = 'free-scan') AS audit
       FROM workspaces w
      WHERE w.created_at <= $1::timestamptz - interval '1 day'
        AND w.created_at > $1::timestamptz - interval '7 days'
        AND NOT EXISTS (SELECT 1 FROM events_v2 e WHERE e.workspace_id = w.id)`,
    [at],
  );
  for (const ws of silent) {
    for (const to of await gettingStarted(ws.id)) {
      await notice(ws, to, 'nothing_arrived', '', (unsub) =>
        renderNothingArrivedEmail({
          workspaceName: siteLabel(ws),
          siteUrl: ws.site_url,
          installUrl: room('setup', ws.id),
          installedDate: ws.created_at,
          unsubscribeUrl: unsub,
          auditSignUp: ws.audit === true, // CVL-872 S4c: an audit sign-up's own words
        }), 'getting_started');
    }
  }

  // --- the site audit is ready (CVL-872 S4c, audit-ready-notice.ts) ------------
  await sendAuditReadyNotices({ db, at, recipients: gettingStarted, room,
    notice: (ws, to, render) => notice(ws, to, 'audit_ready', '', render, 'getting_started') });

  // --- the meters at 80% and at the limit (0270, spec §5.5) ---------------------
  // One account, one notice per meter per month, to its subscribed owners,
  // through the account's oldest site (the meters are the account's). ONLY
  // WHILE QUOTAS ARE ENFORCED (the one switch): closed, no meter has a quota
  // and nothing would be sent. The month's figures are READ, never recounted
  // here — the usage-counters job and the panel's read keep them fresh; a
  // five-minute sweep that recounted every account would be the heaviest
  // query in the system for a notice that fires once a month.
  if (deps.enforceQuotas ?? PAID_PLANS_OPEN) {
    const month = utcMonth(now);
    const metered = await db.query<Workspace & { account_id: string }>(
      `SELECT a.id::text AS account_id,
              (array_agg(w.id ORDER BY w.created_at, w.id))[1]::text AS id,
              (array_agg(w.name ORDER BY w.created_at, w.id))[1] AS name,
              (array_agg(w.site_url ORDER BY w.created_at, w.id))[1] AS site_url,
              min(w.created_at)::text AS created_at
         FROM billing_accounts a JOIN workspaces w ON w.billing_account_id = a.id
        WHERE a.plan IS NOT NULL AND a.suspended_at IS NULL GROUP BY a.id ORDER BY 1`,
    );
    for (const ws of metered) {
      // A suspended account (above) or one being deleted is sent no billing mail (Orch #1799 r1).
      if (await deletingAccount(db, ws.id)) continue;
      const current = await accountUsageMonth(db, ws.account_id, month);
      if (!current) continue;
      const plan = await getWorkspacePlan(db, ws.id);
      const previous = await accountUsageMonth(db, ws.account_id, previousMonth(month));
      const meters = usageMeters({ plan: plan.entitlements, usage: current, prevMonthVisits: previous?.visits ?? 0, enforce: true });
      const ownerList = await owners(ws.id);
      const ownerIds = new Set(ownerList.map((o) => o.user_id));
      const recipients = (await subscribed(ws.id)).filter((r) => ownerIds.has(r.user_id));
      // CVL-592 (S8): on extra visits, the visits meter on the top step names extra visits and the monthly limit. The one
      // test is onExtraVisits, the replay door's too (owner Q74), so the email and the pause always agree.
      const extra = (await onExtraVisits(db, ws.id))
        ? { top: PRO_STEPS.at(-1)!.visits, rate: EXTRA_VISITS_USD_PER_1000, limit: await getAutoScaleCap(db, ws.id) }
        : null;
      for (const meter of ['visits', 'pages'] as const) {
        const m = meters[meter];
        if (m.quota === null || m.state === 'ok') continue;
        const kind: LifecycleKind = m.state === 'near' ? 'meter_near' : 'meter_over';
        for (const to of recipients) {
          await notice(ws, to, kind, `${meter}:${month}`, (unsub) =>
            renderMeterEmail({
              workspaceName: siteLabel(ws),
              meter,
              used: m.used,
              quota: m.quota as number,
              percent: m.percent ?? 0,
              state: m.state === 'near' ? 'near' : m.state === 'double' ? 'double' : 'over',
              billingUrl: room('billing', ws.id),
              unsubscribeUrl: unsub,
              v2: pricingV2On(),
              extra,
            }));
        }
      }
      // CVL-388 S39: the bell item for both meters, and email + bell for each allowance (limit-alerts.ts).
      if (limitAlertsOn()) {
        await sendLimitAlerts({ db, site: { id: ws.id, label: siteLabel(ws) }, month, billingUrl: room('billing', ws.id), meters, owners: ownerList, recipients,
          email: (to, kind, key, render) => notice(ws, to, kind, key, render) });
      }
    }
  }

  // Pricing v2 V5: auto-scale's four notices (auto-scale-notices.ts). Its own try (CVL-588 S7, 0511): a read the
  // cron role lacks is counted and logged, never thrown out of the sweep.
  if (pricingV2On() && (deps.enforceQuotas ?? PAID_PLANS_OPEN)) {
    try {
      await sendAutoScaleNotices({ db, now, owners, subscribed, billingUrl: (ws) => room('billing', ws), notice: (ws, to, kind, key, r) => notice(ws as Workspace, to, kind, key, r) });
    } catch (error) {
      counts.failed++;
      deps.log?.(`lifecycle-email: auto-scale notices failed: ${String(error).slice(0, 200)}`);
    }
  }

  // CVL-588 S7: the 500k step's one ask to set a monthly limit (monthly-limit-notice.ts), only while extra_visits is
  // on. Its own try, like the price notices: a read the cron role lacks must not stop the other mail.
  try {
    await sendMonthlyLimitNotices({ db, owners, subscribed, billingUrl: (ws) => room('billing', ws), notice: (ws, to, kind, key, r) => notice(ws as Workspace, to, kind, key, r), deleting: (ws) => deletingAccount(db, ws) });
  } catch (error) {
    counts.failed++;
    deps.log?.(`lifecycle-email: monthly limit notices failed: ${String(error).slice(0, 200)}`);
  }
  // CVL-592 (S8): 80% of the monthly limit, once a billing month (monthly-limit-notice.ts). Its own try, as above.
  try {
    await sendLimit80Notices({ db, month: utcMonth(now), owners, subscribed, billingUrl: (ws) => room('billing', ws), notice: (ws, to, kind, key, r) => notice(ws as Workspace, to, kind, key, r), deleting: (ws) => deletingAccount(db, ws) });
  } catch (error) {
    counts.failed++;
    deps.log?.(`lifecycle-email: 80% limit notices failed: ${String(error).slice(0, 200)}`);
  }

  // CVL-388 S37: the Pro trial's day-7, ending and ended emails (trial-emails.ts), dark until CVL_TRIAL_EMAILS=1.
  if (trialEmailsOn()) {
    const trialCtx = {
      db, now, base, gettingStarted, owners, siteLabel,
      notice: (ws, to, kind, key, render, category) => notice(ws, to, kind, key, render, category),
      account: (ws, to, kind, key, mail) => deliver(ws.id, to, kind, key, () =>
        deps.sendTransactional({ to: to.email, subject: mail.subject, text: mail.text, html: mail.html, idempotencyKey: `lifecycle:${kind}:${key}:${to.user_id}` })).then(() => undefined),
    } satisfies Parameters<typeof sendTrialEmails>[0];
    await sendTrialEmails(trialCtx);
    // The re-offer email follows this pass's limit emails (meter_over), so it runs after them: see the meter loop above.
    await sendReoffers(trialCtx);
  }

  // --- billing ---------------------------------------------------------------
  const events = await db.query<{ event_id: string; event_type: string; workspace_id: string; applied: string; name: string; site_url: string | null }>(
    `SELECT s.event_id, s.event_type, s.workspace_id::text, s.applied, w.name, w.site_url
       FROM stripe_events s JOIN workspaces w ON w.id = s.workspace_id
      WHERE s.applied IN ('plan', 'cancel', 'payment_failed')
        AND s.received_at >= $1::timestamptz
      ORDER BY s.received_at ASC`,
    [BILLING_NOTICES_FROM],
  );
  for (const ev of events) {
    const kind: LifecycleKind =
      ev.applied === 'cancel' ? 'plan_cancelled'
        : ev.applied === 'payment_failed' ? 'payment_failed'
          : ev.event_type === 'checkout.session.completed' ? 'plan_started' : 'plan_changed';
    const billingUrl = room('billing', ev.workspace_id);
    const plan = await getWorkspacePlan(db, ev.workspace_id);
    let rendered: RenderedEmail | null;
    // Pricing v2 V8: "You are on Free now" — what Free includes, and that tracking never stops. Not
    // to an owner whose plan ended because they pressed "Delete everything" (owner decision
    // 2026-10-16): they were told by the deletion email, and "you are on Free" would confuse them.
    if (kind === 'plan_cancelled') rendered = (await deletingAccount(db, ev.workspace_id)) ? null : renderPlanCancelledEmail({ workspaceName: siteLabel(ev), billingUrl, v2: pricingV2On() });
    else if (plan.stored === null || plan.stored === 'free') rendered = null; // nothing paid on file to name
    else {
      // Pricing v2 (V7): the step by its visits, in the glossary's words.
      const input = { workspaceName: siteLabel(ev), plan: plan.stored, interval: plan.interval, billingUrl, visits: plan.entitlements?.scaleVisits ?? null, v2: pricingV2On() };
      rendered = kind === 'payment_failed' ? renderPaymentFailedEmail(input)
        : kind === 'plan_started' ? renderPlanStartedEmail(input) : renderPlanChangedEmail(input);
    }
    if (rendered === null) {
      counts.skipped++;
      continue;
    }
    const mail = rendered;
    for (const to of await owners(ev.workspace_id)) {
      await deliver(ev.workspace_id, to, kind, ev.event_id, () =>
        deps.sendTransactional({
          to: to.email,
          subject: mail.subject,
          text: mail.text,
          html: mail.html,
          idempotencyKey: `lifecycle:${ev.event_id}:${to.user_id}`,
        }));
    }
  }

  // --- Shopify: a plan that ended (0366, V8) --------------------------------------
  // set_shop_plan (0355) audits every sync; shopify_plan_drops returns only paid -> free. One email
  // per drop. The shop's internal identity (shopIdentityEmail) is never a mailbox; deliver() skips it
  // (isUnmailableAddress, CVA-10). Isolated: before 0366 is applied the rest of the sweep still runs.
  try {
    const drops = await db.query<{ drop_id: string; workspace_id: string; name: string }>(
      'SELECT drop_id, workspace_id::text, name FROM public.shopify_plan_drops($1::timestamptz)',
      [BILLING_NOTICES_FROM],
    );
    for (const d of drops) {
      if (await deletingAccount(db, d.workspace_id)) continue;
      const mail = renderPlanCancelledEmail({ workspaceName: d.name, billingUrl: room('billing', d.workspace_id), shopify: true });
      for (const to of await owners(d.workspace_id)) {
        await deliver(d.workspace_id, to, 'plan_cancelled', `shopify:${d.drop_id}`, () =>
          deps.sendTransactional({ to: to.email, subject: mail.subject, text: mail.text, html: mail.html, idempotencyKey: `lifecycle:shopify:${d.drop_id}:${to.user_id}` }));
      }
    }
  } catch {
    counts.failed++;
  }

  // --- contractual price notices (0256; §10a widened 2026-10-14) ------------------
  // Isolated: a privilege the cron role lacks here must not stop the other notices
  // (0277: one missing grant failed every lifecycle mail). It counts as a failure.
  try {
    const pn = await sendDuePriceNotices(db, { now, send: priceNoticeSender(db, { origin: base, sendTransactional: deps.sendTransactional }) });
    counts.sent += pn.sent;
    counts.failed += pn.failed;
    counts.skipped += pn.skipped;
  } catch (error) {
    counts.failed++;
    deps.log?.(`lifecycle-email: price notices failed: ${String(error).slice(0, 200)}`);
  }

  // --- quiet Free accounts (0269, spec §8.4c) ----------------------------------
  const quiet = await db.query<{ account_id: string; workspace_id: string; workspace_name: string; delete_after: string | null }>(
    `SELECT account_id::text, workspace_id::text, workspace_name, delete_after::text
       FROM cvl_quiet_free_accounts($1::interval)`,
    [QUIET_AFTER],
  );
  const q: QuietCounts = { quiet: quiet.length, noticed: 0, scheduled: 0, withheld: 0, cleared: 0, due: 0, erased: 0, erase_pending: 0 };
  counts.quiet = q;
  const day = (d: Date): string => d.toISOString().slice(0, 10);
  for (const acct of quiet) {
    if (acct.delete_after === null) {
      if (!deps.eraseAccount) {
        // The notice names the day "this account, its sites and everything recorded
        // for them are removed". With no eraser wired nothing removes anything, so
        // nothing is promised: counted, told nothing, no date. The notice stands once
        // the script hands in the eraser.
        q.withheld++;
        continue;
      }
      // ONE NOTICE, THEN THE DATE. The claim key carries the month, so an account
      // that came back and went quiet again is told again, at most monthly.
      const deleteOn = new Date(now.getTime() + QUIET_GRACE_DAYS * 86_400_000);
      const key = `${acct.account_id}:${at.slice(0, 7)}`;
      let told = false;
      for (const to of await owners(acct.workspace_id)) {
        const outcome = await deliver(acct.workspace_id, to, 'quiet_account', key, () =>
          deps.sendTransactional({
            to: to.email,
            ...renderQuietAccountEmail({
              workspaceName: acct.workspace_name,
              deleteOn: day(deleteOn),
              signInUrl: `${base}/app/#/?ws=${encodeURIComponent(acct.workspace_id)}`,
            }),
            idempotencyKey: `lifecycle:quiet:${key}:${to.user_id}`,
          }), true);
        if (outcome === 'sent') q.noticed++;
        if (outcome === 'sent' || outcome === 'already_sent') told = true;
      }
      // The date is set only once an owner was told — a send that went through,
      // now or on an earlier pass. A claim that failed is not being told: the
      // account keeps no date and the claim is taken again next pass.
      if (told) {
        await db.exec('UPDATE billing_accounts SET delete_after = $2::timestamptz WHERE id = $1::uuid', [acct.account_id, deleteOn.toISOString()]);
        q.scheduled++;
      }
    } else if (new Date(acct.delete_after).getTime() <= now.getTime()) {
      q.due++;
      if (!deps.eraseAccount) {
        q.erase_pending++;
        continue;
      }
      try {
        const done = await deps.eraseAccount(acct.account_id, 'quiet account policy (pricing spec §8.4c)');
        if (done.ok) {
          q.erased++;
          // Hand-off for #530 (the admin module's eraser, A10): whether the billing row
          // itself survives an erase is the eraser's decision. If it does, its date is
          // cleared here, so an erased account is not handed over again every five minutes.
          await db.exec('UPDATE billing_accounts SET delete_after = NULL WHERE id = $1::uuid', [acct.account_id]);
        } else deps.log?.(`lifecycle-email: erase of quiet account ${acct.account_id} did not finish: ${(done.detail ?? '').slice(0, 200)}`);
      } catch (error) {
        deps.log?.(`lifecycle-email: erase of quiet account ${acct.account_id} failed: ${String(error).slice(0, 200)}`);
      }
    }
  }
  // Back from the quiet: a scheduled account that is no longer in the list keeps everything.
  const quietIds = new Set(quiet.map((a) => a.account_id));
  const scheduled = await db.query<{ id: string }>('SELECT id::text FROM billing_accounts WHERE delete_after IS NOT NULL');
  for (const s of scheduled) {
    if (quietIds.has(s.id)) continue;
    await db.exec('UPDATE billing_accounts SET delete_after = NULL WHERE id = $1::uuid', [s.id]);
    q.cleared++;
  }

  // The two blocks below send through the sweep's notice sender and count what it says.
  const countedSend = async (m: Parameters<typeof deps.sendNotice>[0]) => {
    const r = await deps.sendNotice(m);
    if (r.ok) counts.sent++;
    else counts.failed++;
    return r;
  };

  // --- Ready for you (CVL-388 S23, owner Q15b): a brief ready, a fix confirmed, or what is ready while
  // the person was away; at most one per site per day (ready-notices.ts). Its own try: a failure here
  // must not cost the sweep its other mail.
  try {
    const ready = await sendReadyForYou(db, { origin: base, sendEmail: countedSend });
    if (ready.waiting > 0) deps.log?.(`lifecycle-email: Ready for you: ${ready.waiting} waiting for tomorrow (one a day per site)`);
  } catch (error) {
    deps.log?.(`lifecycle-email: Ready for you failed: ${String(error).slice(0, 200)}`);
  }

  // --- Site reviews (CVL-519 S7c): a monthly review to every member with the switch on, a your-dates review (ready or
  // not made) to the member who asked; once each (review-emails.ts). Off unless site_reviews_email, or the site's own
  // site_reviews_email_ws_<id> (Q83). Its own try.
  try {
    await sendReviewEmails(db, { origin: base, sendEmail: countedSend });
  } catch (error) {
    deps.log?.(`lifecycle-email: site review emails failed: ${String(error).slice(0, 200)}`);
  }

  return counts;
}
