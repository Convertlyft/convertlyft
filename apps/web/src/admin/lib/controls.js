// Account controls + Jobs & crawls — the pure half (admin module A7; decisions
// §1.2, §4, §6.3; Q9, Q10, R16). Builds the bodies the routes read and says
// what each action does before the tick. Nothing here decides; the server does.

/** The id each action aims at. */
const TARGET = {
  suspend_soft: 'billing_account_id', suspend_lock: 'billing_account_id', unsuspend: 'billing_account_id',
  pause_ingest: 'workspace_id', resume_ingest: 'workspace_id', view_as: 'workspace_id', amend_start: 'workspace_id',
  revoke_token: 'token_id', mfa_reset: 'user_id',
};
const ID_OF = { billing_account_id: 'accountId', workspace_id: 'workspaceId', token_id: 'tokenId', user_id: 'userId' };

/** The body for POST /api/admin/controls. */
export function controlBody(action, target, reason, confirmed) {
  const field = TARGET[action];
  return { action, confirm: confirmed === true, reason: String(reason ?? '').trim(), [field]: target[ID_OF[field]] };
}

/** Lock, amend and the two-step reset are parked and run only after a fresh authenticator code. */
export const needsStepUpAction = (action) => ['suspend_lock', 'amend_start', 'mfa_reset'].includes(action);

/** What the tick confirms, said before it is ticked. */
export const ACTION_COPY = {
  suspend_soft: {
    title: 'Suspend',
    confirm: 'Stops paid work, changes and API/MCP access for every site of this account. Dashboards stay readable and data keeps being collected. Stripe billing is not touched.',
  },
  suspend_lock: {
    title: 'Suspend + lock',
    confirm: 'Stops everything: dashboards, data collection on every site, paid work and API/MCP. Every open API/MCP token is revoked, and revoked tokens do not come back when the lock is lifted. Stripe billing is not touched.',
  },
  unsuspend: { title: 'Lift suspension', confirm: 'Lifts the suspension and re-opens data collection the lock paused. Revoked tokens stay revoked.' },
  pause_ingest: { title: 'Pause ingest', confirm: 'Stops recording visits, heatmaps and replays for this site. The customer sees a notice. Data not recorded cannot be recovered.' },
  resume_ingest: { title: 'Resume ingest', confirm: 'Starts recording this site again.' },
  revoke_token: { title: 'Revoke token', confirm: 'Revokes this API/MCP token now. It cannot be restored; the customer mints a new one.' },
  view_as: { title: 'View as (read-only)', confirm: 'Opens a 30-minute read-only view of this site in a new tab, as you. Nothing can be changed from it. The grant is recorded.' },
  mfa_reset: {
    title: 'Reset two-step sign-in',
    confirm: 'Removes every authenticator on this person’s sign-in and deletes their recovery codes, so they can sign in with their password alone and set two-step sign-in up again. They are emailed that support reset it. Only for someone who lost their phone and has no recovery codes.',
  },
  amend_start: { title: 'Amend mode', confirm: 'Opens a 15-minute window to change this site’s name, address or heatmap setting as Convertlyft support. Every change is audited and the customer sees a notice. Nothing that spends credits or touches billing.' },
};

/** Amend mode's allowlist, mirrored from staging/api/_lib/admin-amend.mjs AMEND_OPS. */
export const AMEND_FIELDS = {
  'workspace.rename': { label: 'Site name', input: (v) => ({ name: String(v ?? '').trim() }) },
  'workspace.site_url': { label: 'Site address', input: (v) => ({ site_url: String(v ?? '').trim() }) },
  'workspace.heatmap': { label: 'Heatmap collection (on / off)', input: (v) => ({ enabled: String(v).trim().toLowerCase() === 'on' }) },
};

/** The body for POST /api/admin/amend, or null for an op off the allowlist. */
export function amendBody(grantId, op, value) {
  const f = Object.hasOwn(AMEND_FIELDS, op) ? AMEND_FIELDS[op] : null;
  return f ? { grant_id: grantId, op, input: f.input(value) } : null;
}

/** A workspace's state as chips. Label and colour travel together. */
export function stateChips(w) {
  const chips = [];
  if (w?.suspend_kind === 'lock') chips.push({ label: 'Locked', tone: 'broken' });
  else if (w?.suspend_kind === 'soft') chips.push({ label: 'Suspended', tone: 'warn' });
  if (w?.ingest_disabled_at) chips.push({ label: w.ingest_disabled_source === 'lock' ? 'Ingest paused (lock)' : 'Ingest paused', tone: 'warn' });
  return chips.length ? chips : [{ label: 'Active', tone: 'win' }];
}

/** Only a failed spider crawl nobody re-ran yet can be re-run from here. */
export const crawlRerunnable = (c) => c?.status === 'failed' && c?.provider === 'spider' && c?.rerun_started !== true;

const ERRORS = {
  confirm_required: 'Tick the box to confirm.',
  reason_required: 'A reason is required (up to 500 characters).',
  bad_target: 'That target is not valid.',
  super_admin_required: 'Only a super admin can do this.',
  step_up_required: 'Confirm with your authenticator first (the last code is older than 15 minutes).',
  nonce_used_or_expired: 'That confirmation expired or was already used. Start again.',
  already_suspended: 'The account is already suspended that way.',
  not_suspended: 'The account is not suspended.',
  already_paused: 'Ingest is already paused.',
  not_paused: 'Ingest is not paused.',
  account_locked: 'The account is locked: lift the lock to resume this site’s ingest.',
  unknown_or_revoked_token: 'That token does not exist or is already revoked.',
  view_as_not_configured: 'View-as is not configured: VIEW_AS_SIGNING_KEY is not set on this deployment.',
  op_not_allowed: 'That change is not on the amend allowlist.',
  amend_window_closed: 'The amend window is closed. Open a new one.',
  bad_input: 'That value is not valid for this field.',
  not_a_failed_crawl: 'Only a failed crawl can be re-run.',
  already_rerun: 'This crawl was already re-run.',
  start_refused: 'The crawl could not be started.',
  unknown_user: 'That person does not exist.',
  not_enrolled: 'This person has no two-step sign-in to reset.',
  auth_unreachable: 'Not reset: the sign-in service could not be reached. Nothing was removed.',
  factor_delete_failed: 'Not reset: the sign-in service refused to remove an authenticator (any before it are already gone). Recovery codes were kept and no email was sent. Try again.',
  auth_admin_not_configured: 'Not reset: SUPABASE_SERVICE_ROLE_KEY is not set on this deployment.',
};

export const controlErrorText = (code) => ERRORS[code] ?? `Refused (${code}).`;

const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The result line after a two-step reset: what was removed, and whether the email went. */
export function mfaResetResultText(r) {
  const head = `Two-step sign-in reset: ${plural(r.factorsRemoved, 'authenticator')} removed, ${plural(r.recoveryCodesRemoved, 'recovery code')} deleted.`;
  return r.notice?.sent ? `${head} The customer was emailed.` : `${head} The email to the customer was NOT sent (${r.notice?.error ?? 'unknown'}).`;
}
