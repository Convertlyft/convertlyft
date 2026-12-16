/**
 * PRICE BOOK v2 — pricing-v2.ts as a price book version (Pricing v2 V9 launch step 1).
 *
 * Built from FREE_STEP and PRO_STEPS, never typed by hand, the way v1 is built from plans.ts. Free is
 * one row; Pro is one row per visit step (0346 lets 'pro' carry step_visits). The credit fields are
 * the internal pool the metering still runs on, never shown to an owner.
 *
 * PUBLISHING v2 MAKES IT THE VERSION NEW ACCOUNTS ARE PINNED TO (cvl_current_price_version() is the
 * newest published version), and cvl_price_book_seed publishes on insert. So it runs at launch, in
 * the same quiet hour as the switch flip — scripts/price-book-v2-seed.ts refuses without --launch.
 * v1 stays published: accounts already pinned to it keep it until they are moved.
 */
import { CREDITS_PER_VENDOR_USD, TOPUP_CREDITS_PER_PACK, TOPUP_USD_PER_PACK } from './plans';
import { FIELD_MODES, type PriceBookPayload, type PriceRow } from './price-book';
import { FREE_STEP, PRO_STEPS, type V2Step } from './pricing-v2';

const row = (plan: 'free' | 'pro', s: V2Step): PriceRow => ({
  plan,
  step_visits: plan === 'pro' ? s.visits : 0,
  legacy: false,
  price_usd_monthly: s.priceUsdMonthly,
  price_usd_yearly: s.priceUsdYearly,
  credits_per_month: s.creditsPerMonth,
  visits_per_month: s.visits,
  pages_per_month: s.pagesPerMonth,
  // v2Entitlements: every v2 plan keeps events 24 months.
  event_retention_months: 24,
});

export const PRICE_BOOK_V2 = 2;

export function priceBookV2Payload(): PriceBookPayload {
  return {
    version: PRICE_BOOK_V2,
    label: 'v2 — Free and Pro steps (pricing-v2.ts)',
    credit_multiplier: CREDITS_PER_VENDOR_USD,
    pack_credits: TOPUP_CREDITS_PER_PACK,
    pack_usd: TOPUP_USD_PER_PACK,
    field_modes: { ...FIELD_MODES },
    plans: [row('free', FREE_STEP), ...PRO_STEPS.map((s) => row('pro', s))],
  };
}

/** The statement launch step 1 runs: insert + publish the first time, 'unchanged' after. */
export function priceBookV2SeedStatement(): string {
  return `select public.cvl_price_book_seed($seed$${JSON.stringify(priceBookV2Payload())}$seed$::jsonb);`;
}
