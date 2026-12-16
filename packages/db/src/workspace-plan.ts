import type { MemberStore } from './members';
import {
  type PlanEntitlements,
  type PlanId,
  type PlanInterval,
  type SoldPlanId,
  isPlanId,
  isPlanInterval,
  isSoldPlanId,
  hasStep,
  planEntitlements,
} from './plans';

/**
 * WHAT A PLAN WRITE ACTUALLY NEEDS: one statement. Declared narrowly rather
 * than taking the full `PgDriver`, for the reason `credit-ledger.ts`'s
 * `CreditStore` header sets out at length — `apps/connect-server` carries a
 * driver WITHOUT `close` (it does not own the pool lifecycle, the server
 * does), and the Stripe webhook sets the tier inside a transaction opened from
 * that driver. Without this the write would need a cast, and a cast at a money
 * boundary is the one place a type should not be talked out of its objection.
 *
 * A full `PgDriver` still satisfies it, so every existing caller is unchanged.
 */
export interface PlanWriteStore {
  exec(sql: string, params?: unknown[]): Promise<void>;
}

/**
 * D4 / §9 — the tier a workspace is on. One source of truth,
 * `workspaces.plan`, added by migration 0131.
 *
 * READ THE HEADER OF 0131 BEFORE CHANGING ANYTHING HERE. The column is
 * NULLABLE with no default and no backfill, and every function below is built
 * to keep `null` meaning what it means: nobody has ever said. It is the same
 * posture `workspace-timezone.ts` keeps for D21, with ONE deliberate
 * difference — timezone has a safe fallback (`DEFAULT_TIMEZONE`, which is what
 * the ~105 hardcoded boundaries already do), and a plan has none. There is no
 * honest "what tier would this be if nobody said", so nothing here invents one.
 */

/** A tier given without Stripe (0255 plan_overrides): a comp, a plan trial or a sandbox checkout. */
export interface PlanOverride {
  id: string;
  plan: PlanId;
  source: 'admin' | 'promo' | 'sandbox';
  label: string | null;
  /** `2026-10-25T12:00:00Z`; null = until an admin ends it. */
  endsAt: string | null;
}

export interface WorkspacePlan {
  /** Exactly what the PAID column holds (billing_accounts.plan, written only by
   *  the Stripe webhook). NULL = nobody has said. */
  stored: PlanId | null;
  /**
   * 0255 — THE tier the account is on: the higher of `stored` and the best live
   * override (`cvl_effective_plan`). Entitlements follow this one.
   */
  effective: PlanId | null;
  /** The tier the monthly refill grants by: `effective` without plan trials,
   *  whose credits are their own promo row (R11 C1). */
  creditPlan: PlanId | null;
  /** The live override, when there is one. */
  override: PlanOverride | null;
  /**
   * Whether anyone ever said (of the EFFECTIVE tier). Carried separately so the Billing room can say
   * "no plan on file" rather than asserting a tier — the same reason
   * `WorkspaceTimezone.captured` exists.
   */
  assigned: boolean;
  /** The EFFECTIVE tier's numbers, or `null` when there is no tier. Never a guess. */
  entitlements: PlanEntitlements | null;
  /** How the tier is billed (0149): month or year from the Stripe subscription,
   *  or null when there is no paid subscription on file — never a default. */
  interval: PlanInterval | null;
  /** 0268: the Scale step bought (visits a month), or null — the base step, or
   *  not Scale. `entitlements` already carries the step's numbers. */
  visits: number | null;
}

/**
 * The tier on file. A row that does not exist, and a row whose column is null,
 * both read as unassigned — a missing workspace must not take a billing read
 * down, and there is nothing to distinguish for the reader: in both cases
 * nobody has said.
 *
 * A value the CHECK could not have produced (a column widened by hand, a
 * database that skipped 0131's constraint) is also read as unassigned rather
 * than passed through. Better to say "we do not know" than to hand a renderer
 * a tier id it has no entry for.
 */
export async function getWorkspacePlan(
  db: MemberStore,
  workspaceId: string,
): Promise<WorkspacePlan> {
  const rows = await db.query<{
    plan: string | null;
    plan_interval: string | null;
    plan_visits: number | string | null;
    effective: string | null;
    credit_plan: string | null;
    o_id: string | null;
    o_plan: string | null;
    o_source: PlanOverride['source'] | null;
    o_label: string | null;
    o_ends: string | null;
    o_visits: number | string | null;
  }>(
    `SELECT a.plan, a.plan_interval, a.plan_visits,
            public.cvl_effective_plan(a.id) AS effective,
            public.cvl_effective_plan(a.id, false) AS credit_plan,
            o.id::text AS o_id, o.plan AS o_plan, o.source AS o_source, o.label AS o_label,
            to_char(o.ends_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS o_ends,
            o.plan_visits AS o_visits
       FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id
       LEFT JOIN LATERAL public.cvl_plan_override(a.id) o ON true
      WHERE w.id = $1`,
    [workspaceId],
  );
  const row = rows[0];
  const read = (v: string | null | undefined): PlanId | null => (isPlanId(v) ? v : null);
  const stored = read(row?.plan);
  const effective = read(row?.effective);
  const rawInterval = row?.plan_interval ?? null;
  const interval = stored !== null && isPlanInterval(rawInterval) ? rawInterval : null;
  // 0268/0346: the step bought rides with 'scale' or 'pro' only, and the effective tier reads at it.
  const rawVisits = row?.plan_visits;
  const storedVisits = hasStep(stored) && rawVisits != null && Number.isInteger(Number(rawVisits)) ? Number(rawVisits) : null;
  // 0358: a comp at a step (Pro 500k) is read at its step when the comp is the plan in force.
  const compVisits = row?.o_visits != null && row.o_plan === row.effective && hasStep(read(row?.effective)) ? Number(row.o_visits) : null;
  const visits = compVisits !== null ? Math.max(compVisits, storedVisits ?? 0) : storedVisits;
  const oPlan = read(row?.o_plan);
  const override: PlanOverride | null = row?.o_id && oPlan && row.o_source
    ? { id: row.o_id, plan: oPlan, source: row.o_source, label: row.o_label, endsAt: row.o_ends }
    : null;
  return {
    stored,
    effective,
    creditPlan: read(row?.credit_plan),
    override,
    assigned: effective !== null,
    entitlements: planEntitlements(effective, hasStep(effective) ? visits : null),
    interval,
    visits,
  };
}

/**
 * Set (or clear) the tier.
 *
 * `null` clears it back to "nobody has said", which is a state the product has
 * to be able to return to: a plan recorded by mistake must be removable without
 * asserting a different wrong one in its place.
 *
 * THERE IS STILL NO ROUTE THAT CALLS THIS, AND THERE MUST NOT BE. Phase 6
 * refused one because "a self-service write with no payment behind it hands any
 * owner the Agency entitlements for nothing — a paywall with the gate left
 * open". Payment arrived on 2026-08-27 (the owner supplied a Stripe test
 * account, reversing D2) and the refusal is unchanged: the ONE caller is
 * `apps/connect-server/lib/stripe-webhook.ts`, which runs only after Stripe has
 * signed a completed payment for the tier being written. A client cannot reach
 * it. Adding an HTTP handler in front of this function would re-open exactly
 * the hole payment was supposed to close.
 *
 * The interval (0149) travels with the tier and is cleared with it: a plan
 * without a paid subscription behind it has no billing period to record. So
 * does the Scale step (0268, `visits`): it is stored only with 'scale'.
 */
export async function setWorkspacePlan(
  db: PlanWriteStore,
  workspaceId: string,
  plan: PlanId | null,
  interval: PlanInterval | null = null,
  visits: number | null = null,
): Promise<void> {
  await db.exec(
    'UPDATE billing_accounts SET plan = $1, plan_interval = $2, plan_visits = $3 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $4)',
    // Pricing v2: Pro carries its visit step too (0346); Pro bought without one (v1) stores null.
    [plan, interval, hasStep(plan) ? visits : null, workspaceId],
  );
}

/** The Stripe customer the first completed Checkout handed back, or null when
 *  nobody has completed one (0148). Null is the honest "no billing page to open". */
export async function getStripeCustomer(db: MemberStore, workspaceId: string): Promise<string | null> {
  const rows = await db.query<{ stripe_customer_id: string | null }>(
    'SELECT a.stripe_customer_id FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id WHERE w.id = $1',
    [workspaceId],
  );
  return rows[0]?.stripe_customer_id ?? null;
}

/**
 * True when the workspace's billing account is billed through Shopify (installed
 * from the App Store, 0329). Such an account never reaches Stripe: App Store rule
 * 1.2.1 bills a merchant through Shopify, so every Stripe money door refuses it.
 */
export async function billedByShopify(db: MemberStore, workspaceId: string): Promise<boolean> {
  const rows = await db.query<{ billing_source: string | null }>(
    'SELECT a.billing_source FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id WHERE w.id = $1',
    [workspaceId],
  );
  return rows[0]?.billing_source === 'shopify';
}

/**
 * Records the account's Stripe customer the FIRST time one is handed back, and
 * never replaces it: the subscription, its invoices and the saved card live on
 * that customer, and the room, the portal, plan changes and the dunning door all
 * read it. Checkout names it on every later session (`stripe-client.ts`); this is
 * the second lock, for a session that somehow names another (walked 2026-10-14).
 * The switch runbook clears the column on purpose before live keys (spec §8).
 */
export async function setStripeCustomer(
  db: PlanWriteStore,
  workspaceId: string,
  customerId: string,
): Promise<void> {
  await db.exec(
    'UPDATE billing_accounts SET stripe_customer_id = coalesce(stripe_customer_id, $1) WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $2)',
    [customerId, workspaceId],
  );
}

/**
 * SEC-06 (0238) — which subscription the plan on file belongs to, and when it
 * last changed, so a late or stale `customer.subscription.deleted` cannot end
 * a newer one. `subscriptionId` null keeps what is on file; the time only
 * moves forward.
 */
export async function recordSubscription(
  db: PlanWriteStore,
  workspaceId: string,
  subscriptionId: string | null,
  at: Date,
): Promise<void> {
  await db.exec(
    `UPDATE billing_accounts
        SET stripe_subscription_id = coalesce($2, stripe_subscription_id),
            plan_changed_at = greatest(coalesce(plan_changed_at, $3::timestamptz), $3::timestamptz)
      WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
    [workspaceId, subscriptionId, at.toISOString()],
  );
}

/** True when a deletion is for a subscription that is not the one on file, or
 *  was created before the last billing change. Nothing on file = not stale. */
export async function isStaleCancellation(
  db: MemberStore,
  workspaceId: string,
  subscriptionId: string | null,
  createdAt: Date | null,
): Promise<boolean> {
  const rows = await db.query<{ sub: string | null; changed: string | Date | null }>(
    'SELECT a.stripe_subscription_id AS sub, a.plan_changed_at AS changed FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id WHERE w.id = $1',
    [workspaceId],
  );
  const onFile = rows[0];
  if (!onFile) return false;
  if (onFile.sub && subscriptionId && onFile.sub !== subscriptionId) return true;
  if (onFile.changed && createdAt && createdAt.getTime() < new Date(onFile.changed).getTime()) return true;
  return false;
}

/* ------------------------------------------------------------------------- *
 * 0270 — what the subscription is doing next
 * ------------------------------------------------------------------------- */

export interface PendingChange {
  readonly plan: SoldPlanId;
  readonly interval: PlanInterval | null;
  /** The Scale step; null on every other tier. */
  readonly visits: number | null;
}

export interface SubscriptionState {
  /** When the current paid period ends, ISO; null = no paid period on file. */
  periodEnd: string | null;
  /** Stripe will end the subscription at `periodEnd`: the owner cancelled, or dunning ran out. */
  cancelAtPeriodEnd: boolean;
  /** A cheaper tier scheduled for the period end; the plan column moves when Stripe reports it. */
  pending: PendingChange | null;
  /** The Stripe subscription schedule carrying `pending`. */
  scheduleId: string | null;
  /** The earliest unpaid invoice of the current failure run, ISO; null = paid up. */
  paymentFailedAt: string | null;
  /** The Stripe subscription on file (0238) — what "keep" un-cancels, even when it is not listed as active. */
  subscriptionId: string | null;
}

const iso = (v: string | Date | null | undefined): string | null => (v == null ? null : new Date(v).toISOString());

export async function getSubscriptionState(db: MemberStore, workspaceId: string): Promise<SubscriptionState> {
  const rows = await db.query<{
    plan_period_end: string | Date | null;
    plan_cancel_at_period_end: boolean;
    pending_plan: string | null;
    pending_plan_visits: number | string | null;
    pending_interval: string | null;
    stripe_schedule_id: string | null;
    payment_failed_at: string | Date | null;
    stripe_subscription_id: string | null;
  }>(
    `SELECT a.plan_period_end, a.plan_cancel_at_period_end, a.pending_plan, a.pending_plan_visits, a.pending_interval,
            a.stripe_schedule_id, a.payment_failed_at, a.stripe_subscription_id
       FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id WHERE w.id = $1`,
    [workspaceId],
  );
  const r = rows[0];
  const plan = r?.pending_plan;
  const pending: PendingChange | null = isSoldPlanId(plan)
    ? {
        plan,
        interval: isPlanInterval(r?.pending_interval) ? r!.pending_interval as PlanInterval : null,
        visits: hasStep(plan) && r?.pending_plan_visits != null ? Number(r.pending_plan_visits) : null,
      }
    : null;
  return {
    periodEnd: iso(r?.plan_period_end),
    cancelAtPeriodEnd: r?.plan_cancel_at_period_end === true,
    pending,
    scheduleId: r?.stripe_schedule_id ?? null,
    paymentFailedAt: iso(r?.payment_failed_at),
    subscriptionId: r?.stripe_subscription_id ?? null,
  };
}

/** The period end and the cancel flag, as Stripe's signed subscription event states them. */
export async function recordSubscriptionPeriod(
  db: PlanWriteStore,
  workspaceId: string,
  state: { periodEnd: Date | null; cancelAtPeriodEnd: boolean },
): Promise<void> {
  await db.exec(
    `UPDATE billing_accounts SET plan_period_end = $2, plan_cancel_at_period_end = $3
      WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
    [workspaceId, state.periodEnd?.toISOString() ?? null, state.cancelAtPeriodEnd],
  );
}

/** A paid invoice names the end of the period it bought; the cancel flag is the subscription's, left alone. */
export async function recordPeriodEnd(db: PlanWriteStore, workspaceId: string, periodEnd: Date): Promise<void> {
  await db.exec(
    'UPDATE billing_accounts SET plan_period_end = $2 WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)',
    [workspaceId, periodEnd.toISOString()],
  );
}

/** The downgrade Stripe has been asked to schedule (null clears it), with the schedule that carries it. */
export async function setPendingChange(
  db: PlanWriteStore,
  workspaceId: string,
  pending: PendingChange | null,
  scheduleId: string | null,
): Promise<void> {
  await db.exec(
    `UPDATE billing_accounts
        SET pending_plan = $2, pending_interval = $3, pending_plan_visits = $4, stripe_schedule_id = $5
      WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
    [workspaceId, pending?.plan ?? null, pending?.interval ?? null, hasStep(pending?.plan) ? pending!.visits : null, scheduleId],
  );
}

/** The earliest failure of the run wins: the grace period runs from the first unpaid invoice. */
export async function markPaymentFailed(db: PlanWriteStore, workspaceId: string, at: Date): Promise<void> {
  await db.exec(
    `UPDATE billing_accounts SET payment_failed_at = coalesce(payment_failed_at, $2::timestamptz)
      WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
    [workspaceId, at.toISOString()],
  );
}

export async function clearPaymentFailed(db: PlanWriteStore, workspaceId: string): Promise<void> {
  await db.exec('UPDATE billing_accounts SET payment_failed_at = NULL WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)', [workspaceId]);
}

/** The subscription has ended: no period, no pending change, no schedule, nothing unpaid. */
export async function clearSubscriptionState(db: PlanWriteStore, workspaceId: string): Promise<void> {
  await db.exec(
    `UPDATE billing_accounts
        SET plan_period_end = NULL, plan_cancel_at_period_end = false, pending_plan = NULL, pending_interval = NULL,
            pending_plan_visits = NULL, stripe_schedule_id = NULL, payment_failed_at = NULL
      WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1)`,
    [workspaceId],
  );
}

export interface PlanChangeRequestInput {
  workspaceId: string;
  actorUserId: string | null;
  kind: 'downgrade' | 'cancel' | 'keep';
  from: { plan: PlanId | null; interval: PlanInterval | null; visits: number | null };
  to: { plan: PlanId; interval: PlanInterval | null; visits: number | null } | null;
  reasons: readonly string[];
  note: string | null;
}

/** The downgrade survey (spec §5.6): a record for the Admin Portal, never a trigger. */
export async function recordPlanChangeRequest(db: PlanWriteStore, input: PlanChangeRequestInput): Promise<void> {
  await db.exec(
    `INSERT INTO plan_change_requests
       (billing_account_id, workspace_id, actor_user_id, kind, from_plan, from_visits, from_interval, to_plan, to_visits, to_interval, reasons, note)
     SELECT billing_account_id, id, $2, $3, $4, $5, $6, $7, $8, $9, $10::text[], $11 FROM workspaces WHERE id = $1`,
    [
      input.workspaceId, input.actorUserId, input.kind,
      input.from.plan, input.from.visits, input.from.interval,
      input.to?.plan ?? null, input.to?.visits ?? null, input.to?.interval ?? null,
      [...input.reasons], input.note,
    ],
  );
}

/**
 * 0245 — put a site on its owner's billing account, so every site they own
 * draws from one pool. The insert trigger gave the workspace a fresh account;
 * if the owner already has one, the workspace moves onto it and the fresh one
 * (empty, unowned) is removed. Otherwise the fresh one becomes theirs.
 */
export async function attachBillingAccount(
  db: MemberStore & PlanWriteStore,
  workspaceId: string,
  ownerUserId: string,
): Promise<string> {
  const [mine] = await db.query<{ id: string }>(
    'SELECT billing_account_id AS id FROM workspaces WHERE id = $1',
    [workspaceId],
  );
  if (!mine) throw new Error(`attachBillingAccount: no workspace ${workspaceId}`);
  const [owned] = await db.query<{ id: string }>('SELECT id FROM billing_accounts WHERE owner_user_id = $1', [
    ownerUserId,
  ]);
  if (!owned) {
    try {
      await db.exec('UPDATE billing_accounts SET owner_user_id = $1 WHERE id = $2 AND owner_user_id IS NULL', [
        ownerUserId,
        mine.id,
      ]);
      return mine.id;
    } catch (cause) {
      // Two first sites at once: the other request made the account first.
      if ((cause as { code?: string }).code !== '23505') throw cause;
      return attachBillingAccount(db, workspaceId, ownerUserId);
    }
  }
  if (owned.id === mine.id) return mine.id;
  await db.exec('UPDATE workspaces SET billing_account_id = $1 WHERE id = $2', [owned.id, workspaceId]);
  await db.exec(
    `DELETE FROM billing_accounts a
      WHERE a.id = $1 AND a.owner_user_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.billing_account_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM credit_ledger l WHERE l.billing_account_id = a.id)`,
    [mine.id],
  );
  return owned.id;
}
