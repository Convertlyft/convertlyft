import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { syncShopPlan } from "../plan-sync.server";

// app_subscriptions/update: a plan was chosen, changed or cancelled. The body is
// only the signal; the plan is re-read from Shopify (option A, never trusted).
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, admin } = await authenticate.webhook(request);
  // No admin = no offline session: the shop already uninstalled. Nothing to sync.
  if (admin) await syncShopPlan(admin, shop);
  return new Response();
};
