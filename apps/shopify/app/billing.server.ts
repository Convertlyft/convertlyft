// Shopify App Pricing (T16, owner ruling option A): the shop's plan is whatever
// Shopify says the installation's active subscription is, read here on the
// server. Never the redirect after plan selection and never a webhook body.

interface GraphqlClient {
  graphql(query: string): Promise<Response>;
}

interface Subscription {
  name: string;
  status: string;
  lineItems: { plan: { pricingDetails: { __typename?: string; interval?: string } } }[];
}

export interface ActivePlan {
  /* [removed when published: a note that named a real site or a private business detail] */
  name: string;
  interval: "month" | "year";
}

const QUERY = `#graphql
  query ConvertlyftActivePlan {
    currentAppInstallation {
      activeSubscriptions {
        name
        status
        lineItems { plan { pricingDetails { __typename ... on AppRecurringPricing { interval } } } }
      }
    }
  }`;

/** No active subscription is the Free plan (Shopify App Pricing keeps Free as no charge). */
export function activePlan(subs: Subscription[]): ActivePlan {
  const active = subs.find((s) => s.status === "ACTIVE");
  if (!active) return { name: "Free", interval: "month" };
  const annual = active.lineItems.some((l) => l.plan.pricingDetails.interval === "ANNUAL");
  return { name: active.name, interval: annual ? "year" : "month" };
}

export async function readActivePlan(admin: GraphqlClient): Promise<ActivePlan> {
  const body = (await (await admin.graphql(QUERY)).json()) as {
    data?: { currentAppInstallation: { activeSubscriptions: Subscription[] } };
    errors?: { message: string }[];
  };
  if (!body.data) throw new Error(`activeSubscriptions query failed: ${body.errors?.map((e) => e.message).join("; ")}`);
  return activePlan(body.data.currentAppInstallation.activeSubscriptions);
}

/** Shopify's own plan page for this app, where the merchant picks or changes a plan. */
export function pricingPlansUrl(shopDomain: string, appHandle: string): string {
  const store = shopDomain.replace(/\.myshopify\.com$/, "");
  return `https://admin.shopify.com/store/${store}/charges/${appHandle}/pricing_plans`;
}
