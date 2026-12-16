import type { CreditStore } from './credit-ledger';
import type { MemberStore } from './members';
import { billingPeriod } from './plans';

/**
 * ADMIN CREDIT ACTIONS (admin module A2; decisions §6.2 Ledger / Expiry E3 /
 * Clawback, R10). Read `supabase/migrations/0254_credit_ledger_promo_clawback_expiry.sql`
 * first: it carries the spend order and the expiry rule. The one debit entry
 * point stays 0245's `cvl_post_metered_spend(ws uuid, credits bigint, what text)`:
 * every metered charge (and the metering lane's vendor_calls trigger) goes
 * through it, and the spend order is applied on read by `cvl_credit_buckets`.
 *
 * Two writes, both on the billing account (the pool), both append-only rows:
 *
 *   grantCredits    a 'promo' row (+). `action` tells an admin grant
 *                   ('admin-grant', the default) from a promo code (A3).
 *   clawbackCredits a 'clawback' row (−). Linked to a grant by default: only
 *                   that grant's unspent remainder. Without `grantId` it is a
 *                   general clawback, floored at zero unless `allowNegative`.
 *
 * `allowNegative` is an EXPLICIT flag with an actor beside it. Who may set it
 * (super_admin with a fresh TOTP step-up) is the admin API's gate (slice A1),
 * not this module's: these functions trust their caller the way every other
 * ledger write does.
 *
 * DRY RUN is the real write inside BEGIN … ROLLBACK, so the preview is what
 * the database would have done, not a second calculation of it.
 *
 * CALL WITH A TOP-LEVEL DRIVER: each opens its own transaction.
 */

export interface CreditBucket {
  entryId: string;
  entryType: 'grant' | 'topup' | 'promo';
  action: string;
  period: string;
  /** Effective expiry, `2026-11-01T00:00:00Z`; null = never expires. */
  expiresAt: string | null;
  amount: number;
  /** What is left of it, with debits charged soonest-expiring first. */
  remaining: number;
}

/** Every credit the account was given and what is left of each (0254's replay). */
export async function creditBuckets(db: MemberStore, billingAccountId: string): Promise<CreditBucket[]> {
  const rows = await db.query<{
    entry_id: string;
    entry_type: CreditBucket['entryType'];
    action: string;
    period: string;
    expires_at: string | null;
    amount: string;
    remaining: string;
  }>(
    `SELECT entry_id, entry_type, action, period,
            to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at,
            amount::text, remaining::text
       FROM cvl_credit_buckets($1::uuid)`,
    [billingAccountId],
  );
  return rows.map((r) => ({
    entryId: r.entry_id,
    entryType: r.entry_type,
    action: r.action,
    period: r.period,
    expiresAt: r.expires_at,
    amount: Number(r.amount),
    remaining: Number(r.remaining),
  }));
}

export type AdminCreditResult =
  | {
      ok: true;
      dryRun: boolean;
      before: number;
      after: number;
      entry: {
        id: string;
        entryType: 'promo' | 'clawback';
        amount: number;
        action: string;
        expiresAt: string | null;
        clawbackOf: string | null;
      };
    }
  | { ok: false; reason: 'unknown_account' | 'unknown_grant' | 'nothing_to_claw_back' | 'balance_at_or_below_zero' };

interface Common {
  billingAccountId: string;
  /** Why, in the admin's words. Required; never shown to the customer. */
  reason: string;
  /** The admin who acted. Required: every money action names a person. */
  actorUserId: string;
  /** 1–64 chars, the product's vocabulary. Defaults per action below. */
  action?: string;
  dryRun?: boolean;
  now?: Date;
}

export interface GrantCreditsInput extends Common {
  credits: number;
  /** NULL = never expires (spent after every expiring grant, before top-ups). */
  expiresAt: Date | null;
}

export interface ClawbackCreditsInput extends Common {
  /** The grant to claw back. Omit for a general clawback. */
  grantId?: string | null;
  /** Linked: at most this much of the remainder (default all of it). General: required. */
  credits?: number;
  /** General clawback only: let the balance go below zero. */
  allowNegative?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function check(input: Common): { reason: string } {
  if (!UUID.test(input.billingAccountId)) throw new Error('credit admin: billingAccountId is not a uuid');
  if (!UUID.test(input.actorUserId)) throw new Error('credit admin: an actor is required');
  const reason = input.reason.trim();
  if (reason.length < 1 || reason.length > 500) throw new Error('credit admin: a reason of 1–500 characters is required');
  if (input.action !== undefined && (input.action.length < 1 || input.action.length > 64)) {
    throw new Error('credit admin: action must be 1–64 characters');
  }
  return { reason };
}

function wholeCredits(n: number | undefined): void {
  if (n === undefined || !Number.isSafeInteger(n) || n <= 0) {
    throw new Error('credit admin: credits must be a positive whole number');
  }
}

/** Thrown inside the transaction to roll a dry run back; carries the preview out. */
class DryRun extends Error {
  constructor(readonly result: AdminCreditResult) {
    super('dry run');
  }
}

async function inTransaction(
  db: CreditStore,
  dryRun: boolean,
  fn: (tx: CreditStore) => Promise<AdminCreditResult>,
): Promise<AdminCreditResult> {
  try {
    return await db.transaction(async (tx) => {
      const result = await fn(tx);
      if (dryRun && result.ok) throw new DryRun(result);
      return result;
    });
  } catch (error) {
    if (error instanceof DryRun) return error.result;
    throw error;
  }
}

/** Lock the account (0254's cvl_lock_billing_account) and read its balance. */
async function lockAccount(tx: CreditStore, acct: string): Promise<{ balance: number } | null> {
  const [lock] = await tx.query<{ has_plan: boolean | null }>(
    'SELECT cvl_lock_billing_account($1::uuid) AS has_plan',
    [acct],
  );
  if (lock?.has_plan == null) return null;
  const [sum] = await tx.query<{ balance: string }>(
    'SELECT coalesce(sum(amount), 0)::text AS balance FROM credit_ledger WHERE billing_account_id = $1::uuid',
    [acct],
  );
  return { balance: Number(sum?.balance ?? 0) };
}

async function insertRow(
  tx: CreditStore,
  row: {
    acct: string;
    entryType: 'promo' | 'clawback';
    amount: number;
    action: string;
    actorUserId: string | null;
    period: string;
    expiresAt: Date | null;
    clawbackOf: string | null;
    reason: string;
  },
): Promise<{ id: string; balanceAfter: number; expiresAt: string | null }> {
  // balance_after is computed by the statement, never passed in (0132's rule).
  const [posted] = await tx.query<{ id: string; balance_after: string; expires_at: string | null }>(
    `INSERT INTO credit_ledger
            (billing_account_id, workspace_id, entry_type, amount, action, actor_user_id, period,
             balance_after, expires_at, clawback_of, reason)
     SELECT $1::uuid, NULL, $2::text, $3::bigint, $4::text, $5::uuid, $6::text,
            coalesce(sum(l.amount), 0)::bigint + $3::bigint, $7::timestamptz, $8::uuid, $9::text
       FROM credit_ledger l WHERE l.billing_account_id = $1::uuid
     RETURNING id, balance_after::text AS balance_after,
               to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at`,
    [
      row.acct,
      row.entryType,
      row.amount,
      row.action,
      row.actorUserId,
      row.period,
      row.expiresAt?.toISOString() ?? null,
      row.clawbackOf,
      row.reason,
    ],
  );
  return { id: posted!.id, balanceAfter: Number(posted!.balance_after), expiresAt: posted!.expires_at };
}

/** grant(account, credits, reason, expires_at, actor) — a 'promo' row. */
export async function grantCredits(db: CreditStore, input: GrantCreditsInput): Promise<AdminCreditResult> {
  check(input);
  return inTransaction(db, input.dryRun === true, (tx) => grantWithin(tx, input));
}

/**
 * The grant's body, for a caller ALREADY inside a transaction that holds the
 * rest of its change (a promo redemption posts its row in the same transaction
 * as the redemption). `actorUserId` may be null only for the platform itself.
 */
export async function grantWithin(
  tx: CreditStore,
  input: Omit<GrantCreditsInput, 'actorUserId' | 'dryRun'> & { actorUserId: string | null; dryRun?: boolean },
): Promise<AdminCreditResult> {
  const reason = input.reason.trim();
  wholeCredits(input.credits);
  const now = input.now ?? new Date();
  if (input.expiresAt !== null && !(input.expiresAt.getTime() > now.getTime())) {
    throw new Error('credit admin: the expiry must be in the future');
  }
  const action = input.action ?? 'admin-grant';
  const acct = await lockAccount(tx, input.billingAccountId);
  if (acct === null) return { ok: false, reason: 'unknown_account' };
  const row = await insertRow(tx, {
    acct: input.billingAccountId,
    entryType: 'promo',
    amount: input.credits,
    action,
    actorUserId: input.actorUserId,
    period: billingPeriod(now, 'UTC'),
    expiresAt: input.expiresAt,
    clawbackOf: null,
    reason,
  });
  return {
    ok: true,
    dryRun: input.dryRun === true,
    before: acct.balance,
    after: row.balanceAfter,
    entry: { id: row.id, entryType: 'promo', amount: input.credits, action, expiresAt: row.expiresAt, clawbackOf: null },
  };
}

/** clawback(account, grant?, credits?, reason, actor, allowNegative?) — a 'clawback' row. */
export async function clawbackCredits(db: CreditStore, input: ClawbackCreditsInput): Promise<AdminCreditResult> {
  check(input);
  return inTransaction(db, input.dryRun === true, (tx) => clawbackWithin(tx, input));
}

/** The clawback's body, inside the caller's transaction (see `grantWithin`). */
export async function clawbackWithin(
  tx: CreditStore,
  input: Omit<ClawbackCreditsInput, 'actorUserId' | 'dryRun'> & { actorUserId: string | null; dryRun?: boolean },
): Promise<AdminCreditResult> {
  const reason = input.reason.trim();
  const linked = input.grantId != null;
  if (linked && input.allowNegative === true) {
    throw new Error('credit admin: the allow-negative override is for a general clawback; a linked one takes only the remainder');
  }
  if (linked && !UUID.test(input.grantId!)) throw new Error('credit admin: grantId is not a uuid');
  if (!linked || input.credits !== undefined) wholeCredits(input.credits);
  const now = input.now ?? new Date();
  const action = input.action ?? 'admin-clawback';

  const acct = await lockAccount(tx, input.billingAccountId);
  if (acct === null) return { ok: false, reason: 'unknown_account' };

  let amount: number;
  if (linked) {
    const [bucket] = await tx.query<{ remaining: string }>(
      'SELECT remaining::text FROM cvl_credit_buckets($1::uuid) WHERE entry_id = $2::uuid',
      [input.billingAccountId, input.grantId],
    );
    if (bucket === undefined) return { ok: false, reason: 'unknown_grant' };
    amount = Math.min(input.credits ?? Number.MAX_SAFE_INTEGER, Number(bucket.remaining));
    if (amount <= 0) return { ok: false, reason: 'nothing_to_claw_back' };
  } else {
    amount = input.allowNegative === true ? input.credits! : Math.min(input.credits!, Math.max(acct.balance, 0));
    if (amount <= 0) return { ok: false, reason: 'balance_at_or_below_zero' };
  }

  const row = await insertRow(tx, {
    acct: input.billingAccountId,
    entryType: 'clawback',
    amount: -amount,
    action,
    actorUserId: input.actorUserId,
    period: billingPeriod(now, 'UTC'),
    expiresAt: null,
    clawbackOf: linked ? input.grantId! : null,
    reason,
  });
  return {
    ok: true,
    dryRun: input.dryRun === true,
    before: acct.balance,
    after: row.balanceAfter,
    entry: { id: row.id, entryType: 'clawback', amount: -amount, action, expiresAt: null, clawbackOf: linked ? input.grantId! : null },
  };
}
