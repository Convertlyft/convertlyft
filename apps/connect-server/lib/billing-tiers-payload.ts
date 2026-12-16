/**
 * THE LINEUP ON THE WIRE — one `RawTier` per tier the page may show (pricing
 * spec §1, §5.1): the three sold, plus the legacy tier an early-access
 * account is on. Split out of `billing-payload.ts` when it crossed the
 * 500-line budget; same rules, same words.
 */

import type { PlanPageReads } from '../../../packages/db/src/billing-page.ts';
import type { BillingSummary } from '../../../packages/db/src/credit-ledger.ts';
import { PLAN_LIST, PLANS, SCALE_STEPS, planEntitlements, type PlanEntitlements, type PlanId, type ScaleStep } from '../../../packages/db/src/plans.ts';
import { FREE_REPLAY_SPREAD_PER_MONTH } from '../../../packages/db/src/usage-counters.ts';
import { versionRow, type PriceVersion } from '../../../packages/db/src/price-book.ts';
import { PRO_STEPS, pricingV2On, type V2Step } from '../../../packages/db/src/pricing-v2.ts';
import type { Allowances } from '../../../packages/db/src/allowances.ts';

/** ISO 4217, and the only currency anything in this repository is priced in. */
export const USD = 'USD';

export interface Money {
  amount: number;
  currency: string;
}

export const money = (amount: number): Money => ({ amount, currency: USD });

/** One Scale step on the wire (spec §1 ladder). */
export interface RawStep {
  visits: number;
  price: Money;
  price_yearly: Money;
  credits_per_month: number;
  pages_per_month: number;
  /** Pricing v2: the step's monthly amounts (owner words PRICING); absent on v1 steps. */
  keywords_tracked?: number;
  keywords_cadence?: 'daily' | 'weekly';
  page_plans?: number;
  competitors_watched?: number;
}

export interface RawTier {
  key: string;
  name: string;
  price: Money;
  price_yearly: Money;
  credits_per_month: number;
  events_per_month: number | null;
  visits_per_month: number | null;
  pages_per_month: number | null;
  sites: number | null;
  event_retention_months: number;
  replay_retention_days: number | null;
  /** Spec §4.3: nothing carries the badge until real signups justify it. */
  most_popular: boolean;
  /** 0268: on file for an early-access account, listed only because it is current. */
  legacy: boolean;
  /** The replay promise in the tier's own words — sampled on Free, every visit on paid. */
  replay_note: string;
  /** The Scale ladder; empty on every other tier. A Scale account's own numbers are its step's. */
  steps: readonly RawStep[];
  /** Spec §5.1: the tier `fits` named. False when nothing was counted. */
  recommended: boolean;
  /** The tier this workspace is already on. False for every tier when nobody
   *  has said which one it is — never "free by default". */
  current: boolean;
  /**
   * Whether a button may be offered for it.
   *
   * FALSE FOR FREE, because there is nothing to buy. FALSE FOR THE TIER
   * ALREADY ON FILE, and that one is not tidiness: `credit_ledger` allows ONE
   * monthly grant per workspace per month, so buying the tier you are already
   * on inside the same month would charge the card and post no credits. A
   * button that takes money and changes nothing is the worst control this room
   * could carry. FALSE FOR A LEGACY TIER: nothing legacy is for sale.
   */
  purchasable: boolean;
}

/**
 * The lineup sold, then the tier on file when it is not sold (a legacy tier; Scale under pricing v2),
 * so the page can say what is current. Pricing v2 sells Free and Pro only.
 */
export function lineup(onFilePlan: PlanId | null, v2: boolean = pricingV2On()): PlanEntitlements[] {
  const sold = v2 ? [planEntitlements('free', null, true)!, planEntitlements('pro', null, true)!] : [...PLAN_LIST];
  const onFile = onFilePlan === null ? null : PLANS[onFilePlan];
  return onFile && !sold.some((t) => t.id === onFile.id) ? [...sold, onFile] : sold;
}

const rawStep = (s: Pick<ScaleStep, 'visits' | 'priceUsdMonthly' | 'priceUsdYearly' | 'creditsPerMonth' | 'pagesPerMonth'>): RawStep => ({
  visits: s.visits,
  price: money(s.priceUsdMonthly),
  price_yearly: money(s.priceUsdYearly),
  credits_per_month: s.creditsPerMonth,
  pages_per_month: s.pagesPerMonth,
});

const rawV2Step = (s: V2Step): RawStep => ({
  ...rawStep(s),
  keywords_tracked: s.keywordsTracked,
  keywords_cadence: s.keywordsCadence, // D27: "(checked weekly)" on Free, "(checked daily)" on Pro
  page_plans: s.pagePlans,
  competitors_watched: s.competitorsWatched,
});

/** The replay promise, from the tier's own flags and the one constant the spread is. */
function replayNote(tier: PlanEntitlements): string {
  if (tier.replaySampled) return `Replay sampled: up to ${FREE_REPLAY_SPREAD_PER_MONTH.toLocaleString('en-US')} recordings a month.`;
  return tier.replay ? 'Replay on every visit.' : 'No visit recordings.';
}

export function rawTier(
  tier: PlanEntitlements,
  summary: BillingSummary,
  ctx: { paidPlansOpen: boolean; paymentConnected: boolean; fits: PlanPageReads['fits'] },
  v2: boolean = pricingV2On(),
): RawTier {
  const current = summary.plan === tier.id;
  // The tier sold by visit step: Scale (v1), Pro (pricing v2). Not sold under v2, Scale is never purchasable.
  const stepped = v2 ? tier.id === 'pro' : tier.id === 'scale';
  // A stepped account's numbers are its step's (0268); the lineup's card shows the base step.
  const shown = current && stepped && summary.entitlements ? summary.entitlements : tier;
  return {
    key: tier.id,
    name: tier.label,
    price: money(shown.priceUsdMonthly),
    price_yearly: money(shown.priceUsdYearly),
    credits_per_month: shown.creditsPerMonth,
    events_per_month: shown.eventsPerMonth,
    visits_per_month: shown.visitsPerMonth,
    pages_per_month: shown.pagesPerMonth,
    sites: shown.sites,
    // EVENT retention; replay is a separate, shorter hold. Today's facts (plans.ts KEPT_TODAY).
    event_retention_months: shown.eventRetentionMonths,
    replay_retention_days: shown.replayRetentionDays,
    most_popular: tier.mostPopular,
    legacy: tier.legacy,
    replay_note: replayNote(tier),
    steps: !stepped ? [] : v2 ? PRO_STEPS.map(rawV2Step) : SCALE_STEPS.map(rawStep),
    recommended: !tier.legacy && ctx.fits !== null && ctx.fits.plan === tier.id,
    current,
    purchasable: ctx.paidPlansOpen && ctx.paymentConnected && !tier.legacy && !(v2 && tier.id === 'scale') && tier.priceUsdMonthly > 0 && !current,
  };
}

/**
 * ADMIN A4 (R7 A): the figures the room shows are the account's PINNED price
 * book version's, the same ones checkout charges. Tier and step prices are
 * read from the version; a tier or step the version has no row for is left
 * out rather than shown at a price nobody can be charged.
 */
export function pricedAt(tiers: readonly RawTier[], book: Pick<PriceVersion, 'plans'> | null): RawTier[] {
  if (book === null) return [...tiers];
  const out: RawTier[] = [];
  for (const t of tiers) {
    const row = versionRow(book, t.key, t.key === 'scale' ? t.visits_per_month : null);
    if (!row) continue;
    const steps = t.steps
      .map((s) => ({ s, r: versionRow(book, t.key, s.visits) }))
      .filter((x) => x.r !== null)
      .map(({ s, r }) => ({ ...s, price: money(r!.price_usd_monthly), price_yearly: money(r!.price_usd_yearly) }));
    out.push({ ...t, price: money(row.price_usd_monthly), price_yearly: money(row.price_usd_yearly), steps });
  }
  return out;
}

/**
 * PRICING V2 (V2): what the billing room and the API show instead of credits. The internal pool
 * keeps running for cost tracking, but no credit figure leaves the server: the plan, every tier and
 * step lose credits_per_month, the pack, auto top-up and per-action credit prices go, and the
 * month's named allowances (used / left, refilled on the 1st) take their place.
 */
/**
 * V5: the owner's auto-scale limit (null = off) and whether this plan may use it (monthly Pro). CVL-588 S7, absent
 * while extra_visits is off (false and nulls for a comp): whether this account must keep a limit (`limit_required`:
 * no Off switch), and what the picker needs to ask for one at the top step on monthly billing — that step, the
 * pre-filled limit and the extra-visits price for its helper line (pricing-v2.ts).
 */
export interface RawAutoScale {
  monthly_cap_usd: number | null;
  allowed: boolean;
  limit_required?: boolean;
  default_usd?: number | null;
  limit_step_visits?: number | null;
  extra_visits_usd_per_1000?: number | null;
}

export function v2Billing<T extends { plan: object | null; tiers: readonly RawTier[]; credits: unknown; pack: unknown; prices: unknown }>(
  raw: T,
  allowances: Allowances | null,
  autoScale: RawAutoScale | null = null,
): Omit<T, 'credits' | 'pack' | 'prices'> & { credits: null; pack: null; prices: []; allowances: Allowances | null; auto_scale: RawAutoScale | null } {
  const noCredits = <O extends object>(o: O) => ({ ...o, credits_per_month: null });
  return {
    ...raw,
    plan: raw.plan && noCredits(raw.plan),
    tiers: raw.tiers.map((t) => Object.assign(noCredits(t), { steps: t.steps.map((x) => noCredits(x)) })) as unknown as RawTier[],
    credits: null,
    pack: null,
    prices: [],
    allowances,
    auto_scale: autoScale,
  };
}
