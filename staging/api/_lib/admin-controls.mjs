import { adminPool, AdminStoreUnavailable, audit } from './admin-store.mjs';

/**
 * Admin module A7 — account controls (decisions §1.2, §6.3; Q10, R16). Every
 * write here runs as `cvl_admin` inside the caller's transaction, beside its
 * admin_audit row (§7: DB-only actions audit in the same transaction).
 *
 *   suspend soft      billing_accounts.suspended_at/kind/reason; cvl_spend_block,
 *                     the token check and the role gates read it (0259).
 *   suspend + lock    the same, kind 'lock', plus: ingest paused on every site
 *                     of the account (source 'lock') and every open API/MCP
 *                     token revoked. Revocation is permanent; lifting the lock
 *                     does not bring tokens back (the confirm says so).
 *   unsuspend         clears it; re-opens only the ingest the lock closed.
 *   pause / resume    workspaces.ingest_disabled_at (source 'admin').
 *   revoke token      api_tokens.revoked_at.
 *   mfa reset         a customer's two-step sign-in (Q38): admin-mfa-reset.mjs.
 *
 * Each leaves the customer an account_notices line (the app-shell banner).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the customer's banner says. Plain words; no figure in any of them. */
export const NOTICE_TEXT = {
  paused: 'Convertlyft has paused data collection for this site, so visits are not being recorded. Write to support@convertlyft.example.',
  soft: 'Convertlyft has suspended this account. You can still read your dashboards; changes, paid work and API access are stopped. Write to support@convertlyft.example.',
  lock: 'Convertlyft has suspended and locked this account. Dashboards, data collection and API access are stopped. Write to support@convertlyft.example.',
};

/** The simple actions (tick + reason, no step-up). Lock and amend are parked. */
export const DIRECT_ACTIONS = ['suspend_soft', 'unsuspend', 'pause_ingest', 'resume_ingest', 'revoke_token'];
export const STEP_UP_ACTIONS = ['suspend_lock', 'amend_start', 'mfa_reset'];

/**
 * A control request, checked: { ok: true, action, target, reason } or { ok: false, error, field }.
 * Every action needs the tick (`confirm: true`) and a reason of 1–500 characters.
 */
export function readControlRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  const all = [...DIRECT_ACTIONS, ...STEP_UP_ACTIONS, 'view_as', 'end_view_as', 'end_amend'];
  if (!all.includes(b.action)) return { ok: false, error: 'bad_action', field: 'action' };
  if (b.action === 'end_view_as' || b.action === 'end_amend') {
    return UUID.test(String(b.id ?? '')) ? { ok: true, action: b.action, target: b.id, reason: null } : { ok: false, error: 'bad_id', field: 'id' };
  }
  if (b.confirm !== true) return { ok: false, error: 'confirm_required', field: 'confirm' };
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (reason.length < 1 || reason.length > 500) return { ok: false, error: 'reason_required', field: 'reason' };
  const field = ['suspend_soft', 'unsuspend', 'suspend_lock'].includes(b.action) ? 'billing_account_id'
    : b.action === 'revoke_token' ? 'token_id' : b.action === 'mfa_reset' ? 'user_id' : 'workspace_id';
  if (!UUID.test(String(b[field] ?? ''))) return { ok: false, error: 'bad_target', field };
  return { ok: true, action: b.action, target: b[field], reason };
}

const one = async (q, sql, params) => (await q.query(sql, params)).rows[0] ?? null;

async function accountState(q, acct) {
  return one(q, `select id, suspended_at, suspend_kind, suspend_reason from billing_accounts where id = $1 for update`, [acct]);
}

/**
 * Suspend (kind 'soft' | 'lock') or lift it. Returns { ok, before, after } or
 * { ok: false, error }. `q` is a client inside the caller's transaction.
 */
export async function setSuspension(q, { acct, kind, reason, actorId }) {
  const before = await accountState(q, acct);
  if (!before) return { ok: false, error: 'unknown_account' };
  const was = before.suspend_kind ?? null;
  if (kind === null) {
    if (!was) return { ok: false, error: 'not_suspended' };
    await q.query(`update billing_accounts set suspended_at = null, suspend_kind = null, suspend_reason = null, suspended_by = null where id = $1`, [acct]);
    const reopened = await q.query(
      `update workspaces set ingest_disabled_at = null, ingest_disabled_source = null
        where billing_account_id = $1 and ingest_disabled_source = 'lock' returning id`, [acct]);
    await q.query(`update account_notices set cleared_at = now(), cleared_by = $2
                    where billing_account_id = $1 and kind = 'suspended' and cleared_at is null`, [acct, actorId]);
    return { ok: true, before: { kind: was }, after: { kind: null, ingestReopened: reopened.rows.map((r) => r.id) } };
  }
  if (was === kind) return { ok: false, error: 'already_suspended' };
  await q.query(
    `update billing_accounts set suspended_at = now(), suspend_kind = $2, suspend_reason = $3, suspended_by = $4 where id = $1`,
    [acct, kind, reason, actorId]);
  let paused = [];
  let revoked = [];
  if (kind === 'lock') {
    paused = (await q.query(
      `update workspaces set ingest_disabled_at = now(), ingest_disabled_source = 'lock'
        where billing_account_id = $1 and ingest_disabled_at is null returning id`, [acct])).rows.map((r) => r.id);
    revoked = (await q.query(
      `update api_tokens set revoked_at = now()
        where revoked_at is null and workspace_id in (select id from workspaces where billing_account_id = $1)
        returning id`, [acct])).rows.map((r) => r.id);
  }
  await q.query(`update account_notices set cleared_at = now(), cleared_by = $2
                  where billing_account_id = $1 and kind = 'suspended' and cleared_at is null`, [acct, actorId]);
  await q.query(`insert into account_notices (billing_account_id, kind, message, created_by) values ($1, 'suspended', $2, $3)`,
    [acct, NOTICE_TEXT[kind], actorId]);
  return { ok: true, before: { kind: was }, after: { kind, ingestPaused: paused, tokensRevoked: revoked } };
}

/** Pause (true) or resume (false) one site's ingest. A lock's pause is the lock's to lift. */
export async function setIngestPaused(q, { ws, paused, actorId }) {
  const before = await one(q, `select id, billing_account_id, ingest_disabled_at, ingest_disabled_source from workspaces where id = $1 for update`, [ws]);
  if (!before) return { ok: false, error: 'unknown_workspace' };
  if (paused && before.ingest_disabled_at) return { ok: false, error: 'already_paused' };
  if (!paused && !before.ingest_disabled_at) return { ok: false, error: 'not_paused' };
  if (!paused && before.ingest_disabled_source === 'lock') return { ok: false, error: 'account_locked' };
  await q.query(
    paused
      ? `update workspaces set ingest_disabled_at = now(), ingest_disabled_source = 'admin' where id = $1`
      : `update workspaces set ingest_disabled_at = null, ingest_disabled_source = null where id = $1`, [ws]);
  await q.query(`update account_notices set cleared_at = now(), cleared_by = $2
                  where workspace_id = $1 and kind = 'paused' and cleared_at is null`, [ws, actorId]);
  if (paused) {
    await q.query(`insert into account_notices (workspace_id, kind, message, created_by) values ($1, 'paused', $2, $3)`,
      [ws, NOTICE_TEXT.paused, actorId]);
  }
  return {
    ok: true,
    before: { paused: Boolean(before.ingest_disabled_at), source: before.ingest_disabled_source },
    after: { paused, source: paused ? 'admin' : null },
  };
}

/** Revoke one API/MCP token. */
export async function revokeToken(q, { tokenId }) {
  const row = await one(q, `update api_tokens set revoked_at = now() where id = $1 and revoked_at is null
                             returning id, workspace_id, name`, [tokenId]);
  if (!row) return { ok: false, error: 'unknown_or_revoked_token' };
  return { ok: true, workspaceId: row.workspace_id, before: { revoked: false }, after: { revoked: true, name: row.name } };
}

/** Run one direct action and its audit row on `q` (inside a transaction). */
export async function runDirectAction(q, req, ctx, meta) {
  const { action, target, reason } = req;
  const actorId = ctx.session.actorId;
  let done;
  let targetType = 'billing_account';
  let onBehalfOf = null;
  if (action === 'suspend_soft' || action === 'suspend_lock' || action === 'unsuspend') {
    const kind = action === 'unsuspend' ? null : action === 'suspend_lock' ? 'lock' : 'soft';
    done = await setSuspension(q, { acct: target, kind, reason, actorId });
  } else if (action === 'pause_ingest' || action === 'resume_ingest') {
    targetType = 'workspace';
    onBehalfOf = target;
    done = await setIngestPaused(q, { ws: target, paused: action === 'pause_ingest', actorId });
  } else if (action === 'revoke_token') {
    targetType = 'api_token';
    done = await revokeToken(q, { tokenId: target });
    if (done.ok) onBehalfOf = done.workspaceId;
  } else {
    throw new Error(`not a direct action: ${action}`);
  }
  await audit({
    actorId, actorEmail: ctx.session.email, action: `admin.control.${action}`, targetType, targetId: target,
    onBehalfOf, before: done.ok ? done.before : undefined, after: done.ok ? done.after : { refused: done.error },
    reason, outcome: done.ok ? 'ok' : 'refused', ip: ctx.ip, userAgent: meta?.userAgent ?? null,
  }, q);
  return done;
}

// --- reads for the screen ---------------------------------------------------------

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

/** Every workspace with its account's suspension and its ingest state. */
export async function listControls() {
  const { rows } = await pool().query(
    `select w.id, w.name, w.site_url, w.created_at, w.billing_account_id,
            w.ingest_disabled_at, w.ingest_disabled_source,
            a.suspended_at, a.suspend_kind, a.suspend_reason
       from workspaces w left join billing_accounts a on a.id = w.billing_account_id
      order by w.created_at desc limit 500`);
  return rows;
}

/** One workspace: state, open tokens, open notices, recent view-as/amend grants, re-runs. */
export async function workspaceControls(ws) {
  const p = pool();
  const [w] = (await p.query(
    `select w.id, w.name, w.site_url, w.heatmap_enabled, w.billing_account_id, w.ingest_disabled_at, w.ingest_disabled_source,
            a.suspended_at, a.suspend_kind, a.suspend_reason, a.plan
       from workspaces w left join billing_accounts a on a.id = w.billing_account_id where w.id = $1`, [ws])).rows;
  if (!w) return null;
  const [tokens, notices, viewAs, amend] = await Promise.all([
    p.query(`select id, name, created_at, expires_at, last_used_at, revoked_at, client_id from api_tokens
              where workspace_id = $1 order by created_at desc limit 100`, [ws]),
    p.query(`select id, kind, message, created_at, cleared_at from account_notices
              where (workspace_id = $1 or billing_account_id = $2) order by created_at desc limit 50`, [ws, w.billing_account_id]),
    p.query(`select jti as id, actor_id, actor_email, reason, created_at, expires_at, entered_at, ended_at from view_as_grants
              where workspace_id = $1 order by created_at desc limit 20`, [ws]),
    p.query(`select id, actor_id, reason, created_at, expires_at, ended_at from amend_grants
              where workspace_id = $1 order by created_at desc limit 20`, [ws]),
  ]);
  return { workspace: w, tokens: tokens.rows, notices: notices.rows, viewAs: viewAs.rows, amend: amend.rows };
}
