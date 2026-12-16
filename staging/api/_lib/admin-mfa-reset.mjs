import { adminDeleteFactor, adminListFactors, serviceRoleKey } from './admin-gotrue.mjs';
import { audit, inTransaction } from './admin-store.mjs';

/**
 * Reset a customer's two-step sign-in (owner ruling Q38, 2026-10-14): a person
 * who lost their phone and has no recovery codes. Not self-serve: a super_admin
 * on the admin host, after a fresh TOTP, with a reason and the tick — parked by
 * POST /api/admin/controls { action: 'mfa_reset', user_id } and run by
 * POST /api/admin/controls/run after the step-up.
 *
 *   1. every GoTrue factor of the person is removed with the service role
 *      (admin API: list, then DELETE each). A failure stops here and says so:
 *      the recovery codes stay, no email goes, the audit row says 'failed'.
 *   2. their recovery codes (0296) are deleted and the admin_audit row written,
 *      in one transaction, as cvl_admin (grant 0309). If it rolls back: a 500
 *      'reset_incomplete', a 'failed' audit row, and no email.
 *   3. only after that commit, they are emailed a notice on the transactional
 *      lane, and a second append-only row ('admin.control.mfa_reset.notice')
 *      records whether it went. The reset stands if the email fails.
 */

const g = globalThis;
const LIB_KEY = '__cvlResetNoticeLibForTesting__';

/** Test seam: the notice sender (vendor/db/two-step-reset-notice.mjs on Vercel). */
export function setResetNoticeLibForTesting(lib) {
  if (lib) g[LIB_KEY] = lib;
  else delete g[LIB_KEY];
}

async function noticeLib() {
  return g[LIB_KEY] ?? (await import('../../vendor/db/two-step-reset-notice.mjs'));
}

/** Returns { ok: true, factorsRemoved, recoveryCodesRemoved, notice } or { ok: false, status, error, ... }. */
export async function resetTwoStep(ctx, { target: userId, reason }, meta) {
  const base = {
    actorId: ctx.session.actorId, actorEmail: ctx.session.email, action: 'admin.control.mfa_reset',
    targetType: 'user', targetId: userId, reason, ip: ctx.ip, userAgent: meta?.userAgent ?? null,
  };
  if (!serviceRoleKey()) return { ok: false, status: 503, error: 'auth_admin_not_configured' };

  const { rows: [person] } = await inTransaction((c) =>
    c.query('select id, email from admin_private.auth_users() where id = $1', [userId]));
  if (!person) {
    await audit({ ...base, outcome: 'refused', after: { refused: 'unknown_user' } });
    return { ok: false, status: 404, error: 'unknown_user' };
  }

  const factors = await adminListFactors(userId);
  if (!factors) {
    await audit({ ...base, outcome: 'failed', after: { error: 'auth_unreachable' } });
    return { ok: false, status: 502, error: 'auth_unreachable' };
  }
  if (factors.length === 0) {
    await audit({ ...base, outcome: 'refused', after: { refused: 'not_enrolled' } });
    return { ok: false, status: 409, error: 'not_enrolled' };
  }

  let removed = 0;
  for (const f of factors) {
    if (!(await adminDeleteFactor(userId, f.id))) {
      const after = { error: 'factor_delete_failed', factorsFound: factors.length, factorsRemoved: removed };
      await audit({ ...base, outcome: 'failed', before: { factors: factors.length }, after });
      return { ok: false, status: 502, ...after };
    }
    removed += 1;
  }

  // The codes and the ok audit row commit together. Nothing is emailed until they have.
  let result;
  try {
    result = await inTransaction(async (c) => {
      const codes = await c.query('delete from mfa_recovery_codes where user_id = $1 returning id', [userId]);
      const done = { factorsRemoved: removed, recoveryCodesRemoved: codes.rows.length };
      await audit({ ...base, outcome: 'ok', before: { factors: factors.length }, after: done }, c);
      return done;
    });
  } catch (error) {
    console.error('[cvl-admin] two-step reset: factors removed, codes/audit not committed:', error?.message ?? error);
    const after = { error: 'reset_incomplete', factorsRemoved: removed };
    await audit({ ...base, outcome: 'failed', before: { factors: factors.length }, after }).catch(() => {});
    return { ok: false, status: 500, ...after };
  }

  // After the commit: the email, then an append-only row saying whether it went.
  let notice = { sent: false, error: 'no address on file' };
  if (person.email) {
    const sent = await (await noticeLib()).sendTwoStepResetNotice({ to: person.email, at: new Date(), userId });
    notice = sent.ok ? { sent: true } : { sent: false, error: sent.error };
  }
  await audit({
    ...base, action: 'admin.control.mfa_reset.notice', outcome: notice.sent ? 'ok' : 'failed', after: notice,
  }).catch((error) => console.error('[cvl-admin] two-step reset notice audit failed:', error?.message ?? error));
  return { ok: true, ...result, notice };
}
