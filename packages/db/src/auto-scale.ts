import type { PgDriver } from './driver';
import { PRO_STEPS, type V2Step } from './pricing-v2';
import { PRICING } from './owner-words';

/**
 * PRICING V2 — V5 AUTO-SCALE AND THE NUDGE (pricing-v2-build-plan.md; owner via Orchestrator 2026-10-16).
 *
 * Off unless the owner sets a monthly limit (billing_accounts.auto_scale_cap_usd, 0350). Monthly Pro
 * only. Auto-scale ONLY EVER MOVES UP ("No surprise bills"): to the smallest step that covers this
 * month's counted visits, never priced above the limit — the limit is the most the monthly bill can
 * become, the same meaning the Shopify capped usage charge carries (V6). The owner is emailed first;
 * moving back down is always the owner's press.
 */

/** The step an account on `planVisits` moves UP to for `monthVisits`, or null (fits, no room under the limit, top step). */
export function autoScaleTarget(planVisits: number | null, monthVisits: number, capUsd: number | null): V2Step | null {
  if (capUsd === null || planVisits === null || monthVisits <= planVisits) return null;
  const fits = PRO_STEPS.find((s) => s.visits >= monthVisits) ?? PRO_STEPS.at(-1)!;
  // Never above the limit: the biggest affordable step above today's, if the fitting one costs too much.
  const target = [...PRO_STEPS].reverse().find((s) => s.visits > planVisits && s.visits <= fits.visits && s.priceUsdMonthly <= capUsd);
  return target ?? null;
}

/** Auto-scale off: both last month and this month over the step → suggest moving up. */
export function nudgeDue(planVisits: number | null, lastMonthVisits: number, monthVisits: number): boolean {
  return planVisits !== null && lastMonthVisits > planVisits && monthVisits > planVisits;
}

/** Last month's visits fit a LOWER step than the one on file: the step to mention, or null. Never acted on. */
export function lowerStepFits(planVisits: number | null, lastMonthVisits: number): V2Step | null {
  if (planVisits === null) return null;
  const fits = PRO_STEPS.find((s) => s.visits >= lastMonthVisits) ?? null;
  return fits && fits.visits < planVisits ? fits : null;
}

/** The limit an owner may set: at least today's step price (anything lower could never move). */
export function capRefusal(capUsd: number | null, planVisits: number | null, interval: string | null): string | null {
  if (capUsd === null) return null;
  if (interval !== 'month') return `${PRICING.autoScale} works on monthly billing only.`;
  if (!Number.isFinite(capUsd) || capUsd <= 0) return 'Set a monthly limit above $0.';
  // The column is numeric(10,2) (0350): more would fail the write, and in the webhook roll back the plan just paid for.
  if (capUsd > 99_999_999.99) return 'Set a monthly limit under $100,000,000.';
  const now = PRO_STEPS.find((s) => s.visits === planVisits) ?? PRO_STEPS[0]!;
  return capUsd < now.priceUsdMonthly ? `Set a monthly limit of at least $${now.priceUsdMonthly}, your price today.` : null;
}

export interface AutoScaleAccount {
  account_id: string;
  ws: string;
  /** The oldest site's name: the notices are the account's, sent through it. */
  name: string;
  plan_visits: number | null;
  interval: string | null;
  cap: number | null;
  customer: string | null;
  pending: boolean;
  this_month: number;
  last_month: number;
  auto_scaled_at: string | null;
  auto_scaled_from: number | null;
}

/** Every monthly Pro account with what the rules above need. `month`/`last` are YYYY-MM-01. */
export async function autoScaleAccounts(db: PgDriver, month: string, last: string): Promise<AutoScaleAccount[]> {
  const rows = await db.query<AutoScaleAccount & { cap: string | null }>(
    `select a.id::text as account_id, (array_agg(w.id order by w.created_at, w.id))[1]::text as ws,
            (array_agg(w.name order by w.created_at, w.id))[1] as name,
            a.plan_visits, a.plan_interval as interval, a.auto_scale_cap_usd::text as cap,
            a.stripe_customer_id as customer,
            (a.pending_plan is not null or a.stripe_schedule_id is not null) as pending,
            coalesce((select u.visits from account_usage_month u where u.account_id = a.id and u.month = $1::date), 0)::int as this_month,
            coalesce((select u.visits from account_usage_month u where u.account_id = a.id and u.month = $2::date), 0)::int as last_month,
            a.auto_scaled_at::text, a.auto_scaled_from
       from billing_accounts a join workspaces w on w.billing_account_id = a.id
      where public.cvl_effective_plan(a.id) = 'pro' and a.plan = 'pro' and a.plan_interval = 'month'
      group by a.id`,
    [month, last],
  );
  return rows.map((r) => ({ ...r, cap: r.cap === null ? null : Number(r.cap) }));
}

export async function setAutoScaleCap(db: PgDriver, workspaceId: string, capUsd: number | null): Promise<void> {
  await db.exec(
    `update billing_accounts set auto_scale_cap_usd = $2 where id = (select billing_account_id from workspaces where id = $1)`,
    [workspaceId, capUsd],
  );
}

/** CVL-588 S7: a comp in force on billing account `a` (an admin override, compPlan), which is never asked for a limit (Q19). */
export const COMPED = `exists (select 1 from public.cvl_plan_override(a.id) o where o.source = 'admin')`;

/**
 * CVL-588 S7: who must keep a monthly limit (it cannot be turned off), as a condition on billing_accounts `a`: a paid
 * Stripe subscription on the top step, billed monthly (monthlyLimitRequired). Never a comp (stored 'free', or an admin
 * override in force, even over a paying subscription), never Shopify-billed (its extra visits come later, through
 * Shopify). The one copy: the account read, the email sweep and the charge (S6) use it.
 */
export const LIMIT_REQUIRED_WHERE = `a.plan = 'pro' and a.plan_visits = ${PRO_STEPS.at(-1)!.visits} and a.plan_interval = 'month'
        and a.stripe_subscription_id is not null and a.billing_source is distinct from 'shopify' and not ${COMPED}`;

export async function limitRequiredFor(db: PgDriver, workspaceId: string): Promise<boolean> {
  const [r] = await db.query<{ required: boolean }>(
    `select exists (select 1 from billing_accounts a join workspaces w on w.billing_account_id = a.id where w.id = $1 and ${LIMIT_REQUIRED_WHERE}) as required`,
    [workspaceId],
  );
  return r?.required === true;
}

/** CVL-588 S7: whether this site's account is comped (Q19: never asked for a limit, at checkout or on a change). */
export async function compedFor(db: PgDriver, workspaceId: string): Promise<boolean> {
  const [r] = await db.query<{ comped: boolean }>(
    `select exists (select 1 from billing_accounts a join workspaces w on w.billing_account_id = a.id where w.id = $1 and ${COMPED}) as comped`,
    [workspaceId],
  );
  return r?.comped === true;
}

export async function getAutoScaleCap(db: PgDriver, workspaceId: string): Promise<number | null> {
  const [r] = await db.query<{ cap: string | null }>(
    `select a.auto_scale_cap_usd::text as cap from billing_accounts a join workspaces w on w.billing_account_id = a.id where w.id = $1`,
    [workspaceId],
  );
  return r?.cap == null ? null : Number(r.cap);
}

/** After Stripe accepted an auto-scale move: the stamp the receipt email is sent from. */
export async function stampAutoScaled(db: PgDriver, accountId: string, fromVisits: number | null): Promise<void> {
  await db.exec(`update billing_accounts set auto_scaled_at = now(), auto_scaled_from = $2 where id = $1`, [accountId, fromVisits]);
}
