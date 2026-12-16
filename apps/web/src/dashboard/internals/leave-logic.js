// SETTINGS → LEAVE ANY TIME (pricing v2 V8; owner decisions 2026-10-16, Q14 + the #897 rulings).
// Every sentence the section prints, built from GET /connect/account alone so
// apps/web/tests/leave-logic.test.ts pins each one without a DOM. Pure, no React. The section only
// exists while the pricing v2 switch is on: the route answers 404 with it off, and nothing renders.

import { PRICING } from '../../../../../packages/db/src/owner-words';
import { TWO_STEP_SENTENCE } from './two-step';
import { longDate } from './settingsPage';

/** The words the owner types to confirm; the server checks the same ones. */
export const CONFIRM_WORD = { close: 'close', delete: 'delete' };

export const LEAVE_TITLE = PRICING.leaveAnyTime;

export const LEAVE_CAPTION =
  `${PRICING.neverStops} · ${PRICING.noSurprises} · ${PRICING.everything} · ${PRICING.leaveAnyTime}. ` +
  'Cancelling a paid plan moves you to Free, and tracking keeps running. Closing or deleting covers every site on this account.';

/** Owner ruling 2026-10-16, word for word: what "Delete everything" does to a paid plan. */
export const PLAN_ENDS_NOW = 'Your plan ends now. Nothing more is charged.';

const HOUR_MS = 3_600_000;

/** "2 days 5 hours" / "5 hours" / "less than an hour" until the deletion, from the server's dates. */
export function timeLeft(account, now = Date.now()) {
  if (!account?.delete_requested_at) return '';
  const end = Date.parse(account.delete_requested_at) + (account.grace_hours ?? 72) * HOUR_MS;
  const hours = Math.floor((end - now) / HOUR_MS);
  if (hours < 1) return 'less than an hour';
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  const h = `${rest} ${rest === 1 ? 'hour' : 'hours'}`;
  if (days === 0) return h;
  const d = `${days} ${days === 1 ? 'day' : 'days'}`;
  return rest ? `${d} ${h}` : d;
}

/** The close row's sentence for where the account stands. */
export function closeHelp(account) {
  const months = account?.keep_months ?? 12;
  if (account?.closed_at && !account?.deleting) {
    return `Closed on ${longDate(account.closed_at)}. Its sites are not recording, and its data is deleted on ${longDate(account.purge_after)} unless you reopen it.`;
  }
  return `Every site on this account stops recording. We keep its data for ${months} months, then delete it. You can reopen it any time before then.`;
}

/** The delete row's sentence: what goes; once pressed, how long is left to cancel. */
export function deleteHelp(account, now = Date.now()) {
  const hours = account?.grace_hours ?? 72;
  if (account?.deleting) {
    return account.can_cancel
      ? `Deleting everything in ${timeLeft(account, now)}. Your sites have stopped recording. Cancel before then and everything stays.`
      : 'Deleting everything now. It can no longer be cancelled.';
  }
  return (
    'Deletes this account, every site on it, everything recorded for them, and your sign-in. ' +
    `Your sites stop recording at once, and you have ${hours} hours to cancel; after that it cannot be undone. ` +
    'Billing records are kept with no name or address on them.'
  );
}

/** The confirm dialog's sentence for "Delete everything". A paid plan ends at the press. */
export function deleteConfirm(account) {
  const paid = account?.plan && account.plan !== 'free';
  return `${deleteHelp({ ...account, deleting: false })}${paid ? ` ${PLAN_ENDS_NOW}` : ''}`;
}

/** Why a press was refused, in the owner's words. Unknown answers say nothing changed. */
export function leaveProblem(status, body) {
  switch (body?.error) {
    case 'paid_plan_live':
      return 'Your paid plan is still on. Cancel it in Plans & billing first: you move to Free and tracking keeps running. Then you can close the account.';
    case 'billed_by_shopify':
      return 'This account is billed through Shopify. To leave, remove the Convertlyft app in your Shopify admin.';
    case 'already_deleting':
      return 'Everything on this account is already being deleted. Cancel it first to choose again.';
    case 'deletion_not_cancellable':
      return 'The time to cancel has passed; the deletion is under way.';
    case 'sign_in_again':
      return 'For your safety, sign in again, then press it once more. Nothing was changed.';
    case 'confirm_required':
      return 'Type the word shown to confirm. Nothing was changed.';
    case 'not_account_owner':
      return "Only the account's owner can close it or delete it.";
    case 'mfa_required':
      return TWO_STEP_SENTENCE;
    case 'plan_not_ended':
    case 'payment_not_configured':
      return 'We could not end your plan just now, so nothing was deleted. Try again in a moment.';
    default:
      return status === 0 ? "We couldn't reach Convertlyft. Nothing was changed; try again in a moment." : 'That did not go through. Nothing was changed; try again in a moment.';
  }
}
