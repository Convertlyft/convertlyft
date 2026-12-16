import type { PlanEntitlements } from './plans';
import { FREE_SCAN_PAGES } from './free-scan';

/**
 * [removed when published: a note that named a real site or a private business detail]
 * pricing-v2-decisions.md). Free 5k + one paid plan, Pro, with visit steps; every feature on every
 * step; a step differs only by visits and monthly amounts. Yearly = 10 × monthly ("2 months free").
 * Shared by the pricing page, the billing room, Stripe checkout and the webhook here, and by the
 * Shopify app (V6) and every owner word (V7). Subject to the V0 cost check: trims land HERE.
 *
 * Behind PRICING_V2 (CVL_PRICING_V2=1) until V9's launch: with the switch off every reader keeps the
 * v1 lineup, so production is unchanged.
 */

export type KeywordsCadence = 'daily' | 'weekly';

export interface V2Step {
  /** Visits a month: the step's name and its price key (billing_accounts.plan_visits, Stripe cvl_visits). */
  readonly visits: number;
  readonly priceUsdMonthly: number;
  readonly priceUsdYearly: number;
  /** Your own pages checked a month (PRICING.pagesScanned): the visit number up to 50k, then capped (decisions Q6 + V0 cost check). */
  readonly pagesPerMonth: number;
  readonly keywordsTracked: number;
  readonly keywordsCadence: KeywordsCadence;
  readonly pagePlans: number;
  readonly competitorsWatched: number;
  /** Fix drafts a month: fair use, on the owner's press with a repo connected (V0 cost check). */
  readonly fixDrafts: number;
  /**
   * INTERNAL ONLY, never shown to an owner: the credit pool the metering still runs on until V2
   * replaces credits with these named allowances. Taken from the v1 tier at the same visits (Pro v1
   * for 10k, Scale's steps above) so V1 changes no spend gate.
   */
  readonly creditsPerMonth: number;
}

const step = (visits: number, monthly: number, pages: number, keywords: number, plans: number, competitors: number, fixes: number, credits: number): V2Step => ({
  visits,
  priceUsdMonthly: monthly,
  priceUsdYearly: monthly * 10,
  pagesPerMonth: pages,
  keywordsTracked: keywords,
  keywordsCadence: 'daily',
  pagePlans: plans,
  competitorsWatched: competitors,
  fixDrafts: fixes,
  creditsPerMonth: credits,
});

/** Free: the first rung (decisions Q4). Keywords are checked weekly. */
export const FREE_STEP: V2Step = { ...step(5_000, 0, 5_000, 50, 5, 5, 10, 5_000), keywordsCadence: 'weekly' };

/** Pro's steps (decisions Q3/Q6a); above the top step: talk to us. */
export const PRO_STEPS: readonly V2Step[] = [
  // Keywords: the owner's option A (0411, 2026-10-20): 80 · 150 · 250 · 500 · 1,100 · 1,800, checked daily.
  step(10_000, 15, 10_000, 80, 15, 10, 25, 12_000),
  step(25_000, 29, 25_000, 150, 30, 15, 50, 40_000),
  step(50_000, 49, 50_000, 250, 50, 25, 100, 60_000),
  step(100_000, 89, 50_000, 500, 90, 40, 150, 80_000),
  step(250_000, 199, 125_000, 1_100, 180, 50, 250, 120_000),
  step(500_000, 349, 200_000, 1_800, 260, 54, 400, 160_000),
];

/**
 * CVL-568 (owner 2026-10-29): SEO reports on /pricing — the free scan's pages (free-scan.ts FREE_SCAN_PAGES, the one constant), then the
 * plan's pages a month (the step's pagesPerMonth, what 0353 enforces), then credits (plans.ts CREDITS_PER_CRAWLED_PAGE
 * and the top-up pack; the live price book v2 says pack_usd 10, pack_credits 5,000). The credit numbers are mirrored, not
 * imported: plans.ts imports this module. staging/tests/pricing-seo-reports-cvl568.test.mjs pins each to its source.
 * CVL-872 (owner 2026-11-10): crawlPages, one crawl's cap (crawl-jobs.ts CRAWL_API_CAPS.maxPagesPerCrawl), mirrored too.
 */
export const SEO_REPORTS_PRICING = { freeScanPages: FREE_SCAN_PAGES, creditsPerPage: 1, packUsd: 10, packCredits: 5_000, crawlPages: 5_000 } as const;

/** Keyword checks read Google's top 10 on the standard queue, not top 100 (V0 cost check: top 100 costs 10x). */
export const KEYWORD_SERP_DEPTH = 10;

/** Above the top step (decisions Q3): no price, an address. */
export const TALK_TO_US = 'support@convertlyft.example';

/**
 * CVL-588 S7 (owner grill Q16–Q18, 2026-10-29; GLOSSARY D34): above the top step, extra visits cost this per 1,000,
 * never above the account's monthly limit (the Auto-scale limit, auto_scale_cap_usd), which the top step on monthly
 * billing requires, pre-filled at MONTHLY_LIMIT_DEFAULT_USD. Everything that says so is behind EXTRA_VISITS_FLAG
 * (a runtime flag, default off) until the charge itself ships.
 */
export const EXTRA_VISITS_USD_PER_1000 = 0.61;
export const MONTHLY_LIMIT_DEFAULT_USD = 700;
export const EXTRA_VISITS_FLAG = 'extra_visits';
/** CVL-590 S6: the charge itself (scripts/extra-visits.ts), a flag of its own so limits can be asked for before anything is charged. Off: the job only reports. */
export const EXTRA_VISITS_CHARGE_FLAG = 'extra_visits_charge';
/** CVL-590 S6: metadata.cvl_kind on the month's own extra-visits invoice, which the webhook reads it by. */
export const EXTRA_VISITS_INVOICE_KIND = 'extra_visits';

/**
 * CVL-592 (S8): what a month on the top step comes to before the monthly limit: the step's price plus the extra visits
 * above it at EXTRA_VISITS_USD_PER_1000, in dollars to the cent. What /pricing's "How billing works" month and the
 * 80% email say; the charge itself, capped at the limit and never for a comp or a yearly plan, is S6's.
 */
export function topStepBillUsd(visits: number): number {
  const top = PRO_STEPS.at(-1)!;
  return Math.round((top.priceUsdMonthly + (Math.max(0, visits - top.visits) / 1000) * EXTRA_VISITS_USD_PER_1000) * 100) / 100;
}

/** Whether a stored plan needs a monthly limit: Pro at the top step, billed monthly. A comp is stored as 'free'. */
export function monthlyLimitRequired(plan: string | null, visits: number | null, interval: string | null): boolean {
  return plan === 'pro' && visits === PRO_STEPS.at(-1)!.visits && interval === 'month';
}

/** V7: the owner words every channel prints beside these numbers (GLOSSARY D24), bundled with them. */
export { PRICING as PRICING_WORDS } from './owner-words';
/** CVL-592: the extra-visits words (D34), for /pricing's explainer only while extra_visits is on; never in its data block. */
export { EXTRA_VISITS as EXTRA_VISITS_WORDS } from './owner-words';
/** CVL-640: the reverse trial's public words, for /pricing (vendored with this module, like PRICING_WORDS). */
export { TRIAL as TRIAL_WORDS } from './owner-words';
export { SEO_REPORTS_BLOCK as SEO_REPORTS_WORDS } from './owner-words';

/** The switch. Read per call from the environment so one build is on in staging and off in prod. */
export function pricingV2On(env: Record<string, string | undefined> | undefined = globalThis.process?.env): boolean {
  return env?.CVL_PRICING_V2 === '1';
}

export function isProStep(value: unknown): value is number {
  return typeof value === 'number' && PRO_STEPS.some((s) => s.visits === value);
}

/** The step a stored plan_visits names; unknown or null reads as the smallest step, never a guess upward. */
export function proStep(visits: number | null | undefined): V2Step {
  return PRO_STEPS.find((s) => s.visits === visits) ?? PRO_STEPS[0]!;
}

/** Monthly price per visit, in cents, two places: "0.12¢". */
export function centsPerVisit(s: V2Step): string {
  return `${((s.priceUsdMonthly / s.visits) * 100).toFixed(2)}¢`;
}

/** CVL-787 VS4: the plans' names, one source for the app (v2Entitlements) and /pricing's cards (staging/api/pricing.mjs). */
export const PLAN_NAMES = { free: 'Free', pro: 'Pro' } as const;

/** The v2 Free and Pro tiers as the entitlements every reader already understands. */
export function v2Entitlements(plan: 'free' | 'pro', visits?: number | null): PlanEntitlements {
  const s = plan === 'free' ? FREE_STEP : proStep(visits);
  return {
    id: plan,
    label: PLAN_NAMES[plan],
    legacy: false,
    mostPopular: false,
    sites: null,
    eventsPerMonth: null,
    eventRetentionMonths: 24,
    scaleVisits: plan === 'free' ? null : s.visits,
    priceUsdMonthly: s.priceUsdMonthly,
    priceUsdYearly: s.priceUsdYearly,
    visitsPerMonth: s.visits,
    pagesPerMonth: s.pagesPerMonth,
    creditsPerMonth: s.creditsPerMonth,
    // Q4/Q5, superseded 2026-10-20 (owner): every plan records every visit; a site can turn it down (capture-store.ts).
    replay: true,
    // CVL-419 (owner 2026-10-20, usage-counters.ts replayPolicy): no plan samples recordings, Free included.
    replaySampled: false,
    replaySamplingPercent: 100,
    replayRetentionDays: 90,
    siteAuditPageMax: s.pagesPerMonth,
    siteAuditsPerMonth: null,
  };
}
