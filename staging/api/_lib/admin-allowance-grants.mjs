/**
 * CVL-388 S-A (0404) — a support grant: "+100 SEO content briefs this month (support)". It adds to ONE
 * allowance until a date, where a plan_overrides comp would move the whole plan. Same flow as a credit
 * grant: preview (the real insert, rolled back) → nonce → TOTP step-up → run, with the grant row and its
 * admin_audit row in one transaction. Runs as cvl_admin (0404 grants select, insert and the reads).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const GRANT_KINDS = ['page_plans', 'keywords', 'competitors', 'fix_drafts'];

/**
 * A grant request, checked and normalised, or { error, field }.
 * billing_account_id, kind, extra (1..100000), until (YYYY-MM-DD UTC, the grant's last day, today or later), reason.
 */
export function readGrantRequest(body, now = new Date()) {
  const b = body && typeof body === 'object' ? body : {};
  if (typeof b.billing_account_id !== 'string' || !UUID.test(b.billing_account_id)) return { error: 'bad_account', field: 'billing_account_id' };
  if (!GRANT_KINDS.includes(b.kind)) return { error: 'bad_kind', field: 'kind' };
  const extra = Number(b.extra);
  if (!Number.isSafeInteger(extra) || extra < 1 || extra > 100000) return { error: 'bad_extra', field: 'extra' };
  if (typeof b.until !== 'string' || !DAY.test(b.until) || Number.isNaN(Date.parse(`${b.until}T00:00:00Z`))) return { error: 'bad_until', field: 'until' };
  // The grant runs to the end of its last day (UTC).
  const endsAt = new Date(Date.parse(`${b.until}T00:00:00Z`) + 86_400_000);
  if (endsAt <= now) return { error: 'bad_until', field: 'until' };
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (reason.length < 1 || reason.length > 500) return { error: 'reason_required', field: 'reason' };
  return { ok: true, input: { billingAccountId: b.billing_account_id, kind: b.kind, extra, endsAt: endsAt.toISOString(), reason } };
}

const limitOf = async (client, acct, kind) => {
  const { rows } = await client.query('select lim, used from public.cvl_account_allowances($1) where kind = $2', [acct, kind]);
  return rows[0] ? { limit: rows[0].lim === null ? null : Number(rows[0].lim), used: Number(rows[0].used) } : null;
};

/** Insert the grant (inside the caller's transaction); a dry run rolls it back. Before/after are the allowance as owners see it. */
export async function runAllowanceGrant(client, input, { actorUserId, dryRun }) {
  const before = await limitOf(client, input.billingAccountId, input.kind);
  if (!before) return { ok: false, reason: 'no_account' };
  if (before.limit === null) return { ok: false, reason: 'no_v2_allowance' };
  await client.query('savepoint cvl_allowance_grant');
  try {
    const { rows } = await client.query(
      `insert into public.allowance_grants (billing_account_id, kind, extra, ends_at, reason, granted_by)
       values ($1, $2, $3, $4::timestamptz, $5, $6) returning id::text, ends_at`,
      [input.billingAccountId, input.kind, input.extra, input.endsAt, input.reason, actorUserId ?? null]);
    const after = await limitOf(client, input.billingAccountId, input.kind);
    const out = { ok: true, dryRun, before, after, grant: { id: dryRun ? null : rows[0].id, kind: input.kind, extra: input.extra, endsAt: input.endsAt } };
    await client.query(dryRun ? 'rollback to savepoint cvl_allowance_grant' : 'release savepoint cvl_allowance_grant');
    return out;
  } catch (error) {
    await client.query('rollback to savepoint cvl_allowance_grant');
    throw error;
  }
}
