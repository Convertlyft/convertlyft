import type { PgDriver } from './driver';

/**
 * THE 7 SHOPIFY APP PRICING PLANS (created in the Partner Dashboard 2026-10-16; pricing v2,
 * same steps and prices as the website — pricing-v2.ts). Handles are permanent on Shopify's
 * side, and `name` is what Shopify reports back in activeSubscriptions. The allow-list the
 * database trusts is 0355's set_shop_plan; this list is the app's copy, pinned by
 * tests/shopify-plan.test.ts against it.
 */
export interface ShopifyPlan {
  readonly handle: string;
  readonly name: string;
  readonly plan: 'free' | 'pro';
  /** Visits a month for a Pro step (billing_accounts.plan_visits); null for Free. */
  readonly visits: number | null;
}

const pro = (k: number): ShopifyPlan => ({ handle: `pro-${k}k`, name: `Pro ${k}k visits`, plan: 'pro', visits: k * 1000 });

export const SHOPIFY_PLANS: readonly ShopifyPlan[] = [
  { handle: 'free-5k', name: 'Free', plan: 'free', visits: null },
  pro(10),
  pro(25),
  pro(50),
  pro(100),
  pro(250),
  pro(500),
];

/** The plan an active subscription's name names, or null for one we never created. */
export function shopifyPlanFor(subscriptionName: string): ShopifyPlan | null {
  return SHOPIFY_PLANS.find((p) => p.name === subscriptionName) ?? null;
}

/** Writes the shop's plan through 0355's definer (the only path a paid plan has for cvl_shopify). */
export async function setShopPlan(db: PgDriver, shopDomain: string, handle: string, interval: 'month' | 'year' | string): Promise<void> {
  await db.query('SELECT shopify_app.set_shop_plan($1, $2, $3)', [shopDomain, handle, interval]);
}
