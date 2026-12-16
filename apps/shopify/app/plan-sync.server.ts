import { setShopPlan, shopifyPlanFor, type ShopifyPlan } from "@convertlyft/db/shopify-plan";
import { readActivePlan } from "./billing.server";
import { db } from "./db.server";

/**
 * The shop's plan as Shopify reports it, written to its Convertlyft account
 * through 0355's set_shop_plan (the only path a paid plan has for this app's
 * database role). Called when the app home opens and on app_subscriptions/update.
 */
export async function syncShopPlan(
  admin: { graphql(query: string): Promise<Response> },
  shop: string,
): Promise<{ plan: ShopifyPlan; interval: "month" | "year" }> {
  const active = await readActivePlan(admin);
  const plan = shopifyPlanFor(active.name);
  if (!plan) throw new Error(`Shopify reports a plan we never created: ${active.name}`);
  await setShopPlan(await db(), shop, plan.handle, active.interval);
  return { plan, interval: active.interval };
}
