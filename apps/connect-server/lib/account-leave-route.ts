import type http from 'node:http';
import type { BillingRouteDeps } from './billing-routes.ts';
import { canTakePayment } from './stripe-env.ts';
import { cancelSubscriptionNow } from './stripe-subscription.ts';
import { pricingV2On } from '../../../packages/db/src/pricing-v2.ts';
import { signedInRecently } from '../../../packages/db/src/account-session.ts';
import { getSubscriptionState } from '../../../packages/db/src/workspace-plan.ts';
import { getTransactionalEmailProvider, type TransactionalMessage, type TransactionalSendResult } from '../../../packages/db/src/transactional-email.ts';
import { renderDeletionScheduledEmail, siteMinute } from '../../../packages/db/src/leave-email-templates.ts';
import {
  CLOSED_KEEP_MONTHS,
  DELETE_GRACE_HOURS,
  deletionCancellable,
  graceEndsAt,
  hasSecondFactor,
  leaveRefusal,
  leaveState,
  reopenAccount,
  requestLeave,
  type LeaveMode,
} from '../../../packages/db/src/account-retention.ts';

/**
 * LEAVING IS EASY (pricing v2 V8; owner decisions 2026-10-16, Q14 + the #897 rulings) — Settings →
 * Leave any time.
 *
 *   GET  /connect/account?ws=…                         account owner -> where the account stands
 *   POST /connect/account/close  {ws, confirm:'close'}   account owner, fresh sign-in -> closed
 *   POST /connect/account/delete {ws, confirm:'delete'}  account owner, fresh sign-in -> deleted in 72 h
 *   POST /connect/account/reopen {ws}                    account owner -> open again / deletion cancelled
 *
 * BEHIND THE PRICING V2 SWITCH (CVL_PRICING_V2): off, every path here is 404 and Settings shows
 * nothing new — production is unchanged until V9.
 *
 * WHO. The billing account's own owner (billing_accounts.owner_user_id): closing or deleting acts on
 * every site of the account, so the site-level `owner` role is not enough. Every write also needs an
 * aal2 sign-in when that person has a verified authenticator (security review F3; the customer
 * mfaGate list is empty by owner ruling 2026-10-15, so this is checked here, per person). The two
 * destructive presses also need a sign-in from the last 15 minutes (the H3 rule) and the typed word.
 *
 * DELETE EVERYTHING (owner ruling 2026-10-16): the sites stop recording at the press; a paid Stripe
 * plan ends at the press (no refund, no proration — Stripe's own default for an immediate cancel);
 * the owner is emailed at once with the way to cancel; the account-retention job erases it once the
 * 72 hours have passed. "Reopen" inside the 72 hours cancels it.
 *
 * NOTHING IS ERASED HERE. The route records the request through 0357's definers (one admin audit-trail row
 * each); the erase is the admin module's one eraser in the account-retention job.
 */

export interface AccountLeaveDeps extends Pick<BillingRouteDeps, 'store' | 'readJson' | 'workspaceFrom' | 'requireRole' | 'stripe' | 'fetchImpl' | 'appBaseUrl'> {
  /** Injected in tests; production sends on the transactional lane. */
  sendEmail?: (m: TransactionalMessage) => Promise<TransactionalSendResult>;
  now?: () => Date;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const PATHS = new Set(['/connect/account', '/connect/account/close', '/connect/account/delete', '/connect/account/reopen']);

export async function handleAccountLeaveRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AccountLeaveDeps,
): Promise<boolean> {
  if (!PATHS.has(url.pathname)) return false;
  const method = req.method ?? 'GET';
  const isRead = url.pathname === '/connect/account';
  if (isRead ? method !== 'GET' : method !== 'POST') return false;
  if (!pricingV2On()) {
    json(res, 404, { error: 'not_found' });
    return true;
  }
  const now = deps.now?.() ?? new Date();

  const body = isRead ? null : await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) {
    json(res, 400, { error: 'bad_workspace' });
    return true;
  }
  const authz = await deps.requireRole(req, ws, 'owner');
  if (!authz.ok) {
    json(res, authz.status, { error: authz.error });
    return true;
  }
  // The connect store is the db package's driver at run time (billing-routes.ts passes it the same way).
  const store = deps.store as never;
  const state = await leaveState(store, ws);
  if (state === null || state.ownerUserId === null || state.ownerUserId !== authz.account.userId) {
    json(res, 403, { error: 'not_account_owner' });
    return true;
  }
  const actor = authz.account.userId;

  if (isRead) {
    json(res, 200, {
      account: {
        closed_at: state.closedAt,
        purge_after: state.purgeAfter,
        deleting: state.deleteRequestedAt !== null,
        delete_requested_at: state.deleteRequestedAt,
        can_cancel: deletionCancellable(state, now),
        keep_months: CLOSED_KEEP_MONTHS,
        grace_hours: DELETE_GRACE_HOURS,
        plan: state.plan ?? 'free',
        close_refused: leaveRefusal(state, 'close'),
        delete_refused: leaveRefusal(state, 'delete_now'),
      },
    });
    return true;
  }

  // F3: a person with an authenticator confirms it for this sign-in before any of these writes.
  if (authz.account.aal !== 'aal2' && (await hasSecondFactor(store, actor))) {
    json(res, 403, { error: 'mfa_required' });
    return true;
  }

  if (url.pathname === '/connect/account/reopen') {
    const reopened = await reopenAccount(store, state.accountId, actor);
    if (reopened) json(res, 200, { ok: true, cancelled_deletion: state.deleteRequestedAt !== null });
    else json(res, 409, { error: state.deleteRequestedAt ? 'deletion_not_cancellable' : 'not_closed' });
    return true;
  }

  const mode: LeaveMode = url.pathname === '/connect/account/close' ? 'close' : 'delete_now';
  if (!signedInRecently(authz.account)) {
    json(res, 401, { error: 'sign_in_again' });
    return true;
  }
  if (body?.confirm !== (mode === 'close' ? 'close' : 'delete')) {
    json(res, 400, { error: 'confirm_required' });
    return true;
  }
  const refused = leaveRefusal(state, mode);
  if (refused !== null) {
    json(res, 409, { error: refused });
    return true;
  }
  if (mode === 'close' && state.closedAt !== null) {
    json(res, 200, { ok: true, closed_at: state.closedAt, purge_after: state.purgeAfter });
    return true;
  }

  // Owner ruling: "Your plan ends now. Nothing more is charged." A Stripe subscription on file is
  // ended BEFORE anything is recorded; if Stripe cannot be asked, nothing changes.
  let planEnded = false;
  if (mode === 'delete_now') {
    const subscriptionId = (await getSubscriptionState(store, ws)).subscriptionId;
    if (subscriptionId !== null && state.plan !== null && state.plan !== 'free') {
      if (!canTakePayment(deps.stripe)) {
        json(res, 503, { error: 'payment_not_configured' });
        return true;
      }
      const ended = await cancelSubscriptionNow(deps.stripe, subscriptionId, deps.fetchImpl);
      if (!ended.ok) {
        json(res, 502, { error: 'plan_not_ended', detail: ended.detail });
        return true;
      }
      planEnded = true;
    }
  }

  const purgeAfter = await requestLeave(store, state.accountId, actor, mode);
  if (mode === 'close') {
    json(res, 200, { ok: true, purge_after: purgeAfter });
    return true;
  }

  // The email, straight away, with the way back. A failed send does not undo the request: the
  // owner pressed it with the dates in front of them, and Settings shows it with its Cancel button.
  const after = await leaveState(store, ws);
  const site = (await deps.store.query<{ name: string; report_timezone: string | null }>('SELECT name, report_timezone FROM workspaces WHERE id = $1', [ws]))[0];
  const deleteOn = siteMinute(graceEndsAt(after?.deleteRequestedAt ?? now.toISOString()), site?.report_timezone ?? 'UTC');
  const base = deps.appBaseUrl.replace(/\/$/, '');
  const mail = renderDeletionScheduledEmail({
    workspaceName: site?.name ?? 'your site',
    deleteOn,
    graceHours: DELETE_GRACE_HOURS,
    cancelUrl: `${base}/app/#/settings?ws=${encodeURIComponent(ws)}&section=leave`,
    planEnded,
  });
  const send = deps.sendEmail ?? ((m: TransactionalMessage) => getTransactionalEmailProvider().send({ ...m, log: { lane: 'account', workspaceId: ws, userId: actor } }));
  let emailed = false;
  try {
    emailed = (await send({
      to: authz.account.email,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      idempotencyKey: `account-delete:${state.accountId}:${after?.deleteRequestedAt ?? ''}`,
    })).ok;
  } catch {
    emailed = false;
  }
  json(res, 200, { ok: true, purge_after: purgeAfter, deleting: true, plan_ended: planEnded, emailed });
  return true;
}
