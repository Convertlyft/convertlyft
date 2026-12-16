/**
 * CVL-589 (CVL-585 S2 PR 2): THE PLAN METADATA, ONE BUILDER for the three Stripe writers that put a plan on a
 * subscription: the first Checkout (session and subscription_data, stripe-client.ts), the immediate change
 * (changeSubscriptionPlan) and the scheduled change (scheduleDowngrade's phases, stripe-subscription.ts).
 *
 * `referral_code` is the affiliate kept on the account: since CVL-586 the OpenPartner click id its sign-up came from (a
 * record for whoever reads the subscription; OpenPartner itself credits payments through the Customer's
 * openpartner_user_id, stripe-client.ts tagAffiliateCustomer). It rides only when
 * the account has an affiliate kept on it (billing_accounts.affiliate_code, set once at sign-up by signup-stitch.ts
 * onSignedUp), passed in by the writer's caller from that stored code, never from anything the browser sent. Every
 * request type makes the caller say it (`referralCode: string | null`). It is only ever added: a writer given null
 * leaves a code already on the subscription alone (Stripe merges metadata on an update), and both of a schedule's
 * phases carry it too, as every plan writer does.
 */
import type { PgDriver } from './connections-store.ts';

export const REFERRAL_CODE_KEY = 'referral_code';

/**
 * The affiliate kept on a site's account (billing_accounts.affiliate_code, set once at sign-up), for a writer's
 * `referralCode`. The stored code only: never one a request carries.
 */
export async function storedAffiliateCode(db: PgDriver, workspaceId: string): Promise<string | null> {
  const [a] = await db.query<{ code: string | null }>(
    `select a.affiliate_code as code from billing_accounts a join workspaces w on w.billing_account_id = a.id where w.id = $1::uuid`,
    [workspaceId],
  );
  return a?.code ?? null;
}

/**
 * CVL-586: the affiliate kept on a site's account and the account's id, for the first Checkout: OpenPartner credits the
 * account's payments through its Stripe Customer's openpartner_user_id (stripe-client.ts tagAffiliateCustomer). Null
 * for an account with none, which includes every account that had paid before its sign-up (signup-stitch.ts).
 */
export async function storedAffiliate(db: PgDriver, workspaceId: string): Promise<{ code: string; billingAccountId: string } | null> {
  const [a] = await db.query<{ code: string | null; id: string }>(
    `select a.affiliate_code as code, a.id::text as id from billing_accounts a join workspaces w on w.billing_account_id = a.id where w.id = $1::uuid`,
    [workspaceId],
  );
  return a?.code ? { code: a.code, billingAccountId: a.id } : null;
}

export interface PlanMetadata {
  readonly workspaceId: string;
  readonly plan: string;
  readonly interval: string;
  readonly visits: number | null;
  readonly actorUserId: string | null;
  readonly priceVersion?: number | null;
  readonly referralCode: string | null;
}

/** The plan's metadata, unprefixed and in a fixed order. */
export function planMetadata(m: PlanMetadata): Array<readonly [string, string]> {
  const pairs: Array<readonly [string, string]> = [
    ['workspace_id', m.workspaceId],
    ['cvl_kind', 'plan'],
    ['cvl_plan', m.plan],
    ['cvl_interval', m.interval],
  ];
  if (m.visits !== null) pairs.push(['cvl_visits', String(m.visits)]);
  if (m.actorUserId !== null) pairs.push(['cvl_actor', m.actorUserId]);
  if (m.priceVersion != null) pairs.push(['cvl_price_version', String(m.priceVersion)]);
  pairs.push(...referralPairs(m.referralCode));
  return pairs;
}

/** `referral_code` for an attached account; nothing otherwise. */
export function referralPairs(code: string | null): Array<readonly [string, string]> {
  return code ? [[REFERRAL_CODE_KEY, code]] : [];
}

/** The same pairs under a form prefix: `metadata[k]`, `phases[1][metadata][k]`. */
export function prefixed(prefix: string, pairs: ReadonlyArray<readonly [string, string]>): Array<readonly [string, string]> {
  return pairs.map(([k, v]) => [`${prefix}[${k}]`, v] as const);
}
