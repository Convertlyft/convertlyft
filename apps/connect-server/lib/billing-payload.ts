/**
 * THE WIRE SHAPE OF BILLING — and it is deliberately somebody else's design.
 *
 * `apps/web-w7/lib/api/endpoints/billing.ts` was written before this service
 * existed, against `docs/DESIGN.md` §9 and §11.3, and it says so at the top:
 * *"THIS SHAPE IS A PROPOSAL, NOT A RECORDING… when the ledger lands, exactly
 * one file has to move — this one."* It did not have to move. Every field
 * below is emitted to match `RawBillingSchema` and `RawCreditLedgerSchema` as
 * that file declares them, so the room, its fixtures and its tests validate
 * against a real server without being rewritten.
 *
 * That was the cheaper direction by a wide margin — a 751-line adapter with its
 * own fixtures and view layer against ~200 lines of shaping here — but it is
 * not only cheaper. Three of its decisions are better than the ones this side
 * had made and they are kept for their own sake:
 *
 *   - EVERY FIGURE IN `credits` IS NULLABLE. "Nothing has been recorded" and
 *     "the pool is spent" are different facts and a `0` says the second one.
 * [removed when published: a note that named a real site or a private business detail]
 *     after migration 0131, so it is not hypothetical.
 *   - THE FRONTIER PREMIUM IS A MULTIPLIER, NOT A CREDIT FIGURE. §9 says "5×
 *     the base", and the base depends on which answer was asked for; flattening
 *     it into one number would pick a base on the reader's behalf.
 *   - THE LEDGER SAYS WHETHER IT WAS CUT (`truncated`). A list that was
 *     shortened is not a history, and a room drawing it as one claims something
 *     it cannot.
 *
 * THE PAYLOAD CARRIES COPY, AND ONLY THIS PAYLOAD DOES. `name` and `what` on a
 * price are the published words for a published price — the same words §11.3
 * requires "verbatim on every surface" — so they belong beside the figure
 * rather than in whichever room happens to render it. Nothing else here is
 * copy: there is no sentence about what the meter means, no upgrade nudge and
 * no reassurance. Those are the room's.
 *
 * (Auto top-up and its `auto_topup` block were removed: CVL-388 S30, 2026-10-20.)
 */

import type { PlanPageReads } from '../../../packages/db/src/billing-page.ts';
import { SEARCH } from '../../../packages/db/src/owner-words.ts';
import type {
  BillingSummary,
} from '../../../packages/db/src/credit-ledger.ts';
import {
  CREDIT_PRICES,
  FRONTIER_MULTIPLIER,
  PRICED_ACTIONS,
  ROUTING_CREDITS,
  TOPUP_CREDITS_PER_PACK,
  TOPUP_USD_PER_PACK,
  billingPeriodStart,
  nextBillingPeriod,
  planEntitlements,
  type PlanEntitlements,
  type PricedAction,
} from '../../../packages/db/src/plans.ts';
import { PAYMENT_GRACE_DAYS, graceUntil } from '../../../packages/db/src/billing-policy.ts';
import type { SubscriptionState } from '../../../packages/db/src/workspace-plan.ts';
import { lineup, money, pricedAt, rawTier, type Money, type RawTier } from './billing-tiers-payload.ts';
import { pricingV2On } from '../../../packages/db/src/pricing-v2.ts';
import type { PriceVersion } from '../../../packages/db/src/price-book.ts';
import { PAID_PLANS_OPEN } from './early-access.ts';
import { MAX_PACKS } from './stripe-client.ts';

/**
 * THE PUBLISHED WORDS FOR A PUBLISHED PRICE.
 *
 * `what` describes what is bought, never how it works and never how well it
 * works. "A question that takes a longer look before answering" is a statement
 * about scope; "a more accurate answer" would be a claim about quality that
 * nothing measures. Voice law: plain English, people not users, no superlative
 * anybody would have to take on trust.
 */
const PRICE_COPY: Record<PricedAction, { name: string; what: string }> = {
  'standard-question': {
    name: 'A question',
    what: 'One question about your site, answered from the readings on file.',
  },
  'deep-analysis': {
    name: 'A deep analysis',
    what: 'A question that takes a longer look across more of your readings before answering.',
  },
  'ai-seo-report': {
    name: 'The SEO report',
    what: 'The full report run, written up and delivered to your Email updates.',
  },
  'extra-digest-run': {
    name: 'An extra email update',
    what: 'An email update sent outside the normal schedule.',
  },
  'site-audit': {
    name: 'A site audit',
    what: 'A crawl of your site, reporting the technical faults it finds page by page.',
  },
  'run-rank-now': { name: 'Rank check now', what: 'Where your tracked keywords rank today, checked on demand.' },
  'refresh-competitors': { name: 'Competitors', what: 'Who else ranks for your keywords, refreshed.' },
  'refresh-backlinks': { name: SEARCH.backlinks, what: 'The links pointing to your site, refreshed.' },
  'refresh-link-gap': { name: 'Link gap', what: 'Sites that link to a rival and not to you.' },
  'suggest-keywords': { name: 'Keyword ideas', what: 'Keywords your site could rank for, suggested.' },
  'research-keywords': { name: 'Keyword research', what: 'Search volume and difficulty for the keywords you chose.' },
  'refresh-ai-visibility': { name: 'AI visibility', what: 'Whether AI assistants mention your site, checked.' },
  'generate-paid-report': { name: 'Paid search report', what: 'A written report on your paid search, run on demand.' },
  'error-fix-draft': { name: 'Draft a fix', what: 'A proposed code fix for an error on your site.' },
};

/** `key` is what `apps/web-w7/lib/seo/actions.ts` looks an action up by. */
export interface RawPrice {
  key: string;
  name: string;
  what: string;
  /** Exactly one of these two is a number. */
  credits: number | null;
  multiplier: number | null;
}

/**
 * §9's whole published list: the five credit prices, the frontier premium as a
 * multiplier, and the one thing that is free and says so.
 *
 * THE FREE ENTRY IS NOT DECORATION. §9: "Ask's simple question-routing is free
 * and says so." A price list that simply omits the free thing leaves a reader
 * to assume it costs something unstated, which is the same worry the whole
 * price-before-the-press rule exists to remove.
 */
export const RAW_PRICES: readonly RawPrice[] = [
  ...PRICED_ACTIONS.map((key) => ({
    key,
    name: PRICE_COPY[key].name,
    what: PRICE_COPY[key].what,
    // Read from the table, never typed here: §11.3 asks for "one vocabulary,
    // verbatim on every surface", and that is a fact about the code or it is a
    // promise about proofreading.
    credits: CREDIT_PRICES[key],
    multiplier: null,
  })),
  {
    key: 'frontier-answer',
    name: 'A premium answer',
    what: 'The same answer, from the most expensive option we offer.',
    credits: null,
    multiplier: FRONTIER_MULTIPLIER,
  },
  {
    key: 'question-routing',
    name: 'Routing your question',
    what: 'Matching what you asked to the readings that answer it. Always free.',
    credits: ROUTING_CREDITS,
    multiplier: null,
  },
];

export interface RawBilling {
  /**
   * 0255: a tier given without Stripe — 'promo' is a plan trial ("N days left"),
   * 'admin' a comp ("Complimentary"), 'sandbox' a test checkout. `plan` above is
   * the EFFECTIVE tier; this says why it is not (only) the paid one. Null = none.
   */
  plan_override: {
    plan: string;
    source: 'admin' | 'promo' | 'sandbox';
    label: string | null;
    /** `2026-10-25T12:00:00Z`; null = until Convertlyft ends it. */
    ends_at: string | null;
  } | null;
  plan: {
    key: string;
    name: string;
    price: Money;
    /** Ten months (§11.3 "2 months free"); Free is 0 here too. */
    price_yearly: Money;
    /** 'month' | 'year' as billed on the Stripe subscription (0149); null when
     *  there is no paid subscription on file. The room's toggle starts here. */
    interval: 'month' | 'year' | null;
    credits_per_month: number;
    /** 0268: null on every tier sold — the meter is visits, events have no quota. */
    events_per_month: number | null;
    /** 0267/0268: the two usage quotas; null = no quota on this tier (every legacy tier). */
    visits_per_month: number | null;
    pages_per_month: number | null;
    /** 0268: the Scale step on file (visits a month); null otherwise. */
    plan_visits: number | null;
    /** On file for an early-access account; not sold, never in the picker. */
    legacy: boolean;
    sites: number | null;
    event_retention_months: number;
    replay_retention_days: number | null;
    /** 0270: when the paid period renews (Stripe's figure), ISO; null when nothing paid is on file or it is ending. */
    renews_on: string | null;
    /** 0270: when the plan ENDS — the owner cancelled, or dunning ran out; null otherwise. */
    ends_on: string | null;
    /** 0270: the cheaper tier scheduled for `on` (the period end); null when none is pending. */
    pending: { plan: string; name: string; visits: number | null; interval: 'month' | 'year' | null; on: string | null } | null;
  } | null;
  credits: {
    balance: number | null;
    granted: number | null;
    spent: number | null;
    period_start: string | null;
    refills_on: string | null;
    /** Spec §5.1: what drew credits this month, by the ledger's own action, largest first. */
    drawn_this_month: ReadonlyArray<{ action: string; label: string; credits: number }>;
  };
  /** 0267: the month's three meters for the account (the usage read's own block); null for a site with no account. */
  meters: PlanPageReads['meters'];
  /** Spec §5.1 "Fits your usage": the smallest plan covering the last 30 days, with the counted basis. */
  fits: PlanPageReads['fits'];
  /** Spec §5.3: the one pack, and the most one press may buy. */
  pack: { credits: number; price: Money; max_packs: number };
  prices: readonly RawPrice[];
  payment: {
    connected: boolean;
    /** A completed Checkout has handed back a Stripe customer (0148), so the
     *  billing portal — invoices, card, cancel — can be opened. */
    customer_on_file: boolean;
    /** 0270, spec §5.7: the first unpaid invoice of the current run, ISO; null = paid up. */
    failed_at: string | null;
    /** When the grace ends and the plan is ended by the billing sweep; null when nothing failed. */
    grace_until: string | null;
    grace_days: number;
  };
  /**
   * §11.3's table, on the wire.
   *
   * WHY IT IS SENT RATHER THAN TYPED IN THE ROOM. §11.3 opens "one vocabulary,
   * verbatim on every surface", and `apps/web-w7` deliberately does not import
   * from `@convertlyft/db` — the barrel re-exports `./driver`, which would put
   * `pg` in a browser bundle. So the room would otherwise hold a SECOND copy of
   * every tier figure, in a file no test compares to `plans.ts`. Sending them is
   * how the pricing table and the buy button read the same constant, which is
   * the same reason `prices` is sent rather than typed.
   */
  tiers: readonly RawTier[];
  /**
   * Admin A4 (R7 D): the price book version these figures are from — the
   * account's pin. The room sends it back with a purchase; a stale one is
   * refused 409 price_changed. Null when no version could be read.
   */
  price_version: number | null;
  /** True while paid plans are not open (`early-access.ts`): everything is free
   *  for now, no tier is purchasable, and the room says so in one line. */
  early_access: boolean;
}

function rawPlan(plan: PlanEntitlements | null, interval: 'month' | 'year' | null, sub: SubscriptionState | null): RawBilling['plan'] {
  if (plan === null) return null;
  const pending = sub?.pending ?? null;
  return {
    key: plan.id,
    name: plan.label,
    price: money(plan.priceUsdMonthly),
    price_yearly: money(plan.priceUsdYearly),
    interval,
    credits_per_month: plan.creditsPerMonth,
    events_per_month: plan.eventsPerMonth,
    visits_per_month: plan.visitsPerMonth,
    pages_per_month: plan.pagesPerMonth,
    plan_visits: plan.scaleVisits,
    legacy: plan.legacy,
    sites: plan.sites,
    // EVENT retention. §11.3 is explicit that the 1/6/12/24 months are
    // events and that replay is a separate, shorter hold.
    event_retention_months: plan.eventRetentionMonths,
    replay_retention_days: plan.replayRetentionDays,
    // 0270: the same date is a renewal or an ending — never both.
    renews_on: sub?.periodEnd && !sub.cancelAtPeriodEnd ? sub.periodEnd : null,
    ends_on: sub?.periodEnd && sub.cancelAtPeriodEnd ? sub.periodEnd : null,
    pending: pending === null
      ? null
      : {
          plan: pending.plan,
          name: planEntitlements(pending.plan, pending.visits)?.label ?? pending.plan,
          visits: pending.visits,
          interval: pending.interval,
          on: sub?.periodEnd ?? null,
        },
  };
}


/**
 * `paymentConnected` is a FACT ABOUT THIS DEPLOYMENT, not about the workspace,
 * which is why it arrives as an argument rather than out of the summary. It is
 * true only when a Stripe test key AND a webhook secret both exist — see
 * `stripe-env.ts`'s `canTakePayment` for why one without the other is worse
 * than neither.
 */
export function rawBilling(
  summary: BillingSummary,
  paymentConnected: boolean,
  customerOnFile = false,
  paidPlansOpen: boolean = PAID_PLANS_OPEN,
  /** The page's three counted reads (billing-page.ts); null = not read, and the fields say so. */
  page: PlanPageReads | null = null,
  /** 0270: what the subscription does next; null = not read (the price list, a test). */
  sub: SubscriptionState | null = null,
  /** A4: the account's pinned, published price book version; null = plans.ts. */
  book: PriceVersion | null = null,
): RawBilling {
  const plan = summary.entitlements;
  const o = summary.override;
  const fits = page?.fits ?? null;
  const listed = lineup(summary.plan);
  return {
    plan_override: o === null ? null : { plan: o.plan, source: o.source, label: o.label, ends_at: o.endsAt },
    plan: rawPlan(plan, summary.interval, sub),
    credits: {
      // NULL, NOT ZERO, when nothing has ever been recorded. A zero balance is
      // "the pool is spent"; this is "there is no pool", and every one of the
      // [removed when published: a note that named a real site or a private business detail]
      balance: summary.hasLedger ? summary.balance : null,
      // A grant that has not landed is absent, not zero — the refill either
      // happened this month or it did not.
      granted: summary.grantedThisPeriodExists ? summary.grantedThisPeriod : null,
      // A workspace WITH a pool and no presses has genuinely spent zero, and
      // that zero is worth saying. One with no pool has not spent nothing; it
      // has no meter.
      spent: summary.hasLedger ? summary.spentThisPeriod : null,
      period_start: summary.hasLedger ? billingPeriodStart(summary.period) : null,
      // Nothing refills a workspace nobody has put on a tier, so there is no
      // date to give and a date would be a promise.
      refills_on: plan === null ? null : billingPeriodStart(nextBillingPeriod(summary.period)),
      drawn_this_month: (page?.drawn ?? []).map((d) => ({ action: d.action, label: actionLabel(d.action), credits: d.credits })),
    },
    meters: page?.meters ?? null,
    fits,
    pack: { credits: TOPUP_CREDITS_PER_PACK, price: money(TOPUP_USD_PER_PACK), max_packs: MAX_PACKS },
    prices: RAW_PRICES,
    // R5 B: NO TIER FIGURES LEAVE THE SERVER until paid plans open — the room's
    // grid stays hidden and nothing in the payload names a tier price. Once open,
    // the figures are the pinned version's (R7 A).
    tiers: paidPlansOpen ? pricedAt(listed.map((tier) => rawTier(tier, summary, { paidPlansOpen, paymentConnected, fits })), pricingV2On() ? null : book) : [],
    price_version: book?.version ?? null,
    early_access: !paidPlansOpen,
    // Sent as a fact off the server so the room can say what is true of THIS
    // deployment rather than carrying a hardcoded apology. It used to be a
    // hardcoded `false` because D2 held Stripe as a placeholder; the owner
    // reversed that on 2026-08-27 and supplied a test account, so the answer is
    // now measured — and it stays false until a webhook secret exists as well
    // as a key, because a payment that cannot come back is not a payment.
    payment: {
      connected: paymentConnected,
      customer_on_file: customerOnFile,
      failed_at: sub?.paymentFailedAt ?? null,
      grace_until: graceUntil(sub?.paymentFailedAt ?? null),
      grace_days: PAYMENT_GRACE_DAYS,
    },
  };
}

/* ------------------------------------------------------------------------- *
 * The receipts
 * ------------------------------------------------------------------------- */

/**
 * A human name for what a row records.
 *
 * THE FALLBACK IS "Other usage", never the machine name. A key made readable
 * still showed internal run names ("Run:seo manual pull") in the billing room;
 * every key the ledger writes has a label below, and
 * tests/billing-action-labels.test.ts holds that line.
 */
export const OTHER_USAGE_LABEL = 'Other usage';

const ACTION_LABELS: Record<string, string> = {
  'monthly-grant': 'Monthly refill',
  // 0248: what last month's refill left unspent. Bought credits never expire.
  'monthly-reset': 'Unused monthly amount expired',
  'auto-topup': 'Auto top-up',
  // A pack the owner pressed a button for. Named as the person's own action so
  // it never reads as the automatic ceiling having fired.
  'credit-topup': 'Top-up bought',
  // Admin A2 (0254): credits Convertlyft added or took back by hand.
  'admin-grant': 'Added by Convertlyft',
  'admin-clawback': 'Removed by Convertlyft',
  // Admin A3 (0255): a promo code, a plan trial's credits, and its end.
  'promo-code': 'Promo code',
  'plan-trial': 'Plan trial',
  'trial-ended': 'Trial ended',
  // Estimates, under their public run names (packages/db/src/public-names.ts).
  'run:crawl_estimates': 'Crawl estimates',
  'run:error_owner_estimates': 'Error owner estimates',
  // Metered spends: vendor_calls.feature (0265) and crawled pages (0245).
  'run:seo_manual_pull': 'SEO checks you asked for',
  'run:seo_rank_batch': 'SEO data refreshes',
  'run:seo_research': 'SEO research (agents)',
  'run:seo_flow_auto': 'Automatic SEO run',
  'crawl-pages': 'Crawled pages',
  ask: 'Ask',
  'content-draft': 'Content drafts',
  'swap-propose': 'Wording suggestions',
  'replay-summary': 'Replay summaries',
  ...Object.fromEntries(PRICED_ACTIONS.map((key) => [key, PRICE_COPY[key].name])),
};

export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? OTHER_USAGE_LABEL;
}
