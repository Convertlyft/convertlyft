import { clawbackWithin, grantWithin } from './credit-admin';
import type { CreditStore } from './credit-ledger';
import type { MemberStore } from './members';
import { PLAN_IDS, type PlanId, isPlanId } from './plans';
import { PRO_STEPS } from './pricing-v2';
import { REOFFER_REASON, REOFFER_STATE_SQL, REVERSE_TRIAL_REASON, reofferAvailable } from '../../../apps/web/reoffer-sql.mjs';

/**
 * PLAN OVERRIDES — a tier given without Stripe (admin module A3; decisions §6.3
 * "Comp plan", §6.2 "Plan trial"; R11, R12). 0255 holds the table and
 * `cvl_effective_plan`; this file holds the writes:
 *
 *   compPlan        an admin's free override (source 'admin'), live at once.
 *                   Refused below or at the paid tier: effective = the HIGHER
 *                   of override and paid tier, so a lower comp would do nothing
 *                   and would read as a downgrade of a paying customer.
 *   endOverride     close the open override (the sandbox one-click reset too).
 *   startReverseTrial CVL-388 S36a: a new direct account's 14-day Pro trial.
 *   closeEndedTrials the 00:20 UTC refill's step: every plan trial past its
 *                   end is closed and the unspent part of its credits is clawed
 *                   back, linked to the trial's own promo row ("Trial ended").
 *
 * billing_accounts.plan is never written here: it is the paid tier, and the
 * Stripe webhook stays its only writer.
 */

/** A tier's rank: its position in plans.ts PLAN_IDS (0255's plan_tiers mirrors it). 0 = none. */
export const planRank = (p: string | null): number => (p === null ? 0 : (PLAN_IDS as readonly string[]).indexOf(p) + 1);

const TS = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

export interface OpenOverride {
  id: string;
  plan: PlanId;
  source: 'admin' | 'promo' | 'sandbox';
  label: string | null;
  reason: string | null;
  startsAt: string;
  endsAt: string | null;
  ledgerEntryId: string | null;
}

export interface PlanState {
  billingAccountId: string;
  /** billing_accounts.plan — what Stripe sold (or nobody has said). */
  paidPlan: PlanId | null;
  interval: 'month' | 'year' | null;
  hasSubscription: boolean;
  hasCustomer: boolean;
  /** cvl_effective_plan: the higher of paid tier and live override. */
  effectivePlan: PlanId | null;
  /** The open override (live or scheduled), or null. */
  override: OpenOverride | null;
}

export async function planState(db: MemberStore, billingAccountId: string): Promise<PlanState | null> {
  const [a] = await db.query<{ plan: string | null; plan_interval: 'month' | 'year' | null; sub: string | null; cus: string | null; effective: string | null }>(
    `SELECT a.plan, a.plan_interval, a.stripe_subscription_id AS sub, a.stripe_customer_id AS cus,
            public.cvl_effective_plan(a.id) AS effective
       FROM billing_accounts a WHERE a.id = $1`,
    [billingAccountId],
  );
  if (!a) return null;
  return {
    billingAccountId,
    paidPlan: isPlanId(a.plan) ? a.plan : null,
    interval: a.plan_interval,
    hasSubscription: a.sub !== null,
    hasCustomer: a.cus !== null,
    effectivePlan: isPlanId(a.effective) ? a.effective : null,
    override: await openOverride(db, billingAccountId),
  };
}

async function openOverride(db: MemberStore, acct: string): Promise<OpenOverride | null> {
  const [o] = await db.query<{ id: string; plan: string; source: OpenOverride['source']; label: string | null; reason: string | null; starts_at: string; ends_at: string | null; ledger_entry_id: string | null }>(
    `SELECT id::text, plan, source, label, reason, ${TS('starts_at')} AS starts_at, ${TS('ends_at')} AS ends_at,
            ledger_entry_id::text AS ledger_entry_id
       FROM plan_overrides WHERE billing_account_id = $1 AND closed_at IS NULL`,
    [acct],
  );
  if (!o || !isPlanId(o.plan)) return null;
  return { id: o.id, plan: o.plan, source: o.source, label: o.label, reason: o.reason, startsAt: o.starts_at, endsAt: o.ends_at, ledgerEntryId: o.ledger_entry_id };
}

/**
 * Close one override inside the caller's transaction. A plan trial's unspent
 * credits go back as a clawback linked to its promo row; nothing else moves.
 * Returns the credits clawed back (0 when nothing was left).
 */
async function closeWithin(
  tx: CreditStore,
  o: OpenOverride,
  acct: string,
  input: { reason: string; actorUserId: string | null; now: Date },
): Promise<number> {
  let clawed = 0;
  if (o.source === 'promo' && o.ledgerEntryId !== null) {
    const back = await clawbackWithin(tx, {
      billingAccountId: acct, grantId: o.ledgerEntryId, reason: 'Trial ended', action: 'trial-ended',
      actorUserId: input.actorUserId, now: input.now,
    });
    if (back.ok) clawed = -back.entry.amount;
  }
  await tx.exec(
    `UPDATE plan_overrides SET closed_at = $2::timestamptz, closed_by = $3, close_reason = $4 WHERE id = $1 AND closed_at IS NULL`,
    [o.id, input.now.toISOString(), input.actorUserId, input.reason],
  );
  return clawed;
}

/** Thrown inside the transaction to roll a dry run back; carries the preview out. */
class Rollback<T> extends Error {
  constructor(readonly result: T) {
    super('rollback');
  }
}

async function run<T extends { ok: boolean }>(db: CreditStore, dryRun: boolean, fn: (tx: CreditStore) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(async (tx) => {
      const out = await fn(tx);
      if (dryRun || !out.ok) throw new Rollback(out);
      return out;
    });
  } catch (error) {
    if (error instanceof Rollback) return error.result as T;
    throw error;
  }
}

export type OverrideResult =
  | {
      ok: true;
      dryRun: boolean;
      before: { effectivePlan: PlanId | null; override: OpenOverride | null };
      after: { effectivePlan: PlanId | null; override: OpenOverride | null };
      /** Credits clawed back from a plan trial this closed. */
      clawedBack: number;
    }
  | { ok: false; reason: 'unknown_account' | 'not_above_paid_tier' | 'no_open_override' | 'bad_end' };

async function lock(tx: CreditStore, acct: string): Promise<boolean> {
  const [r] = await tx.query<{ ok: boolean | null }>('SELECT cvl_lock_billing_account($1::uuid) IS NOT NULL AS ok', [acct]);
  return r?.ok === true;
}

async function effective(tx: MemberStore, acct: string): Promise<PlanId | null> {
  const [r] = await tx.query<{ p: string | null }>('SELECT public.cvl_effective_plan($1::uuid) AS p', [acct]);
  return isPlanId(r?.p) ? r.p : null;
}

/** COMP PLAN: a free override, live now, until `endsAt` (null = until ended). */
export async function compPlan(
  db: CreditStore,
  input: { billingAccountId: string; plan: PlanId; endsAt: Date | null; reason: string; actorUserId: string; dryRun?: boolean; now?: Date },
): Promise<OverrideResult> {
  const now = input.now ?? new Date();
  if (input.endsAt !== null && !(input.endsAt.getTime() > now.getTime())) return { ok: false, reason: 'bad_end' };
  return run(db, input.dryRun === true, async (tx): Promise<OverrideResult> => {
    if (!(await lock(tx, input.billingAccountId))) return { ok: false, reason: 'unknown_account' };
    const state = await planState(tx, input.billingAccountId);
    if (state === null) return { ok: false, reason: 'unknown_account' };
    if (planRank(input.plan) <= planRank(state.paidPlan)) return { ok: false, reason: 'not_above_paid_tier' };
    const before = { effectivePlan: state.effectivePlan, override: state.override };
    let clawedBack = 0;
    if (state.override !== null) {
      clawedBack = await closeWithin(tx, state.override, input.billingAccountId, { reason: 'Replaced by a comp plan', actorUserId: input.actorUserId, now });
    }
    // least(…, now()): now() is the transaction's start, which can be a moment
    // before this process's clock — a row "starting" after now() is not live yet.
    await tx.exec(
      `INSERT INTO plan_overrides (billing_account_id, plan, source, label, reason, actor_user_id, starts_at, ends_at)
       VALUES ($1, $2, 'admin', 'Complimentary', $3, $4, least($5::timestamptz, now()), $6::timestamptz)`,
      [input.billingAccountId, input.plan, input.reason, input.actorUserId, now.toISOString(), input.endsAt?.toISOString() ?? null],
    );
    return {
      ok: true, dryRun: input.dryRun === true, before, clawedBack,
      after: { effectivePlan: await effective(tx, input.billingAccountId), override: await openOverride(tx, input.billingAccountId) },
    };
  });
}

/** END the open override (comp, sandbox or trial). The account falls back to its paid tier. */
export async function endOverride(
  db: CreditStore,
  input: { billingAccountId: string; reason: string; actorUserId: string; dryRun?: boolean; now?: Date },
): Promise<OverrideResult> {
  const now = input.now ?? new Date();
  return run(db, input.dryRun === true, async (tx): Promise<OverrideResult> => {
    if (!(await lock(tx, input.billingAccountId))) return { ok: false, reason: 'unknown_account' };
    const o = await openOverride(tx, input.billingAccountId);
    if (o === null) return { ok: false, reason: 'no_open_override' };
    const before = { effectivePlan: await effective(tx, input.billingAccountId), override: o };
    const clawedBack = await closeWithin(tx, o, input.billingAccountId, { reason: input.reason, actorUserId: input.actorUserId, now });
    return {
      ok: true, dryRun: input.dryRun === true, before, clawedBack,
      after: { effectivePlan: await effective(tx, input.billingAccountId), override: null },
    };
  });
}

export interface TrialCloseOutcome {
  closed: number;
  clawedBack: number;
  failed: number;
}

/**
 * THE TRIAL END (R11 C1), run by the 00:20 UTC refill before it grants. One
 * transaction per trial, so one failure is retried by the next run and does not
 * hold the others. Entitlements already fell back at `ends_at` (the effective
 * plan reads the time); this writes the ledger and closes the row.
 */
export async function closeEndedTrials(db: CreditStore, now: Date = new Date()): Promise<TrialCloseOutcome> {
  const due = await db.query<{ id: string; acct: string }>(
    `SELECT id::text, billing_account_id::text AS acct FROM plan_overrides
      WHERE closed_at IS NULL AND source = 'promo' AND ends_at <= $1::timestamptz ORDER BY ends_at`,
    [now.toISOString()],
  );
  const out = { closed: 0, clawedBack: 0, failed: 0 };
  for (const { acct } of due) {
    try {
      const clawed = await db.transaction(async (tx) => {
        await lock(tx, acct);
        const o = await openOverride(tx, acct);
        if (o === null || o.source !== 'promo' || o.endsAt === null || Date.parse(o.endsAt) > now.getTime()) return null;
        return closeWithin(tx, o, acct, { reason: 'Trial ended', actorUserId: null, now });
      });
      if (clawed !== null) {
        out.closed += 1;
        out.clawedBack += clawed;
      }
    } catch {
      out.failed += 1;
    }
  }
  return out;
}

/* ------------------------------------------------------------------------- *
 * CVL-388 S36a — the reverse trial
 * ------------------------------------------------------------------------- */

export const REVERSE_TRIAL_DAYS = 14;
/** Pro at its first step (pricing-v2.ts PRO_STEPS[0]). */
export const REVERSE_TRIAL_VISITS = PRO_STEPS[0]!.visits;
/**
 * Ships dark: CVL_REVERSE_TRIAL=1 turns it on (the Orchestrator flips it after the QA-workspace check). CVL-640: the public
 * site says so (owner-words.ts TRIAL). /pricing follows this variable, but the home page and /start are static: turning
 * CVL_REVERSE_TRIAL off means removing the home and /start lines in the same deploy.
 */
export const reverseTrialOn = (env: Record<string, string | undefined> = process.env): boolean => env.CVL_REVERSE_TRIAL === '1';

export type ReverseTrialResult =
  | { started: true; endsAt: string }
  | { started: false; reason: 'unknown_account' | 'store' | 'paying' | 'had_override' | 'not_new' };

/**
 * A NEW DIRECT ACCOUNT'S 14 DAYS OF PRO (owner brief 2026-10-20). The same machinery as a promo plan trial
 * (0255): an override with source 'promo', so `cvl_effective_plan` stops reading it the moment `ends_at` passes
 * (the account is Free again, nothing charged, nothing deleted) and the 00:20 refill's `closeEndedTrials`
 * closes it "Trial ended" and claws back what is left of its own credit row. plan_visits = Pro's first step,
 * so pricing v2 reads the 10k allowances.
 *
 * NEVER: a store account (billing_source set, e.g. Shopify, or a site with an `origin`, the store/plugin
 * marker), a paying one, one that ever had an override (comped, trialed, sandboxed), or one with more than
 * the site just created (an owner joining an account they already had). Started once: the last rule makes
 * a second call a no-op. Side effect, by design: the account has used its trial, so a later plan-trial promo
 * code is refused (promo.ts validatePromo's one-trial rule).
 */
export async function startReverseTrial(db: CreditStore, acct: string, now: Date = new Date()): Promise<ReverseTrialResult> {
  return db.transaction(async (tx) => {
    if (!(await lock(tx, acct))) return { started: false as const, reason: 'unknown_account' as const };
    const [a] = await tx.query<{ billing_source: string | null; plan: string | null; sub: string | null; overrides: number; sites: number; marked: number }>(
      `SELECT a.billing_source, a.plan, a.stripe_subscription_id AS sub,
              (SELECT count(*)::int FROM plan_overrides p WHERE p.billing_account_id = a.id) AS overrides,
              (SELECT count(*)::int FROM workspaces w WHERE w.billing_account_id = a.id) AS sites,
              (SELECT count(*)::int FROM workspaces w WHERE w.billing_account_id = a.id AND w.origin IS NOT NULL) AS marked
         FROM billing_accounts a WHERE a.id = $1::uuid`,
      [acct],
    );
    if (!a) return { started: false as const, reason: 'unknown_account' as const };
    if (a.billing_source !== null || a.marked > 0) return { started: false as const, reason: 'store' as const };
    if (a.sub !== null || (a.plan !== null && a.plan !== 'free')) return { started: false as const, reason: 'paying' as const };
    if (a.overrides > 0) return { started: false as const, reason: 'had_override' as const };
    if (a.sites !== 1) return { started: false as const, reason: 'not_new' as const };
    return insertTrial(tx, acct, now, REVERSE_TRIAL_REASON);
  });
}

/** The trial's two rows (its own expiring credit row, and the promo override that lifts the plan), in `tx`. */
async function insertTrial(tx: CreditStore, acct: string, now: Date, reason: string): Promise<ReverseTrialResult> {
  const endsAt = new Date(now.getTime() + REVERSE_TRIAL_DAYS * 86_400_000);
  const posted = await grantWithin(tx, {
    billingAccountId: acct, credits: PRO_STEPS[0]!.creditsPerMonth, expiresAt: endsAt, actorUserId: null, now,
    action: 'plan-trial', reason: `Pro trial, 14 days (${reason === REOFFER_REASON ? 'S36b' : 'S36a'})`,
  });
  if (!posted.ok) return { started: false, reason: 'unknown_account' };
  await tx.exec(
    `INSERT INTO plan_overrides (billing_account_id, plan, plan_visits, source, label, reason, ledger_entry_id, starts_at, ends_at)
     VALUES ($1::uuid, 'pro', $2, 'promo', 'Pro trial', $3, $4, least($5::timestamptz, now()), $6::timestamptz)`,
    [acct, REVERSE_TRIAL_VISITS, reason, posted.entry.id, now.toISOString(), endsAt.toISOString()],
  );
  return { started: true, endsAt: endsAt.toISOString().replace(/\.\d{3}Z$/, 'Z') };
}

/** CVL-388 S36b: whether this account may be offered 14 more days now (reoffer-sql.mjs holds the rule). */
export async function reofferOpen(db: MemberStore, acct: string, now: Date = new Date(), env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const [row] = await db.query<Record<string, unknown>>(REOFFER_STATE_SQL, [acct]);
  return reofferAvailable(row, now, env);
}

/**
 * CVL-388 S36b — THE RE-OFFER, TAKEN. The owner pressed "Start the free trial" at a limit: the same 14 days of Pro
 * at the 10k step as S36a, at most twice more, at least 30 days after the last trial ended. Checked again under the
 * account lock, so two presses start one trial.
 */
export async function startReoffer(db: CreditStore, acct: string, now: Date = new Date(), env: Record<string, string | undefined> = process.env): Promise<ReverseTrialResult | { started: false; reason: 'not_offered' }> {
  return db.transaction(async (tx) => {
    if (!(await lock(tx, acct))) return { started: false as const, reason: 'unknown_account' as const };
    if (!(await reofferOpen(tx, acct, now, env))) return { started: false as const, reason: 'not_offered' as const };
    return insertTrial(tx, acct, now, REOFFER_REASON);
  });
}

/** A running plan trial (promo override), as cvl_whoami shows it; null when there is none. */
export async function trialFor(
  db: MemberStore,
  workspaceId: string,
  now: Date = new Date(),
): Promise<{ plan: PlanId; visits: number | null; ends_at: string; days_left: number } | null> {
  const [r] = await db.query<{ plan: string; plan_visits: number | null; ends_at: string }>(
    `SELECT o.plan, o.plan_visits, ${TS('o.ends_at')} AS ends_at
       FROM workspaces w JOIN plan_overrides o ON o.billing_account_id = w.billing_account_id
      WHERE w.id = $1 AND o.closed_at IS NULL AND o.source = 'promo' AND o.ends_at > $2::timestamptz
      ORDER BY o.ends_at DESC LIMIT 1`,
    [workspaceId, now.toISOString()],
  );
  if (!r || !isPlanId(r.plan)) return null;
  const daysLeft = Math.max(0, Math.ceil((Date.parse(r.ends_at) - now.getTime()) / 86_400_000));
  return { plan: r.plan, visits: r.plan_visits == null ? null : Number(r.plan_visits), ends_at: r.ends_at, days_left: daysLeft };
}
