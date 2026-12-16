import { adminPool, AdminStoreUnavailable } from './admin-store.mjs';

/**
 * Admin module A2 — the Usage & credits tab (4) and the credit grant /
 * clawback actions (decisions §1.2 "Credit grant / clawback", §6.2, R10).
 *
 * The money logic is `packages/db/src/credit-admin.ts`, vendored to
 * `staging/vendor/db/credit-admin.mjs` by scripts/build-staging.mjs; this file
 * only checks the request, adapts the admin pool to the `CreditStore` shape and
 * reads what the tab draws. Everything runs as `cvl_admin` (0253 + 0254 grants).
 */

let runtimeOverride = null;
let lib = null;

/** Test seam: inject the source module ({ grantCredits, clawbackCredits, creditBuckets }); null restores. */
export function setCreditAdminForTesting(injected) {
  runtimeOverride = injected;
}

export async function creditAdmin() {
  if (runtimeOverride) return runtimeOverride;
  if (!lib) lib = await import('../../vendor/db/credit-admin.mjs');
  return lib;
}

/**
 * The `CreditStore` shape over one pg client already inside a transaction.
 * `transaction()` is a SAVEPOINT, so the library's own BEGIN … ROLLBACK dry run
 * really rolls back, and a real write commits with the caller's audit row.
 */
export function clientStore(client) {
  let n = 0;
  const store = {
    query: async (sql, params = []) => (await client.query(sql, params)).rows,
    exec: async (sql, params = []) => {
      await client.query(sql, params);
    },
    async transaction(fn) {
      n += 1;
      const sp = `cvl_credit_${n}`;
      await client.query(`savepoint ${sp}`);
      try {
        const out = await fn(store);
        await client.query(`release savepoint ${sp}`);
        return out;
      } catch (error) {
        await client.query(`rollback to savepoint ${sp}`);
        throw error;
      }
    },
  };
  return store;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A preview request, checked and normalised, or { error, field }.
 * kind 'grant':    billing_account_id, credits, reason, expires_on (YYYY-MM-DD UTC) or null
 * kind 'clawback': billing_account_id, reason, and grant_id (linked, credits optional)
 *                  or credits (general); allow_negative only on a general clawback.
 */
export function readCreditRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (b.kind !== 'grant' && b.kind !== 'clawback') return { error: 'bad_kind', field: 'kind' };
  if (typeof b.billing_account_id !== 'string' || !UUID.test(b.billing_account_id)) return { error: 'bad_account', field: 'billing_account_id' };
  const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
  if (reason.length < 1 || reason.length > 500) return { error: 'reason_required', field: 'reason' };
  const credits = b.credits === undefined || b.credits === null || b.credits === '' ? null : Number(b.credits);
  if (credits !== null && (!Number.isSafeInteger(credits) || credits <= 0)) return { error: 'bad_credits', field: 'credits' };

  if (b.kind === 'grant') {
    if (credits === null) return { error: 'bad_credits', field: 'credits' };
    let expiresAt = null;
    if (b.expires_on !== undefined && b.expires_on !== null && b.expires_on !== '') {
      if (typeof b.expires_on !== 'string' || !DAY.test(b.expires_on) || Number.isNaN(Date.parse(`${b.expires_on}T00:00:00Z`))) {
        return { error: 'bad_expiry', field: 'expires_on' };
      }
      expiresAt = `${b.expires_on}T00:00:00.000Z`;
    }
    return { ok: true, kind: 'grant', action: 'credit.grant', input: { billingAccountId: b.billing_account_id, credits, reason, expiresAt } };
  }

  const grantId = b.grant_id === undefined || b.grant_id === null || b.grant_id === '' ? null : b.grant_id;
  if (grantId !== null && (typeof grantId !== 'string' || !UUID.test(grantId))) return { error: 'bad_grant', field: 'grant_id' };
  const allowNegative = b.allow_negative === true;
  if (grantId !== null && allowNegative) return { error: 'override_needs_general_clawback', field: 'allow_negative' };
  if (grantId === null && credits === null) return { error: 'bad_credits', field: 'credits' };
  return {
    ok: true, kind: 'clawback', action: 'credit.clawback',
    input: { billingAccountId: b.billing_account_id, grantId, credits, reason, allowNegative },
  };
}

/** Call the library for a normalised request. `dryRun` true = preview only. */
export async function runCreditAction(store, req, { actorUserId, dryRun }) {
  const { grantCredits, clawbackCredits } = await creditAdmin();
  const i = req.input;
  if (req.kind === 'grant') {
    return grantCredits(store, {
      billingAccountId: i.billingAccountId, credits: i.credits, reason: i.reason,
      expiresAt: i.expiresAt === null ? null : new Date(i.expiresAt), actorUserId, dryRun,
    });
  }
  return clawbackCredits(store, {
    billingAccountId: i.billingAccountId, grantId: i.grantId, credits: i.credits ?? undefined,
    reason: i.reason, allowNegative: i.allowNegative, actorUserId, dryRun,
  });
}

/** The allow-negative override is super_admin only (decisions §6.2). */
export const needsSuperAdmin = (req) => req.kind === 'clawback' && req.input.allowNegative === true;

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

/**
 * Tab 4's list: every billing account with its owner, plan, balance and this
 * UTC month's grant and spend, lowest balance first (the near-cap ones on top).
 */
export async function listCreditAccounts({ limit = 200 } = {}) {
  const { rows } = await pool().query(
    `select a.id, public.cvl_effective_plan(a.id) as plan, u.email as owner_email,
            coalesce(sum(l.amount), 0)::text as balance,
            coalesce(sum(l.amount) filter (where l.entry_type = 'grant' and l.period = to_char(now() at time zone 'UTC', 'YYYY-MM')), 0)::text as granted_this_month,
            coalesce(-sum(l.amount) filter (where l.entry_type in ('spend', 'refund') and l.period = to_char(now() at time zone 'UTC', 'YYYY-MM')), 0)::text as spent_this_month,
            to_char(now() at time zone 'UTC', 'YYYY-MM') as month
       from billing_accounts a
       left join admin_private.auth_users() u on u.id = a.owner_user_id
       left join credit_ledger l on l.billing_account_id = a.id
      group by a.id, u.email
      order by coalesce(sum(l.amount), 0), a.id
      limit $1`,
    [limit],
  );
  return rows.map((r) => ({
    id: r.id, plan: r.plan, ownerEmail: r.owner_email ?? null, month: r.month,
    balance: Number(r.balance), grantedThisMonth: Number(r.granted_this_month), spentThisMonth: Number(r.spent_this_month),
  }));
}

/** One account's newest ledger rows (with the admin's reason) and what is left of each grant. */
export async function accountLedger(accountId, { limit = 100 } = {}) {
  const [ledger, buckets] = await Promise.all([
    pool().query(
      `select l.id, l.entry_type, l.amount::text as amount, l.action, l.reason, l.period, l.clawback_of,
              u.email as actor_email, l.balance_after::text as balance_after,
              to_char(l.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at,
              to_char(l.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as expires_at
         from credit_ledger l
         left join admin_private.auth_users() u on u.id = l.actor_user_id
        where l.billing_account_id = $1
        order by l.created_at desc, l.seq desc limit $2`,
      [accountId, limit],
    ),
    pool().query(
      `select entry_id, entry_type, action, amount::text as amount, remaining::text as remaining,
              to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as expires_at
         from cvl_credit_buckets($1::uuid) where remaining > 0`,
      [accountId],
    ),
  ]);
  return {
    entries: ledger.rows.map((r) => ({
      id: r.id, at: r.at, kind: r.entry_type, credits: Number(r.amount), action: r.action, reason: r.reason,
      actorEmail: r.actor_email, balanceAfter: Number(r.balance_after), expiresAt: r.expires_at, clawbackOf: r.clawback_of,
    })),
    grants: buckets.rows.map((r) => ({
      id: r.entry_id, kind: r.entry_type, action: r.action, credits: Number(r.amount),
      remaining: Number(r.remaining), expiresAt: r.expires_at,
    })),
  };
}
