// Tab 4, Usage & credits — the pure half (admin module A2; decisions §1.2,
// §6.2, R10). Builds the request the preview route reads, and says in one
// line each what a preview will do and why a request was refused. Every
// figure comes from the server's answer; nothing here computes a balance.

const n = (v) => Number(v).toLocaleString('en-US');

/** The body for POST /api/admin/credits/preview, from the form's fields. */
export function creditRequestBody(form) {
  const base = { kind: form.kind, billing_account_id: form.accountId, reason: String(form.reason ?? '').trim() };
  const credits = String(form.credits ?? '').trim() === '' ? null : Number(form.credits);
  if (form.kind === 'grant') {
    return { ...base, credits, expires_on: form.expiresOn ? form.expiresOn : null };
  }
  const grantId = form.grantId ? form.grantId : null;
  return { ...base, credits, grant_id: grantId, allow_negative: grantId === null && form.allowNegative === true };
}

/** What the previewed action does, in one sentence, from the server's preview. */
export function previewLine(preview) {
  if (!preview?.ok) return null;
  const e = preview.entry;
  const what = e.entryType === 'promo'
    ? `Adds ${n(e.amount)} credits${e.expiresAt ? `, expiring at the first monthly refill on or after ${e.expiresAt.slice(0, 10)} (UTC)` : ', with no expiry'}.`
    : `Removes ${n(-e.amount)} credits${e.clawbackOf ? ' from what is left of the chosen grant' : ''}.`;
  return `Balance ${n(preview.before)} → ${n(preview.after)}. ${what}`;
}

const ERRORS = {
  bad_kind: 'Choose grant or clawback.',
  bad_account: 'That is not a billing account.',
  reason_required: 'A reason is required (up to 500 characters).',
  bad_credits: 'Credits must be a positive whole number.',
  bad_expiry: 'The expiry must be a date (YYYY-MM-DD).',
  bad_grant: 'That is not a grant on this account.',
  override_needs_general_clawback: 'Allow negative applies only to a general clawback. A linked one takes only what is left of the grant.',
  super_admin_required: 'Only a super admin may let a clawback take the balance below zero.',
  unknown_account: 'That billing account does not exist.',
  unknown_grant: 'That grant is not on this account.',
  nothing_to_claw_back: 'Nothing is left of that grant to claw back.',
  balance_at_or_below_zero: 'The balance is already at or below zero. Only a super admin override can take it lower.',
  step_up_required: 'Confirm with your authenticator first.',
  nonce_used_or_expired: 'That preview has expired or was already used. Preview again.',
};

/** The line for a refusal, by server code. */
export function creditErrorText(code) {
  return ERRORS[code] ?? 'The change was not made. Nothing was written.';
}

/** Which execute route runs a preview of this kind. */
export const executePath = (kind) => (kind === 'grant' ? '/api/admin/credits/grant' : '/api/admin/credits/clawback');

/** "Below zero" when the account has used more than it was granted; otherwise null. Credits never pause
 *  work (CVL-448), so this is a cost signal only. Label and colour travel together. */
export function accountStatus(row) {
  return Number(row?.balance) < 0 ? { label: 'Below zero', severity: 'warning' } : null;
}

/** A grant in the linked-clawback picker. */
export function grantOption(g) {
  const exp = g.expiresAt ? `, expires ${g.expiresAt.slice(0, 10)}` : '';
  return `${g.action} · ${n(g.remaining)} of ${n(g.credits)} left${exp}`;
}
