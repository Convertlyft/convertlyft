import { PRO_STEPS, pricingV2On, v2Entitlements } from './pricing-v2';
/**
 * THE MONEY RULES, AS DATA — the five tiers (`docs/DESIGN.md` §11.3), the
 * credit prices stated before every press (§9, D17), and the credit pack
 * (auto top-up was removed: CVL-388 S30, 2026-10-20).
 *
 * A LEAF WITH NO IMPORTS, the same shape and the same reason as
 * `quota-ceilings.ts` and `replay-retention.ts`: a `'use client'` component
 * that imports a VALUE from the `@convertlyft/db` barrel drags `pg` into the
 * browser bundle and fails `next build` while typecheck and the whole suite
 * stay green. Nothing here imports anything, so it is safe to reach from
 * either side — and the pricing table is exactly the sort of thing a marketing
 * page wants.
 *
 * WHY THE TABLE LIVES IN CODE AT ALL. §11.3 opens "one vocabulary, verbatim on
 * every surface". Verbatim across a marketing page, a billing meter, an
 * upgrade nudge and an approval card is not something prose can enforce; a
 * single exported table is. `tests/plans.test.ts` asserts every cell against
 * the document, so a surface that renders `PLANS` cannot drift from §11.3
 * without turning a test red.
 *
 * THREE CORRECTIONS §11.3 MAKES TO ITS OWN TABLE, and they are the three
 * things a reader would otherwise infer wrongly:
 *
 *   - The 1 / 6 / 12 / 24 months are **event** retention. **Replay retention is
 *     30 days on every paid tier, Agency included** — replay is funded at a
 *     one-month hold and the sweep deletes at 30 days regardless.
 *   - **The Free tier has no replay.** The model prices Free as analytics
 *     (plus Ask), not as a smaller version of the paid product.
 *   - **Sites are not a limit (0245, owner 2026-10-09).** Plans are sold by usage:
 *     an account runs any number of sites from one pool. `sites` is null.
 *
 * EVENT CAPS ARE SOFT AND MEASUREMENT NEVER STOPS (§9, §11.3). `eventsPerMonth`
 * is the number a nudge is drawn against, never a number that switches ingest
 * off. Nothing in this repository reads it as a kill switch, and nothing
 * should: tracking is not metered, in either direction.
 *
 * WHAT IS DELIBERATELY NOT HERE: a price in dollars for an AI action. §9
 * retires every dollar-quoted AI button. AI spend is denominated in credits and
 * only in credits; the two dollar figures below are the SUBSCRIPTION price and
 * the TOP-UP pack price, which are the two places a dollar is honest.
 */

/* ------------------------------------------------------------------------- *
 * The lineup
 * ------------------------------------------------------------------------- */

/**
 * THE LINEUP SOLD — Free, Pro, Scale (docs/design/PRICING-MODULE-SPEC.md §1,
 * owner 2026-10-11, grill Q1–Q3), in the spec's own order. It supersedes
 * §11.3's five tiers.
 *
 * THE FOUR LEGACY TIERS STAY READABLE AND ARE NOT SOLD. Every early-access
 * account is on one of them (0245 put the dogfood workspaces on Growth), the
 * column may hold any of the seven, and a tier a renderer has no entry for
 * would read as "nobody has said" — a lie about a paying account. They leave
 * the table the day the phase switches and those accounts move to Free (spec
 * §8.8), not before.
 */
export const SOLD_PLAN_IDS = ['free', 'pro', 'scale'] as const;
export const LEGACY_PLAN_IDS = ['starter', 'growth', 'business', 'agency'] as const;
/**
 * ALL SEVEN, IN RANK ORDER — by monthly price, Scale at its base step. The
 * admin module's `plan_tiers` / `cvl_plan_rank` (0255) mirror this order to
 * pick "the higher of" a paid tier and an admin or promo override, so the
 * position here is a decision, not a listing: free < starter < pro < growth
 * < business < scale < agency. The Scale step is not a rank; it rides in
 * `plan_visits` beside the tier.
 */
export const PLAN_IDS = ['free', 'starter', 'pro', 'growth', 'business', 'scale', 'agency'] as const;

export type SoldPlanId = (typeof SOLD_PLAN_IDS)[number];
export type PlanId = (typeof PLAN_IDS)[number];

export interface PlanEntitlements {
  readonly id: PlanId;
  /** As written on every surface. */
  readonly label: string;
  /** Whole dollars a month (§11.3). Annual billing = 2 months free. */
  readonly priceUsdMonthly: number;
  /** Whole dollars a year: ten months, the "2 months free" §11.3 promises. */
  readonly priceUsdYearly: number;
  /**
   * SOFT. Approaching it nudges the next tier; crossing it stops nothing.
   * Tracking is never metered — that is a promise in §9 and §11.2, not a
   * default that could be changed by editing this line. NULL on every tier
   * sold: the meter is visits (0267, grill Q2), and events have no quota.
   */
  readonly eventsPerMonth: number | null;
  /**
   * 0267 — THE METER IS VISITS (owner 2026-10-11, grill Q2): sessions a month,
   * a session over 100 events counting twice. null = no quota on this tier,
   * which is every legacy paid tier until the Pro/Scale lineup (pricing spec
   * [removed when published: a note that named a real site or a private business detail]
   * only where a quota is set, and only once paid plans are open.
   */
  readonly visitsPerMonth: number | null;
  /** Crawled pages a month that count against the quota (spec §1: Free 50). Same rules as visits. */
  readonly pagesPerMonth: number | null;
  /** The monthly pool the ledger grants. */
  readonly creditsPerMonth: number;
  /** 0245: null on every tier — plans are sold by usage, not by sites. */
  readonly sites: number | null;
  /** How long EVENTS are kept. NOT how long a replay is kept. */
  readonly eventRetentionMonths: number;
  /** Free has none at all (§11.3). */
  readonly replay: boolean;
  /** 100% on every paid tier, uncapped (D24). 0 on Free. */
  readonly replaySamplingPercent: number;
  /** 30 days on every PAID tier, Agency included. `null` on Free — there is
   *  no replay to keep, which is a different fact from keeping it for 0 days. */
  readonly replayRetentionDays: number | null;
  /** D17 / §11.4a — how deep one site audit may crawl. */
  readonly siteAuditPageMax: number;
  /**
   * D17 / §11.4a — how many audits a month.
   *
   * Free is one a month, said explicitly in both places. `null` means "on
   * demand", which is said explicitly for Growth and above.
   *
   * STARTER'S FREQUENCY IS NOT STATED IN EITHER PLACE, and this is the reading
   * taken: on demand, bounded by the credit pool, because §11.4a says the cap
   * "exists to prevent abuse, not to recover cost" and a Starter pool of
   * [removed when published: a note that named a real site or a private business detail]
   * limit. Free needs the extra count cap for the same reason: its 5,000 would
   * otherwise afford twenty. Flagged for the owner rather than presented as
   * sourced.
   */
  readonly siteAuditsPerMonth: number | null;
  /** Spec §4.3: no tier carries the badge until real signups justify it. */
  readonly mostPopular: boolean;
  /** 0268: on file for early-access accounts, never offered in a picker. */
  readonly legacy: boolean;
  /** Whether this tier records only a share of visits. false on every tier: every visit is
   *  recorded on every plan (usage-counters.ts replayPolicy, rate 1; owner 2026-10-20). */
  readonly replaySampled: boolean;
  /** The Scale step these numbers are for (visits a month); null on every other tier. */
  readonly scaleVisits: number | null;
}

/**
 * THE SCALE LADDER (owner 2026-10-11, grill Q3): fixed steps with published
 * prices, the same features at every step, annual = 2 months free, above the
 * top step "email us". Credits and pages rise with the step. Source: v7 Tier
 * [removed when published: a note that named a real site or a private business detail]
 */
export interface ScaleStep {
  readonly visits: number;
  readonly priceUsdMonthly: number;
  readonly priceUsdYearly: number;
  readonly creditsPerMonth: number;
  readonly pagesPerMonth: number;
}

export const SCALE_STEPS: readonly ScaleStep[] = [
  { visits: 25_000, priceUsdMonthly: 129, priceUsdYearly: 1_290, creditsPerMonth: 40_000, pagesPerMonth: 20_000 },
  { visits: 50_000, priceUsdMonthly: 199, priceUsdYearly: 1_990, creditsPerMonth: 60_000, pagesPerMonth: 30_000 },
  { visits: 100_000, priceUsdMonthly: 329, priceUsdYearly: 3_290, creditsPerMonth: 80_000, pagesPerMonth: 40_000 },
  { visits: 250_000, priceUsdMonthly: 699, priceUsdYearly: 6_990, creditsPerMonth: 120_000, pagesPerMonth: 60_000 },
  { visits: 500_000, priceUsdMonthly: 1_199, priceUsdYearly: 11_990, creditsPerMonth: 160_000, pagesPerMonth: 80_000 },
  { visits: 1_000_000, priceUsdMonthly: 2_199, priceUsdYearly: 21_990, creditsPerMonth: 200_000, pagesPerMonth: 100_000 },
];

/** A value that names one of the published steps. */
export function isScaleStep(value: unknown): value is number {
  return typeof value === 'number' && SCALE_STEPS.some((s) => s.visits === value);
}

/**
 * The step a stored `plan_visits` names. Null is the base step. A value that is
 * NOT a step (a column widened by hand) is read as the base step too — the
 * smallest allowances, never a guess upward — rather than passed through.
 */
export function scaleStep(visits: number | null | undefined): ScaleStep {
  return SCALE_STEPS.find((s) => s.visits === visits) ?? SCALE_STEPS[0]!;
}

/** Every paid tier records every visit and keeps it REPLAY_RETENTION_DAYS (90, 0269; grill Q4). */
const PAID_REPLAY = {
  replay: true,
  replaySampled: false,
  replaySamplingPercent: 100,
  replayRetentionDays: 90,
} as const;

/**
 * WHAT IS KEPT, stated as the fact the sweeps enforce on every tier sold:
 * events for 24 months (partman retention, 0269) and replays for 90 days
 * (REPLAY_RETENTION_DAYS, 0269) — the spec's grill Q4. The clock runs forward
 * from the day 0269 applied: older data only as far back as it exists.
 */
const KEPT_TODAY = { eventRetentionMonths: 24 } as const;

/** What every tier sold has in common: sold by usage, metered on visits, no badge. */
const SOLD = { legacy: false, scaleVisits: null, sites: null, eventsPerMonth: null, mostPopular: false } as const;
/** What every legacy tier has in common: on file, not sold, no visit or page quota (0267). */
const LEGACY = { legacy: true, scaleVisits: null, visitsPerMonth: null, pagesPerMonth: null, sites: null, mostPopular: false } as const;

/** The Scale tier at one step: the same features, the step's numbers. */
function scaleEntitlements(step: ScaleStep): PlanEntitlements {
  return {
    id: 'scale',
    label: 'Scale',
    ...SOLD,
    ...KEPT_TODAY,
    ...PAID_REPLAY,
    scaleVisits: step.visits,
    priceUsdMonthly: step.priceUsdMonthly,
    priceUsdYearly: step.priceUsdYearly,
    visitsPerMonth: step.visits,
    pagesPerMonth: step.pagesPerMonth,
    creditsPerMonth: step.creditsPerMonth,
    // One audit may crawl the month's whole page quota, on demand.
    siteAuditPageMax: step.pagesPerMonth,
    siteAuditsPerMonth: null,
  };
}

export const PLANS: Record<PlanId, PlanEntitlements> = {
  free: {
    id: 'free',
    label: 'Free',
    ...SOLD,
    ...KEPT_TODAY,
    priceUsdMonthly: 0,
    priceUsdYearly: 0,
    visitsPerMonth: 3_000,
    pagesPerMonth: 50,
    creditsPerMonth: 5_000,
    // Owner 2026-10-20: every visit is recorded on every plan (usage-counters replayPolicy rate 1, up to the
    // per-site daily safety net REPLAY_SITE_DAY_CAP). The old Free sampling (grill Q1) is retired.
    replay: true,
    replaySampled: false,
    replaySamplingPercent: 100,
    replayRetentionDays: 90,
    siteAuditPageMax: 50,
    siteAuditsPerMonth: 1,
  },
  pro: {
    id: 'pro',
    label: 'Pro',
    ...SOLD,
    ...KEPT_TODAY,
    ...PAID_REPLAY,
    priceUsdMonthly: 39,
    priceUsdYearly: 390,
    visitsPerMonth: 6_000,
    pagesPerMonth: 2_000,
    creditsPerMonth: 12_000,
    siteAuditPageMax: 2_000,
    siteAuditsPerMonth: null,
  },
  scale: scaleEntitlements(SCALE_STEPS[0]!),
  starter: {
    id: 'starter',
    label: 'Starter',
    priceUsdMonthly: 19,
    priceUsdYearly: 190,
    eventsPerMonth: 100_000,
    creditsPerMonth: 15_000,
    eventRetentionMonths: 1,
    ...PAID_REPLAY,
    siteAuditPageMax: 200,
    siteAuditsPerMonth: null,
    ...LEGACY,
  },
  growth: {
    id: 'growth',
    label: 'Growth',
    priceUsdMonthly: 49,
    priceUsdYearly: 490,
    eventsPerMonth: 500_000,
    creditsPerMonth: 50_000,
    eventRetentionMonths: 6,
    ...PAID_REPLAY,
    siteAuditPageMax: 500,
    siteAuditsPerMonth: null,
    ...LEGACY,
  },
  business: {
    id: 'business',
    label: 'Business',
    priceUsdMonthly: 99,
    priceUsdYearly: 990,
    eventsPerMonth: 2_000_000,
    creditsPerMonth: 150_000,
    eventRetentionMonths: 12,
    ...PAID_REPLAY,
    siteAuditPageMax: 500,
    siteAuditsPerMonth: null,
    ...LEGACY,
  },
  agency: {
    id: 'agency',
    label: 'Agency',
    priceUsdMonthly: 199,
    priceUsdYearly: 1_990,
    eventsPerMonth: 10_000_000,
    creditsPerMonth: 500_000,
    // Events for two years; replay for thirty days. Never conflate them.
    eventRetentionMonths: 24,
    ...PAID_REPLAY,
    siteAuditPageMax: 500,
    siteAuditsPerMonth: null,
    ...LEGACY,
  },
};

/** The tiers on sale, in the spec's order, ready to render as the pricing table. */
export const PLAN_LIST: readonly PlanEntitlements[] = SOLD_PLAN_IDS.map((id) => PLANS[id]);

/** The boundary check for a value that arrived from JSON or from a column: any of the seven. */
export function isPlanId(value: unknown): value is PlanId {
  return typeof value === 'string' && (PLAN_IDS as readonly string[]).includes(value);
}

/** A tier that may be bought or chosen today — the three, never a legacy one. */
export function isSoldPlanId(value: unknown): value is SoldPlanId {
  return typeof value === 'string' && (SOLD_PLAN_IDS as readonly string[]).includes(value);
}

/**
 * The tier a workspace is on, or `null` when nobody has said.
 *
 * `null` IS NOT "FREE". Migration 0131 leaves the column NULL on every existing
 * row deliberately, and this function refuses to turn that absence into a tier
 * — the same rule `workspace-timezone.ts` keeps, for the same reason. A caller
 * that needs a number for an unassigned workspace has to decide out loud what
 * it is doing; it cannot get one by accident from here.
 */
export function planEntitlements(plan: PlanId | null | undefined, visits?: number | null, v2: boolean = pricingV2On()): PlanEntitlements | null {
  if (plan == null) return null;
  // Pricing v2 (behind CVL_PRICING_V2): Free 5k and Pro by visit step; legacy tiers and Scale stay readable.
  if (v2 && (plan === 'free' || plan === 'pro')) return v2Entitlements(plan, visits);
  // 0268: a Scale account's numbers are its step's (`billing_accounts.plan_visits`).
  return plan === 'scale' ? scaleEntitlements(scaleStep(visits)) : PLANS[plan];
}

/** The two billing intervals we sell. Stripe's own words, so they go on the wire as-is. */
/** The tiers whose step (plan_visits) is stored and read: Scale (0268), and Pro under pricing v2 (0346). v1 Pro stores null. */
export function hasStep(plan: PlanId | null | undefined): boolean {
  return plan === 'scale' || plan === 'pro';
}

export const PLAN_INTERVALS = ['month', 'year'] as const;
export type PlanInterval = (typeof PLAN_INTERVALS)[number];

export function isPlanInterval(value: unknown): value is PlanInterval {
  return typeof value === 'string' && (PLAN_INTERVALS as readonly string[]).includes(value);
}

/** The price for one interval of a tier (at a Scale step), in whole dollars, read from the table. */
export function planPriceUsd(plan: PlanId, interval: PlanInterval, visits?: number | null): number {
  const p = planEntitlements(plan, visits)!;
  return interval === 'year' ? p.priceUsdYearly : p.priceUsdMonthly;
}

/** The last 30 days, as the visit and page meters read them (spec §5.1 "Fits your usage"). */
export interface UsageBasis {
  readonly visits: number;
  readonly pages: number;
}

/**
 * The smallest tier (and Scale step) whose allowances cover both meters. Past
 * the top step the answer is the top step with `over` set — the spec's "email
 * us", never an invented plan. Credits are a hidden cost meter (CVL-448), so
 * credits used never move the recommendation.
 * CVL-629: under pricing v2 the lineup is v2's (Free's 5,000 step, then Pro by visit step), never v1 Pro or Scale.
 */
export function fitsPlan(u: UsageBasis, v2: boolean = pricingV2On()): { plan: SoldPlanId; visits: number | null; over: boolean } {
  const covers = (p: PlanEntitlements): boolean =>
    (p.visitsPerMonth ?? Infinity) >= u.visits && (p.pagesPerMonth ?? Infinity) >= u.pages;
  if (v2) {
    if (covers(v2Entitlements('free'))) return { plan: 'free', visits: null, over: false };
    const step = PRO_STEPS.find((s) => covers(v2Entitlements('pro', s.visits)));
    return { plan: 'pro', visits: (step ?? PRO_STEPS.at(-1)!).visits, over: !step };
  }
  if (covers(PLANS.free)) return { plan: 'free', visits: null, over: false };
  if (covers(PLANS.pro)) return { plan: 'pro', visits: null, over: false };
  for (const step of SCALE_STEPS) {
    if (covers(scaleEntitlements(step))) return { plan: 'scale', visits: step.visits, over: false };
  }
  return { plan: 'scale', visits: SCALE_STEPS[SCALE_STEPS.length - 1]!.visits, over: true };
}

/* ------------------------------------------------------------------------- *
 * The prices, before every press (§9, D17)
 * ------------------------------------------------------------------------- */

/**
 * THE ONLY ACTIONS THIS PRODUCT HAS A SOURCED PRICE FOR. §9 names four and D17
 * names the fifth; nothing else in the design document carries a credit figure.
 *
 * A price that is not in either place is not in this table, and that is the
 * whole point. `apps/web-w7/lib/seo/actions.ts` catalogues eight actions that
 * buy live SEO data, and only ONE of them (`run-audit` -> `site-audit`) has a
 * price anybody has written down. Inventing the other seven would be exactly
 * the behaviour this product exists to argue against — so they are quoted as
 * "draws from your monthly credit pool", with no figure, until the owner sets
 * one. `unpricedNote` below is that sentence, in one place.
 */
export const PRICED_ACTIONS = [
  'standard-question',
  'deep-analysis',
  'ai-seo-report',
  'extra-digest-run',
  'site-audit',
  // 0245 (owner, 2026-10-09): every paid press draws on the one pool. These
  // [removed when published: a note that named a real site or a private business detail]
  // CREDITS_PER_VENDOR_USD, rounded. What is charged is what the run cost.
  'run-rank-now',
  'refresh-competitors',
  'refresh-backlinks',
  'refresh-link-gap',
  'suggest-keywords',
  'research-keywords',
  'refresh-ai-visibility',
  'generate-paid-report',
  'error-fix-draft',
] as const;

export type PricedAction = (typeof PRICED_ACTIONS)[number];

/** §9, verbatim, plus D17's site audit. */
export const CREDIT_PRICES: Record<PricedAction, number> = {
  'standard-question': 50,
  'deep-analysis': 150,
  'ai-seo-report': 250,
  'extra-digest-run': 100,
  // D17 — deliberately the same as the AI SEO report so the vocabulary stays
  // consistent. Since 0245 a crawl is charged per page (CREDITS_PER_CRAWLED_PAGE),
  // so this is a 250-page crawl.
  'site-audit': 250,
  'run-rank-now': 200, // [removed when published: a note that named a real site or a private business detail]
  'refresh-competitors': 420, // [removed when published: a note that named a real site or a private business detail]
  'refresh-backlinks': 80, // [removed when published: a note that named a real site or a private business detail]
  'refresh-link-gap': 80, // [removed when published: a note that named a real site or a private business detail]
  'suggest-keywords': 40, // [removed when published: a note that named a real site or a private business detail]
  'research-keywords': 70, // [removed when published: a note that named a real site or a private business detail]
  'refresh-ai-visibility': 300, // LLM mentions, $0.1000 per pull
  'generate-paid-report': 70, // [removed when published: a note that named a real site or a private business detail]
  'error-fix-draft': 150, // ESTIMATE: no draft has been metered yet; gpt-5, ~$0.05
};

/**
 * 0245 — THE RULE BEHIND EVERY CHARGE. A credit sells for $0.001 (§9's $5 per
 * [removed when published: a note that named a real site or a private business detail]
 * `cvl_credits_for_usd` in 0245 is the same number; a test pins the two.
 */
export const CREDITS_PER_VENDOR_USD = 3_000;
/** A crawled page, charged when the run finishes (0245). */
export const CREDITS_PER_CRAWLED_PAGE = 1;

/**
 * 0331 (owner ruling 2026-10-15, grill Q13): a crawl's pages inside what is left of the plan's
 * monthly allowance cost nothing; only the pages beyond it are charged. `pagesLeft` null = no
 * allowance on file, every page charged (cvl_account_pages_left answers it).
 */
export function crawlCharge(pages: number, pagesLeft: number | null | undefined): number {
  const p = Math.max(0, Math.floor(Number(pages) || 0));
  if (pagesLeft == null || !Number.isFinite(Number(pagesLeft))) return p * CREDITS_PER_CRAWLED_PAGE;
  return Math.max(0, p - Math.max(0, Math.floor(Number(pagesLeft)))) * CREDITS_PER_CRAWLED_PAGE;
}

/** "a frontier-model answer 5x the base" (§9). */
export const FRONTIER_MULTIPLIER = 5;

/** What one press costs, in credits. Never in dollars — §9 retires that. */
export function creditPrice(action: PricedAction, opts?: { frontier?: boolean }): number {
  return CREDIT_PRICES[action] * (opts?.frontier === true ? FRONTIER_MULTIPLIER : 1);
}

/**
 * "Ask's simple question-routing is free and says so" (§9).
 *
 * Zero is a price, and it is stated for the same reason every other price is:
 * so nobody has to wonder. It is NOT a `PricedAction` — routing is not a press,
 * it is what happens before one.
 */
export const ROUTING_CREDITS = 0;

/**
 * The line that goes beside an action with no sourced price. Kept here so the
 * seven unpriced SEO pulls all say the same thing, and so the day a price
 * lands there is one place to delete it from.
 */
/**
 * NOT "it draws from your monthly credit pool" — that was a claim about how a
 * customer is billed that no decided document supports. §9 prices four AI
 * actions, D17 prices the site audit, and none of these seven is on either
 * [removed when published: a note that named a real site or a private business detail]
 * spend outside the credit system entirely ("Backend dollar limit, not
 * user-facing credits") while `docs/design/SURFACES.md:146` implies the
 * opposite. Until that is settled, the surface says only what is true.
 */
export const UNPRICED_NOTE = 'No price for this has been published.';

/**
 * EVERY PRESS IN THIS PRODUCT THAT SPENDS CREDITS, and which of §9's prices it
 * is — or `null` for "it spends, and nobody has written down how much".
 *
 * THIS MAP IS WHY THE GAP IS VISIBLE INSTEAD OF INVENTED. §9 prices four
 * actions and D17 prices a fifth. `apps/web-w7/lib/seo/actions.ts` catalogues
 * EIGHT actions that buy live SEO data, and exactly one of them —
 * `run-audit` — appears in either document. The other seven really do cost
 * money and really do have no published price. Three things could be done about
 * that and only one is honest:
 *
 *   - quote the vendor's dollars  — the vocabulary §9 retires, and §6.5 forbids
 *                                    naming the vendor's denomination at all
 *   - pick a plausible credit figure — an invented number on the screen a
 *                                    person presses to spend money
 *   - say it spends, name no figure, and record the gap where the owner can
 *     see it
 *
 * The third is what this map encodes. A `null` here is a QUESTION FOR THE
 * OWNER, not a default, and `UNPRICED_NOTE` is what the surface says meanwhile.
 *
 * TWO IDENTIFICATIONS ARE JUDGEMENTS AND ARE FLAGGED AS SUCH:
 *   - `run-audit` -> `site-audit`. D17 names the site audit at 250 credits and
 *     `run-audit` is the only crawl this product has. Confident.
 *   - `generate-seo-report` -> `ai-seo-report`. §9 prices "AI SEO report" at
 *     250 and this action is titled "Generate the weekly SEO report". The names
 *     match and there is no other candidate, but §9 does not say the two are
 *     the same thing. Correct it here if the owner meant something else.
 *
 * NOT IN THIS MAP, DELIBERATELY: an Ask turn. `standard-question` and
 * `deep-analysis` are priced above and are drawn on the billing meter, never
 * beside a message — §9's owner instruction of 2026-08-25 is that "a person
 * talking to their site is not handed a meter reading with every reply". A
 * mapping from a conversation to a price is the first step toward printing one.
 */
export const SPENDING_ACTIONS: Record<string, PricedAction | null> = {
  // The SEO room's eight paid pulls (apps/web-w7/lib/seo/actions.ts).
  'run-audit': 'site-audit',
  'run-rank-now': 'run-rank-now',
  'refresh-competitors': 'refresh-competitors',
  'refresh-backlinks': 'refresh-backlinks',
  'refresh-link-gap': 'refresh-link-gap',
  'suggest-keywords': 'suggest-keywords',
  'research-keywords': 'research-keywords',
  'refresh-ai-visibility': 'refresh-ai-visibility',
  // Ask's approval cards (apps/connect-server/lib/ask-copy.ts) that are not
  // already in the list above. `create-funnel` is free and is absent on purpose.
  'generate-seo-report': 'ai-seo-report',
  'generate-paid-report': 'generate-paid-report',
  // The Errors room's "Draft a fix" (docs/design/errors-room-2026-09-25.md Q8): a model call, so it
  // spends; free during early access, so nobody has priced it. Held by the day's USD ceiling
  // (apps/connect-server/lib/error-fix-draft.ts). Hyphenated like every other key in this map.
  'error-fix-draft': 'error-fix-draft',
};

/**
 * What one press of a named product action costs, in credits.
 *
 * `null` means TWO different things and the caller must keep them apart:
 * an action absent from `SPENDING_ACTIONS` spends nothing, while one mapped to
 * `null` spends at a price nobody has set. `spendsCredits` is how to tell.
 */
export function actionCredits(action: string, opts?: { frontier?: boolean }): number | null {
  const priced = SPENDING_ACTIONS[action];
  return priced == null ? null : creditPrice(priced, opts);
}

/** Whether pressing this costs anything at all. */
export function spendsCredits(action: string): boolean {
  return Object.hasOwn(SPENDING_ACTIONS, action);
}

/* ------------------------------------------------------------------------- *
 * The credit pack (§9), bought by hand. Auto top-up was removed (CVL-388 S30).
 * ------------------------------------------------------------------------- */

/**
 * ONE PACK: $10 = 5,000 credits (pricing spec §2.3, owner 2026-10-11). The $5
 * [removed when published: a note that named a real site or a private business detail]
 * (0248). The ledger prices a pack by ROWS at the time of sale
 * (`creditPeriodTotals`), so this change re-prices nothing already bought.
 */
export const TOPUP_CREDITS_PER_PACK = 5_000;
export const TOPUP_USD_PER_PACK = 10;

/* ------------------------------------------------------------------------- *
 * The billing month
 * ------------------------------------------------------------------------- */

/**
 * Which month a credit entry belongs to, as `YYYY-MM`, IN THE WORKSPACE'S OWN
 * ZONE.
 *
 * The zone matters and it is not pedantry: `2026-01-01T00:30Z` is still
 * 31 December in Los Angeles. A grant stamped in UTC would land a Los Angeles
 * shop's January refill in December, and the "already granted this month" guard
 * would then hand them a second one thirty minutes later. Callers pass
 * `effectiveTimezone(...)` from `workspace-timezone.ts` (D21, migration 0129),
 * [removed when published: a note that named a real site or a private business detail]
 * already use — so this changes the behaviour of nothing that exists.
 *
 * The runtime's own tz database resolves the name; an unresolvable one throws,
 * which is correct here because the caller had one job and got it wrong. The
 * value reaching this function has already been through `normalizeTimezone`.
 */
export function billingPeriod(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(at);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  if (year === undefined || month === undefined) {
    throw new Error(`billingPeriod: could not read a month in ${timeZone}`);
  }
  return `${year}-${month}`;
}

/** `^\d{4}-\d{2}$`, matching the CHECK on `credit_ledger.period`. */
export function isBillingPeriod(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/**
 * The month after this one. String arithmetic on purpose: a `Date` would drag
 * a timezone into a calculation that has none — "the month after 2026-12" is
 * the same answer everywhere on earth, and constructing a Date to find it is
 * how a December refill lands in a different year for somebody.
 */
export function nextBillingPeriod(period: string): string {
  if (!isBillingPeriod(period)) {
    throw new Error(`credit ledger: "${period}" is not a billing period (YYYY-MM)`);
  }
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  return month === 12
    ? `${year + 1}-01`
    : `${year}-${String(month + 1).padStart(2, '0')}`;
}

/** The first day of a billing month, `YYYY-MM-01`. */
export function billingPeriodStart(period: string): string {
  if (!isBillingPeriod(period)) {
    throw new Error(`credit ledger: "${period}" is not a billing period (YYYY-MM)`);
  }
  return `${period}-01`;
}

/**
 * THE CAPS ON WHAT AN OWNER CAN PUT IN (S20, and S33's last criterion).
 *
 * `PLANS` above states three: how many sites, how deep one audit crawls, how
 * many audits a month. The SEO room takes four more kinds of input — tracked
 * keywords, Markets, rivals, and the drafts the weekly cycle writes — and
 * **no decided document states a number for any of them**. D17 and §11.4a are
 * the only two places caps are written down, and neither mentions them.
 *
 * SO THEY ARE NULL, AND NULL MEANS "THE OWNER HAS NOT SAID", NOT "UNLIMITED".
 * The convenient reading of a missing cap is no limit, and that reading is how
 * a weekly agent ends up drafting forty fixes on a Free tier. The other
 * convenient reading is to pick a plausible figure, which is inventing a number
 * on the screen where a customer is told what he may have.
 *
 * WHERE THE OWNER SETS THEM: here, beside every other entitlement. Four lines
 * to fill in, one per tier, and `capState` starts enforcing the moment they
 * hold numbers — nothing else has to change. `seo-cycle.test.ts` pins the
 * nulls, so a default cannot be slipped in without deleting an assertion that
 * says why it must not be.
 */
export interface SeoCaps {
  /** Tracked keywords. Not stated anywhere. */
  readonly keywords: number | null;
  /** Markets (country + language pairs). Not stated anywhere. */
  readonly markets: number | null;
  /** Tracked rivals. Not stated anywhere. */
  readonly rivals: number | null;
  /** Drafts the weekly cycle may write in one run. Not stated anywhere. */
  readonly weeklyDrafts: number | null;
  /** From `PLANS`. `null` when the workspace is on no tier at all. */
  readonly sites: number | null;
  /** From `PLANS`. `null` is "on demand" there, and stays "on demand" here. */
  readonly siteAudits: number | null;
  /** From `PLANS`. */
  readonly auditPages: number | null;
}

/** The four the owner has not written down. Named once so the nulls are a fact
 *  about the documents rather than four copies of the same omission. */
const UNSTATED_CAPS = {
  keywords: null,
  markets: null,
  rivals: null,
  weeklyDrafts: null,
} as const;

/**
 * Every input cap for a tier — `null` on a tier nobody has set, which is not
 * Free (migration 0131 leaves the column NULL deliberately, and
 * `getWorkspacePlan` refuses to read that absence as a tier).
 */
export function seoCaps(plan: PlanId | null): SeoCaps {
  const entitlements = plan ? PLANS[plan] : null;
  return {
    ...UNSTATED_CAPS,
    sites: entitlements?.sites ?? null,
    siteAudits: entitlements ? entitlements.siteAuditsPerMonth : null,
    auditPages: entitlements?.siteAuditPageMax ?? null,
  };
}

export type CapState = 'within' | 'limit-reached' | 'not-set';

/**
 * Where one input stands against its cap.
 *
 * THE THREE STATES ARE NOT TWO. "Not set" is a cap nobody has written down and
 * "within" is a cap with room left, and collapsing them would have a surface
 * say "2 of 5 used" for a limit that does not exist — a number on a customer
 * screen with no source, which is the one thing this product does not do.
 *
 * `remaining` is null in the same case and for the same reason: there is
 * nothing to count down from.
 */
export function capState(used: number, cap: number | null): { state: CapState; remaining: number | null } {
  if (cap == null) return { state: 'not-set', remaining: null };
  const remaining = Math.max(0, cap - used);
  return { state: remaining === 0 ? 'limit-reached' : 'within', remaining };
}
