import type { MemberStore } from './members';
import { PRO_STEPS, type V2Step } from './pricing-v2';
import { planEntitlements } from './plans';
import { billedByShopify, getWorkspacePlan } from './workspace-plan';

/**
 * [removed when published: a note that named a real site or a private business detail]
 * visits, the next step's numbers (never a price: no price is shown in the app) and where Upgrade goes. Read by
 * readShownUsage, so /connect/usage, cvl_usage and its REST twin carry the same three fields.
 */
export interface UpgradeFacts {
  plan: { name: string; visits: number | null } | null;
  /** The next Pro step's numbers; null on the top step (talk to us), on a v1 tier, or with no plan on file. */
  next: { visits: number; keywords: number; briefs: number } | null;
  /**
   * Billing for a Stripe-billed account; Shopify's own plan page for a Shopify-billed one (App Store rule 1.2.1).
   * url null: the seat asking has no billing right, so the prompt says to ask the owner instead.
   */
  upgrade: { to: 'billing' | 'shopify'; url: string | null };
}

/** Shopify's own plan page for the app — the same URL as apps/shopify billing.server.ts pricingPlansUrl (a test holds them equal). */
export function shopifyPlansUrl(shopDomain: string, env: Record<string, string | undefined> = globalThis.process?.env ?? {}): string {
  const store = shopDomain.replace(/\.myshopify\.com$/, '');
  return `https://admin.shopify.com/store/${store}/charges/${env.SHOPIFY_APP_HANDLE ?? 'convertlyft'}/pricing_plans`;
}

/** The step above the one on file: Free → the first Pro step; a Pro step → the next; the top step or any other tier → none. */
export function nextStep(plan: string | null, visits: number | null): V2Step | null {
  if (plan === 'free') return PRO_STEPS[0]!;
  if (plan !== 'pro') return null;
  const at = PRO_STEPS.findIndex((s) => s.visits === visits);
  return PRO_STEPS[(at < 0 ? 0 : at) + 1] ?? null;
}

/** The installed shop's domain for this site's account (0431), or null when none can be read. */
async function shopDomain(db: MemberStore, workspaceId: string): Promise<string | null> {
  try {
    const [row] = await db.query<{ shop: string | null }>('select public.cvl_workspace_shop_domain($1) as shop', [workspaceId]);
    return row?.shop ?? null;
  } catch (error) {
    console.error('[usage] could not read the shop domain:', (error as Error).message);
    return null;
  }
}

export async function readUpgrade(db: MemberStore, workspaceId: string, opts: { billing: boolean }): Promise<UpgradeFacts> {
  const plan = await getWorkspacePlan(db, workspaceId);
  // Read under v2 (readShownUsage calls this only with the switch on): Free 5k and Pro by its step.
  const ent = planEntitlements(plan.effective, plan.visits, true);
  const step = nextStep(plan.effective, plan.visits);
  const shopify = await billedByShopify(db, workspaceId);
  let url: string | null = null;
  if (opts.billing) {
    const shop = shopify ? await shopDomain(db, workspaceId) : null;
    url = shopify ? (shop ? shopifyPlansUrl(shop) : null) : '#/billing';
  }
  return {
    plan: ent ? { name: ent.label, visits: ent.visitsPerMonth } : null,
    next: step ? { visits: step.visits, keywords: step.keywordsTracked, briefs: step.pagePlans } : null,
    upgrade: { to: shopify ? 'shopify' : 'billing', url },
  };
}
