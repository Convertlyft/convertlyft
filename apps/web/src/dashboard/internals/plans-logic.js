// PLANS & BILLING — the page's pure logic (pricing spec §5.1, §5.3, §5.4),
// beside billing-logic.js (the meter, the refusals, tierAction). No fetch, no
// JSX, so every sentence is vitest-seamed (apps/web/tests/plans-logic.test.ts).
//
// EVERY FIGURE COMES OFF `/connect/billing`: the lineup, the Scale ladder, the
// pack, the suggested ceiling, the fit and its basis. Nothing here knows a
// price or a quota, and a sentence never carries a number the payload did not.

import {
  BILLED_BY_SHOPIFY,
  CHANGE_REFUSALS,
  CHANGE_SCHEDULED_LINE,
  CHECKOUT_REFUSALS,
  PORTAL_REFUSALS,
  fmtDay,
  historyLine,
  money,
  priceMonthlyLine,
  priceYearlyLine,
  replayLine,
  tierAction,
  tierPriceLine,
} from './billing-logic';

import { dollars } from './promo-logic';
// The grace banner is QuotaBanner's, on every page: it lives in usage-logic.js (CVL-693).
export { paymentFailedLine } from './usage-logic';
import { siteClock, siteDay } from './reportZone';
import { EXTRA_VISITS, PRICING, upgradeWords } from '../../../../../packages/db/src/owner-words';
import { grantLine } from '../../../../../packages/db/src/allowances';
import { capRefusal } from '../../../../../packages/db/src/auto-scale';
import { PRO_STEPS } from '../../../../../packages/db/src/pricing-v2';

export { CHANGE_SCHEDULED_LINE };

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => Number(v).toLocaleString('en-US');

/* ------------------------------------------------------------------------- *
 * A tier card
 * ------------------------------------------------------------------------- */

/** The allowances as plain numbers with units; a tier without a quota says so. */
/** Pricing v2 (V7): a tier that carries the named allowances speaks the glossary's words. */
const v2Tier = (tier) => isNum(tier?.keywords_tracked);
// D27: label: value — "Google rankings tracked: 150 keywords (checked daily)". Free checks weekly (decisions Q6).
const cadenceOf = (tier) => tier?.keywords_cadence ?? (tier?.key === 'free' || tier?.name === 'Free' ? 'weekly' : 'daily');
const checked = (cadence) => (cadence === 'weekly' ? PRICING.checkedWeekly : PRICING.checkedDaily);

export function allowanceLines(tier) {
  return [
    isNum(tier?.visits_per_month) ? `${num(tier.visits_per_month)} visits a month` : 'Visits: no limit on this plan',
    isNum(tier?.pages_per_month)
      ? (v2Tier(tier) ? `${PRICING.pagesScanned}: ${num(tier.pages_per_month)} ${PRICING.aMonth}` : `${num(tier.pages_per_month)} crawled pages a month`)
      : 'Crawled pages: no limit on this plan',
    // Pricing v2: the step's monthly amounts, in the owner words.
    // Fix drafts are not offered right now (owner, D27): never listed.
    isNum(tier?.keywords_tracked) ? `${PRICING.keywordsTracked}: ${num(tier.keywords_tracked)} ${PRICING.keywordsUnit} (${checked(cadenceOf(tier))})` : null,
    isNum(tier?.page_plans) ? `${PRICING.pagePlans}: ${num(tier.page_plans)} ${PRICING.aMonth}` : null,
    isNum(tier?.competitors_watched) ? `${PRICING.competitorsWatched}: ${num(tier.competitors_watched)} (${PRICING.checkedMonthly})` : null, // grill Q7
  ].filter(Boolean);
}

/** "Everything in Free, plus:" — only what grows from the tier before it. */
export function everythingPlus(tier, previous) {
  if (!tier || !previous) return [];
  const lines = [];
  // [removed when published: a note that named a real site or a private business detail]
  const grow = (key, unit, label = false) => {
    const now = tier[key];
    const was = previous[key];
    if (isNum(now) && (!isNum(was) || now > was)) lines.push(`${label ? `${unit}: ${num(now)} ${PRICING.aMonth}` : `${num(now)} ${unit}`} (${previous.name}: ${isNum(was) ? num(was) : 'no limit'})`);
  };
  grow('visits_per_month', 'visits a month');
  if (v2Tier(tier)) grow('pages_per_month', PRICING.pagesScanned, true);
  else grow('pages_per_month', 'crawled pages a month');
  if (tier.replay_note && tier.replay_note !== previous.replay_note) lines.push(tier.replay_note);
  return lines;
}

/* ------------------------------------------------------------------------- *
 * The step slider (Scale under v1, Pro under pricing v2: the tier that carries steps)
 * ------------------------------------------------------------------------- */

/** The index of the step on file, or the base step. */
export function stepIndex(steps, visits) {
  const i = (steps ?? []).findIndex((s) => s.visits === visits);
  return i < 0 ? 0 : i;
}

/* [removed when published: a note that named a real site or a private business detail] */
export function shortCount(n) {
  if (n >= 1_000_000) return `${n / 1_000_000}M`;
  return `${Math.round(n / 1_000)}k`;
}

export const sliderMarks = (steps) => (steps ?? []).map((s, i) => ({ value: i, label: shortCount(s.visits) }));

/** The stepped card re-priced at a step; any other tier unchanged. */
export function tierAtStep(tier, step) {
  if (!tier?.steps?.length || !step) return tier;
  return {
    ...tier,
    price: step.price,
    price_yearly: step.price_yearly,
    visits_per_month: step.visits,
    pages_per_month: step.pages_per_month,
    keywords_tracked: step.keywords_tracked,
    keywords_cadence: step.keywords_cadence,
    page_plans: step.page_plans,
    competitors_watched: step.competitors_watched,
  };
}

// D27: fix drafts are not offered right now, so the billing room lists no fix-drafts meter.
const ALLOWANCE_KINDS = ['page_plans', 'keywords', 'competitors'];
const keywordsLabel = (cadence) => `${PRICING.keywordsTracked} (${checked(cadence)})`;
const ALLOWANCE_LABEL = { page_plans: PRICING.pagePlans, competitors: `${PRICING.competitorsWatched} (${PRICING.checkedMonthly})` }; // grill Q7

/** Pricing v2: the month's named allowances as rows — "3 of 10" — in the owner words; nothing without a limit. */
export function allowanceRows(allowances) {
  if (!allowances) return [];
  return ALLOWANCE_KINDS.filter((k) => isNum(allowances[k]?.limit)).map((k) => {
    const a = allowances[k];
    return { kind: k, label: k === 'keywords' ? keywordsLabel(a.cadence) : ALLOWANCE_LABEL[k], line: `${num(a.used)} of ${num(a.limit)}`, full: a.left === 0, note: grantLine(k, a.granted ?? 0) };
  });
}

/** Under the slider at its top step. The number is the top step's own. */
/** Under the slider: the next step up with its price (D27: no per-visit price). Null at the top step. */
export function stepNote(steps, idx) {
  const s = steps?.[idx];
  if (!s || !(s.visits > 0)) return null;
  const next = steps[idx + 1];
  return next ? `Next step: ${num(next.visits)} visits, $${num(next.price.amount)} a month.` : null;
}

/**
 * CVL-588 S7 (GLOSSARY D34): the top step on monthly billing needs a monthly limit. The payload's auto_scale names
 * that step, the pre-filled limit and the extra-visits price (all null while extra_visits is off). Null: no field.
 */
export function limitAsk(autoScale, stepVisits, interval) {
  const at = autoScale?.limit_step_visits;
  if (!at || stepVisits !== at || interval !== 'month') return null;
  const own = autoScale.monthly_cap_usd;
  const below = own != null && !ownLimitFits(autoScale);
  const price = PRO_STEPS.find((s) => s.visits === at)?.priceUsdMonthly;
  const why = below ? ` ${upgradeWords(EXTRA_VISITS.limitBelowPrice, { limit: money({ amount: own, currency: 'USD' }), price: money({ amount: price, currency: 'USD' }) })}` : '';
  return { defaultUsd: limitPrefill(autoScale), help: `${limitHelpLine(autoScale)}${why}` };
}

/** The account's own Auto-scale limit, when the top step would take it (capRefusal: at least its price, under the maximum). */
const ownLimitFits = (autoScale) =>
  autoScale?.monthly_cap_usd != null && capRefusal(autoScale.monthly_cap_usd, autoScale.limit_step_visits, 'month') === null;

/** The field's starting value: the account's own limit when the top step takes it (one number for both), else the default. */
export const limitPrefill = (autoScale) => (ownLimitFits(autoScale) ? autoScale.monthly_cap_usd : autoScale?.default_usd ?? null);

/* [removed when published: a note that named a real site or a private business detail] */
export const limitHelpLine = (autoScale) =>
  upgradeWords(EXTRA_VISITS.limitHelp, { top: autoScale.limit_step_visits, rate: money({ amount: autoScale.extra_visits_usd_per_1000, currency: 'USD' }) });

/** "Monthly limit: $700 a month". */
export const limitShownLine = (capUsd) => upgradeWords(EXTRA_VISITS.limitShown, { limit: money({ amount: capUsd, currency: 'USD' }) });

/**
 * CVL-592 (S8): what the billing meter adds on the top step, from the payload (auto_scale names the step only while
 * extra_visits is on, and never for a comp). Monthly: the extra visits this month and the monthly limit, with Change
 * limit. Yearly: that extra visits need monthly billing. Null otherwise. The cost so far waits for S6's charge.
 */
export function extraVisitsMeter(data) {
  const top = data?.auto_scale?.limit_step_visits;
  const plan = data?.plan;
  if (!isNum(top) || plan?.key !== 'pro' || plan.plan_visits !== top) return null;
  if (plan.interval === 'year') return { lines: [upgradeWords(EXTRA_VISITS.yearlyNotice, { top })], changeLimit: false };
  // Only an account that must keep a limit (a Stripe subscription): never Shopify-billed or one with no Stripe.
  if (plan.interval !== 'month' || data.auto_scale.limit_required !== true) return null;
  const used = data?.meters?.visits?.used;
  const cap = data.auto_scale.monthly_cap_usd;
  return {
    lines: [
      upgradeWords(EXTRA_VISITS.extraVisitsLine, { n: Math.max(0, isNum(used) ? used - top : 0), top }),
      isNum(cap) ? limitShownLine(cap) : EXTRA_VISITS.limitNotSet,
    ],
    changeLimit: true,
  };
}

/** What a Choose or Upgrade press adds: the limit typed, only when the step asks for one. */
export const limitBody = (ask, typed) => (ask ? { monthly_cap_usd: Number(typed) } : {});

export function aboveTopLine(steps) {
  const top = steps?.[steps.length - 1];
  return top ? `More than ${num(top.visits)} visits a month? Email us.` : null;
}

/**
 * A Scale account looking at another step of its own tier: a bigger step is
 * an Upgrade, a smaller one a Downgrade (the period-end flow, spec §5.6), the
 * step on file is nothing, and nothing while a change is already scheduled.
 * Null for every other tier, and null without card payments on this
 * deployment — `tierAction` decides those and says why.
 */
export function scaleStepAction(tier, plan, stepVisits, payment) {
  if (!tier?.steps?.length || !tier.current || plan?.key !== tier.key) return null;
  if (payment?.connected !== true) return null;
  const onFile = isNum(plan.plan_visits) ? plan.plan_visits : null;
  if (!isNum(stepVisits) || stepVisits === onFile) return null;
  if (plan.pending || plan.ends_on) return { kind: 'none', why: CHANGE_SCHEDULED_LINE };
  return stepVisits > (onFile ?? 0) ? { kind: 'upgrade', label: 'Upgrade' } : { kind: 'downgrade', label: 'Downgrade' };
}

/* ------------------------------------------------------------------------- *
 * Fits your usage (spec §5.1)
 * ------------------------------------------------------------------------- */

const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

export function fitsLine(fits, tiers) {
  if (!fits?.basis) return null;
  const b = fits.basis;
  // No credits on owner screens (D24a, CVL-448: one wording); pages by the allowance's own words (D27).
  const basis = `In the last ${num(b.days)} days: ${plural(b.visits, 'visit', 'visits')}, ${num(b.pages)} ${PRICING.pagesScanned.toLowerCase()}.`;
  if (fits.over) return `${basis} That is more than the biggest plan covers — email us and we will size one.`;
  const name = (tiers ?? []).find((t) => t.key === fits.plan)?.name ?? fits.plan;
  const step = isNum(fits.visits) ? ` at ${num(fits.visits)} visits a month` : '';
  return `Fits your usage: ${name}${step}. ${basis}`;
}

/** When the basis was counted, on the site's clock: "Counted 2026-10-20 16:00". */
export function countedLine(fits) {
  const t = Date.parse(fits?.basis?.as_of ?? '');
  if (Number.isNaN(t)) return null;
  return `Counted ${siteDay(t)} ${siteClock(t)} from this account’s own visits and scans. Measured, not estimated.`;
}

/* ------------------------------------------------------------------------- *
 * The current plan
 * ------------------------------------------------------------------------- */

/**
 * [removed when published: a note that named a real site or a private business detail]
 * BILLED. A price is printed only when a subscription is on file (an
 * interval); a plan set by hand during early access, or Free, bills nothing
 * and the line says so rather than quoting a list price as a charge.
 */
export function currentPlanLine(plan) {
  if (!plan) return null;
  const parts = [plan.name];
  if (isNum(plan.plan_visits)) parts.push(`${num(plan.plan_visits)} visits a month`);
  if (plan.interval === 'year') parts.push(priceYearlyLine(plan.price_yearly));
  else if (plan.interval === 'month') parts.push(priceMonthlyLine(plan.price));
  else if (plan.price?.amount > 0) parts.push('nothing is billed');
  if (plan.legacy) parts.push('set during early access');
  return parts.join(' · ');
}

export const LEGACY_PLAN_LINE =
  'This plan was set during early access. The plans below are what we sell now; nothing changes on yours until you choose one.';

/* ------------------------------------------------------------------------- *
 * The plan card: renews on, ends on, a pending change (spec step 5)
 * ------------------------------------------------------------------------- */

const stepTail = (visits) => (isNum(visits) ? ` at ${num(visits)} visits a month` : '');
const untilWords = (iso) => {
  const day = fmtDay(iso);
  return day ? `until ${day}` : 'until the end of the paid period';
};

/** "Renews Nov 11, billed monthly." / what is kept until when, and what follows. Null when nothing paid is on file. */
export function renewalLine(plan) {
  if (!plan) return null;
  const pending = plan.pending ?? null;
  if (pending && pending.plan !== 'free') {
    return `You keep ${plan.name} ${untilWords(pending.on ?? plan.renews_on ?? plan.ends_on)}, then ${pending.name}${stepTail(pending.visits)}. Nothing is deleted.`;
  }
  // The plan is the billing account's (0245), so it is the account that moves, not one site.
  if (plan.ends_on || pending?.plan === 'free') {
    return `You keep ${plan.name} ${untilWords(plan.ends_on ?? pending?.on)}. After that this account is on Free. Nothing is deleted.`;
  }
  if (plan.renews_on) return `Renews ${fmtDay(plan.renews_on)}, billed ${plan.interval === 'year' ? 'yearly' : 'monthly'}.`;
  return null;
}

/** The Keep button's label, only while something is scheduled. */
export function keepPlanLabel(plan) {
  if (!plan) return null;
  return plan.pending || plan.ends_on ? `Keep ${plan.name}` : null;
}

/** After the downgrade route answered 200: what was scheduled, in the payload's names. */
export function scheduledLine(plan, pending, tiers) {
  const name = (tiers ?? []).find((t) => t.key === pending?.plan)?.name ?? pending?.plan;
  const then = pending?.plan === 'free' ? 'this account is on Free' : `${name}${stepTail(pending?.visits)}`;
  return `Done: you keep ${plan?.name ?? 'your plan'} ${untilWords(pending?.on)}, then ${then}. Change your mind from the plan card until then.`;
}

/* ------------------------------------------------------------------------- *
 * The change summary rail (spec §5.1) and the downgrade flow (spec §5.6)
 * ------------------------------------------------------------------------- */

export const TAX_LINE = 'Prices in USD. Taxes added where they apply.';

const ALLOWANCES = [
  ['visits_per_month', 'Visits', 'visits a month'],
  ['pages_per_month', 'Crawled pages', 'crawled pages a month'],
];

/* [removed when published: a note that named a real site or a private business detail] */
function fromToLines(from, to) {
  const lines = [];
  for (const [key, label, unit] of ALLOWANCES) {
    const was = from?.[key];
    const now = to?.[key];
    if (!isNum(now)) continue;
    if (isNum(was)) {
      if (was !== now) lines.push(`${label}: ${num(was)} → ${num(now)} a month`);
    } else lines.push(`${num(now)} ${unit}`);
  }
  return lines;
}

/**
 * Before a press: the new cost, what changes, what is charged when (no
 * proration figure is invented — Stripe computes it), the tax line, and the
 * button's words. `action` is tierAction's kind: buy, upgrade or switch.
 */
export function changeSummary({ from, to, interval, action, promo = /** @type {{ price_cents?: number, total_cents?: number } | null} */ (null) }) {
  const yearly = interval === 'year';
  const billing = action === 'buy'
    ? `Charged today, then on the same day every ${yearly ? 'year' : 'month'}. Cancel any time from this page; you keep the plan to the end of what you paid for.`
    : action === 'switch'
      ? `Billed ${yearly ? 'yearly' : 'monthly'} from now. Stripe works out the difference for the rest of this period and invoices it now.`
      : 'Stripe works out the difference for the rest of this period and invoices it now; the new price applies from then on.';
  // Admin A3: a code pre-validated at the picker changes what Checkout charges; the rail says so with
  // the server's own total, and leaves the regular price as the regular price.
  const promoLine = isNum(promo?.total_cents)
    ? `With your code the first charge is ${dollars(promo.total_cents)}; the regular price is ${tierPriceLine(to, interval)}.`
    : null;
  return {
    cost: `New cost: ${tierPriceLine(to, interval)}`,
    lines: action === 'switch' ? [] : fromToLines(from, to),
    billing,
    promo: promoLine,
    tax: TAX_LINE,
    button: action === 'buy' ? 'Continue to checkout' : 'Confirm change',
  };
}

/** The survey (spec §5.6): short keys the route stores, labels the owner reads. */
export const DOWNGRADE_REASONS = [
  { key: 'too_expensive', label: 'It costs more than it is worth to me' },
  { key: 'fewer_visits', label: 'Fewer visits than I planned for' },
  { key: 'not_using', label: 'I am not using enough of it' },
  { key: 'missing_feature', label: 'Something I need is missing' },
  { key: 'switching_tool', label: 'Moving to another tool' },
  { key: 'other', label: 'Something else' },
];

/** The consequences modal: before → after, what is kept until when, the retention, the two buttons. */
export function downgradeConsequences({ from, to }) {
  const lines = fromToLines(from, to).filter((l) => l.includes('→'));
  if (to?.replay_note && to.replay_note !== from?.replay_note) lines.push(to.replay_note);
  const day = fmtDay(from?.renews_on ?? from?.ends_on);
  const toFree = to?.key === 'free';
  const target = toFree ? 'Free' : `${to?.name}${stepTail(to?.steps?.length ? to.visits_per_month : null)}`;
  return {
    lines,
    keep: `You keep ${from?.name} ${untilWords(from?.renews_on ?? from?.ends_on)}. The change happens then, not now.`,
    retention: `Nothing is deleted on a downgrade: ${historyLine(to?.event_retention_months)} · ${replayLine(to?.replay_retention_days)}, the same on every plan.`,
    confirm: `${toFree ? 'Cancel plan' : 'Downgrade'} — ${target} ${day ? `from ${day}` : 'from the end of the paid period'}`,
    keepButton: `Keep ${from?.name}`,
  };
}

/** Refusals the downgrade and keep routes can answer with, in the room's words. */
export const DOWNGRADE_REFUSALS = {
  billed_by_shopify: BILLED_BY_SHOPIFY,
  change_pending: 'A change is already scheduled for this plan. Keep your plan first, then choose again.',
  not_a_downgrade: 'That is not a cheaper plan. Use Upgrade or Switch on the plan card instead.',
  no_subscription: CHANGE_REFUSALS.no_subscription,
  no_customer: PORTAL_REFUSALS.no_customer,
  downgrade_failed: 'Stripe could not schedule the change. Nothing was changed.',
  keep_failed: 'Stripe could not undo the change. Nothing was changed; try again in a minute.',
  nothing_pending: 'Nothing is scheduled on this plan, so there is nothing to keep.',
  bad_survey: 'That answer could not be stored. Pick from the list, or shorten the note.',
  bad_purchase: CHECKOUT_REFUSALS.bad_purchase,
  paid_plans_not_open: CHECKOUT_REFUSALS.paid_plans_not_open,
  forbidden: 'Only the owner of this site can change its plan.',
  payment_not_configured: CHECKOUT_REFUSALS.payment_not_configured,
};

export const downgradeRefusal = (body) => {
  const base = DOWNGRADE_REFUSALS[body?.error] ?? 'The change could not be made. Nothing was changed.';
  const said = typeof body?.detail === 'string' ? body.detail.replace(/^\d{3}\s*/, '').trim() : '';
  return (body?.error === 'downgrade_failed' || body?.error === 'keep_failed') && said ? `${base} Stripe said: ${said}` : base;
};

export const KEPT_LINE = 'Kept: your plan carries on as it was. Nothing is scheduled.';

/* ------------------------------------------------------------------------- *
 * The plan picked on /pricing (plan-pick.js carries it through sign-up)
 * ------------------------------------------------------------------------- */

const PRESSABLE = ['buy', 'upgrade', 'switch'];

/**
 * How the plan picker opens on a pick: the interval, the Scale step, and the
 * change summary's press when the picked plan has one (Choose, Upgrade or a
 * switch of interval — the same decision the card's own button makes). Null
 * when the payload does not sell the picked plan. A step the published ladder
 * lacks is ignored and Scale opens on its usual step.
 */
export function openingPick(data, pick) {
  if (!pick || !Array.isArray(data?.tiers)) return null;
  const tier = data.tiers.find((t) => t.key === pick.plan && !t.legacy);
  if (!tier) return null;
  const interval = pick.interval ?? data.plan?.interval ?? 'year';
  const steps = data.tiers.find((t) => t.key === 'scale')?.steps ?? [];
  const picked = pick.plan === 'scale' ? steps.findIndex((s) => String(s.visits) === pick.visits) : -1;
  const stepIdx = picked >= 0 ? picked : stepIndex(steps, data.plan?.plan_visits ?? null);
  const step = steps[stepIdx] ?? null;
  const shown = tier.key === 'scale' ? tierAtStep(tier, step) : tier;
  const early = data.early_access === true;
  const action = (early ? null : scaleStepAction(shown, data.plan, step?.visits, data.payment))
    ?? tierAction(shown, data.payment, data.plan, interval, early);
  return { interval, stepIdx, selected: PRESSABLE.includes(action.kind) ? { tier: shown, action: action.kind } : null };
}
