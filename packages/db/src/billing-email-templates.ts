import { EXTRA_VISITS, PRICING, upgradeWords } from './owner-words';
import { PLANS, type PlanId, type PlanInterval } from './plans';
import { FREE_STEP } from './pricing-v2';
import { W7_LIGHT, renderW7Email, type RenderedEmail, type W7Block } from './w7-email';

/**
 * The billing notices (2026-10-11): a plan started, changed, ended, or a
 * payment failed. Sent by `lifecycle-email-sweep.ts` from `stripe_events`, on
 * the transactional lane — an account notice, not a list, so there is nothing
 * to unsubscribe from and the footer says why the reader got it.
 *
 * Every claim is one the code makes true: the tier and interval are what
 * Stripe signed (`stripe-webhook.ts`), a change moves no credits until the next
 * refill, an ended plan returns the workspace to Free and keeps granted credits.
 * Nothing here says what Stripe itself mails, because that is Stripe's setting.
 */

export interface BillingEmailInput {
  workspaceName: string;
  plan: PlanId;
  interval: PlanInterval | null;
  billingUrl: string;
  /** Pricing v2 (behind the switch): the account's step, by its visits a month. */
  visits?: number | null;
  v2?: boolean;
}

/* [removed when published: a note that named a real site or a private business detail] */
const stepLabel = (input: BillingEmailInput, label: string) =>
  input.v2 && input.visits ? `${label} · ${input.visits.toLocaleString('en-US')} ${PRICING.visitsAMonth.toLowerCase()}` : label;

function footer(workspaceName: string): string {
  return `You get this because you own the ${workspaceName} workspace in Convertlyft.`;
}

function billedLine(interval: PlanInterval | null): string {
  return interval === 'year' ? 'yearly' : 'monthly';
}

function render(subject: string, workspaceName: string, preheader: string, blocks: W7Block[], unsubscribeUrl: string | null = null): RenderedEmail {
  return renderW7Email({
    subject,
    site: workspaceName,
    palette: W7_LIGHT,
    preheader,
    blocks,
    footerNote: footer(workspaceName),
    unsubscribeUrl,
  });
}

/**
 * 0270 / spec §5.5 — a visits or pages meter at 80% or at its limit, once per
 * meter per month, on the digest lane (it is a usage notice, with the
 * unsubscribe every digest carries). Every figure is the account's own
 * counted month (`account_usage_month`); what follows the limit is what the
 * code does: visits keep counting, and recording carries on up to twice the plan's visits, then pauses until the 1st
 * (CVL-447, usage-counters.ts `replayPolicy`); crawls keep running and each page past the limit costs one credit (0331).
 */
export interface MeterEmailInput {
  workspaceName: string;
  meter: 'visits' | 'pages';
  used: number;
  quota: number;
  percent: number;
  state: 'near' | 'over' | 'double';
  /** Pricing v2 (behind the switch): the glossary's words, and what v2 does past the limit. */
  v2?: boolean;
  /** CVL-592 (S8, extra_visits on): the visits meter on the top step, where there is no step to move up to: visits
   *  above it are extra visits at `rate` per 1,000, never more than `limit` (null: none set, nothing extra charged). */
  extra?: { top: number; rate: number; limit: number | null } | null;
  billingUrl: string;
  unsubscribeUrl: string;
}

export function renderMeterEmail(input: MeterEmailInput): RenderedEmail {
  const n = (v: number) => v.toLocaleString('en-US');
  // D27 (owner 2026-10-17): the v2 page allowance is "Pages scanned"; it names the allowance,
  // [removed when published: a note that named a real site or a private business detail]
  const ownPages = input.meter !== 'visits' && Boolean(input.v2);
  const own = PRICING.pagesScanned.toLowerCase(); // "pages scanned"
  const unit = input.meter === 'visits' ? 'visits' : 'crawled pages';
  const what = input.meter === 'visits' ? 'visits' : 'crawl';
  const near = input.state === 'near';
  const subject = ownPages
    ? near ? `Nearing this month’s limit for ${own}` : `This month’s limit for ${own} is reached`
    : near ? `Nearing this month’s ${what} limit` : `This month’s ${what} limit is reached`;
  const used = ownPages
    ? `${own} this month: ${n(input.used)} of ${n(input.quota)}`
    : `${n(input.used)} of ${n(input.quota)} ${unit} this month`;
  // Only what the code does (CVL-447, owner 2026-10-22, usage-counters.ts replayPolicy): visits keep counting, and
  // recording is on up to twice the plan's visits, then paused until the 1st. No number and no "is paused now": this
  // job's plan numbers can differ from the replay door's (its environment decides v1 or v2 quotas; Orch review #1857).
  // Pages past the limit are still counted (0331) — nothing in the crawl path stops them today. Only the glossary's
  // words; no credits.
  const recording = 'Recording pauses once you pass twice your plan’s visits and starts again on the 1st.';
  const usd = (v: number) => `$${Number.isInteger(v) ? n(v) : v.toFixed(2)}`;
  // Only the sweep sets it, and only for an account on the top step with extra_visits on: the v2 step is the fact.
  // Owner Q74 (2026-11-01): an account on extra visits keeps recording (usage-counters.ts onExtraVisits).
  const extra = input.meter === 'visits' && input.extra ? input.extra : null;
  const after = extra
    ? `${extra.limit === null
      ? upgradeWords(EXTRA_VISITS.meterOverNoLimit, { top: extra.top, rate: `$${extra.rate}` })
      : upgradeWords(EXTRA_VISITS.meterOverExtra, { top: extra.top, rate: `$${extra.rate}`, limit: usd(extra.limit) })} Tracking never stops. Every visit is still counted, and recording carries on as before.`
    : input.v2
    ? input.meter === 'visits'
      ? `Tracking never stops: every visit is still counted. ${recording} ${PRICING.moveUp} for more.`
      : `Pages past this month's allowance are still counted, and tracking is not affected. ${PRICING.moveUp} for more.`
    : input.meter === 'visits'
      ? `Tracking keeps counting past the limit. ${recording} An upgrade raises the limit.`
      : 'Crawls keep running, and pages crawled past the limit are still counted. An upgrade raises the limit. Tracking is not affected.';
  return render(
    subject,
    input.workspaceName,
    `${input.workspaceName}: ${used}.`,
    [
      { kind: 'heading', text: subject },
      {
        // amber = a leak to act on: nothing is broken, a plan limit is near or reached.
        kind: 'finding',
        tone: 'leak',
        headline: ownPages
          ? `${input.workspaceName}, ${used} (${input.percent}%).`
          : `${input.workspaceName} has used ${n(input.used)} of ${n(input.quota)} ${unit} this month (${input.percent}%).`,
        detail: [after],
      },
      { kind: 'button', label: 'See plans and usage', href: input.billingUrl },
      { kind: 'note', text: 'Allowances reset on the first of the month. You get this once per month, per limit.' },
    ],
    input.unsubscribeUrl,
  );
}

export function renderPlanStartedEmail(input: BillingEmailInput): RenderedEmail {
  const label = stepLabel(input, PLANS[input.plan].label);
  return render(
    `You are on the Convertlyft ${label} plan`,
    input.workspaceName,
    `The payment went through and ${input.workspaceName} is on ${label}.`,
    [
      { kind: 'heading', text: `Your ${label} plan has started` },
      { kind: 'lead', text: `The payment went through, and ${input.workspaceName} is now on ${label}.` },
      { kind: 'fact', label: 'Plan', value: label },
      { kind: 'fact', label: 'Billed', value: billedLine(input.interval) },
      { kind: 'button', label: 'Open billing', href: input.billingUrl },
      { kind: 'note', text: 'Your invoices, your card and the cancel button are all on the billing page.' },
    ],
  );
}

export function renderPlanChangedEmail(input: BillingEmailInput): RenderedEmail {
  const label = stepLabel(input, PLANS[input.plan].label);
  return render(
    `Your Convertlyft plan is now ${label}`,
    input.workspaceName,
    `${input.workspaceName} moved to ${label}, billed ${billedLine(input.interval)}.`,
    [
      { kind: 'heading', text: `Your plan changed to ${label}` },
      { kind: 'lead', text: `${input.workspaceName} is now on ${label}, billed ${billedLine(input.interval)}.` },
      // Pricing v2: the owner's promises (preview v5) and V5's own line. CVL-448 (a): the v1 note spoke of credits
      // (a hidden cost meter, never shown), so a v1 plan change says nothing more.
      ...(input.v2
        ? [{ kind: 'note' as const, text: `Everything is on every step; only visits and monthly amounts change. ${PRICING.moveDown} any time in Billing.` }]
        : []),
      { kind: 'button', label: 'Open billing', href: input.billingUrl },
    ],
  );
}

/**
 * Pricing v2 V8 (decisions Q14, behind the switch): a paid plan that ends drops to Free — the 5k-visit
 * rung with every feature — and tracking never stops. Free's amounts are pricing-v2.ts's FREE_STEP,
 * in the glossary's words; nothing about credits. "Nothing more is charged" is what the code does:
 * the webhook writes this only once Stripe has ended the subscription.
 */
function renderOnFreeNowEmail(input: { workspaceName: string; billingUrl: string; shopify?: boolean }): RenderedEmail {
  const n = (v: number) => v.toLocaleString('en-US');
  return render(
    'You are on Convertlyft Free now',
    input.workspaceName,
    `${input.workspaceName} is on Free. ${PRICING.neverStops}.`,
    [
      { kind: 'heading', text: 'You are on Free now' },
      {
        kind: 'lead',
        text: `Your paid plan has ended, and ${input.workspaceName} is on Free: ${n(FREE_STEP.visits)} visits a month, with every feature.`,
      },
      { kind: 'lead', text: `${PRICING.neverStops}, and your history is untouched. Nothing more is charged.` },
      { kind: 'fact', label: PRICING.visitsAMonth, value: n(FREE_STEP.visits) },
      // D27: label: value; fix drafts are not offered right now, so not listed.
      { kind: 'fact', label: PRICING.pagesScanned, value: `${n(FREE_STEP.pagesPerMonth)} ${PRICING.aMonth}` },
      { kind: 'fact', label: PRICING.keywordsTracked, value: `${n(FREE_STEP.keywordsTracked)} ${PRICING.keywordsUnit} (${PRICING.checkedWeekly})` },
      { kind: 'fact', label: PRICING.pagePlans, value: `${n(FREE_STEP.pagePlans)} ${PRICING.aMonth}` },
      { kind: 'fact', label: PRICING.competitorsWatched, value: `${n(FREE_STEP.competitorsWatched)} (${PRICING.checkedMonthly})` }, // grill Q7
      // A Shopify-billed account pays and leaves through Shopify (0355, V8): no Billing button, and
      // leaving is removing the app there — our Settings refuse close and delete for it.
      ...(input.shopify
        ? [{
            kind: 'note' as const,
            text: `${PRICING.moveUp} any time in the Convertlyft app in your Shopify admin. ${PRICING.leaveAnyTime}: remove the Convertlyft app in your Shopify admin.`,
          }]
        : [
            { kind: 'button' as const, label: 'Open billing', href: input.billingUrl },
            {
              kind: 'note' as const,
              text: `${PRICING.moveUp} any time in Billing. ${PRICING.leaveAnyTime}: close the account or delete everything in Settings.`,
            },
          ]),
    ],
  );
}

export function renderPlanCancelledEmail(input: { workspaceName: string; billingUrl: string; v2?: boolean; shopify?: boolean }): RenderedEmail {
  if (input.v2 || input.shopify) return renderOnFreeNowEmail(input);
  return render(
    'Your Convertlyft paid plan has ended',
    input.workspaceName,
    `${input.workspaceName} is back on Free. Tracking keeps running.`,
    [
      { kind: 'heading', text: 'Your paid plan has ended' },
      { kind: 'lead', text: `The paid subscription has ended, and ${input.workspaceName} is back on Free.` },
      {
        kind: 'lead',
        text: 'Tracking keeps running and your stored history is untouched.',
      },
      { kind: 'button', label: 'Choose a plan', href: input.billingUrl },
      { kind: 'note', text: 'If you did not mean to cancel, you can start a plan again from the billing page.' },
    ],
  );
}

/**
 * 0269 / spec §8.4c — the one notice before a quiet Free account is deleted:
 * a year (365 days) with no visit and no sign-in, thirty days to come back. Every
 * claim is one the sweep makes true (lifecycle-email-sweep.ts): a sign-in or a
 * visit before the date clears the deletion; paid and active accounts are
 * never deleted this way.
 */
export function renderQuietAccountEmail(input: { workspaceName: string; deleteOn: string; signInUrl: string }): RenderedEmail {
  return render(
    `Your Convertlyft account will be deleted on ${input.deleteOn} unless you come back`,
    input.workspaceName,
    `${input.workspaceName} has had no visits and no sign-in for a year.`,
    [
      { kind: 'heading', text: 'A quiet year' },
      {
        kind: 'lead',
        text:
          `${input.workspaceName} is on the free plan, nobody has signed in for a year, and the site has ` +
          `sent no visits in that time. We delete quiet free accounts: on ${input.deleteOn} this account, its ` +
          'sites and everything recorded for them are removed.',
      },
      {
        kind: 'lead',
        text:
          'To keep it, sign in once before then, or let your site send a visit. Either one cancels the ' +
          'deletion; nothing else is needed.',
      },
      { kind: 'button', label: 'Sign in to Convertlyft', href: input.signInUrl },
      { kind: 'note', text: 'Paid plans and active accounts are never deleted this way.' },
    ],
  );
}

export function renderPaymentFailedEmail(input: BillingEmailInput): RenderedEmail {
  const label = PLANS[input.plan].label;
  return render(
    'Your Convertlyft payment did not go through',
    input.workspaceName,
    `Stripe could not take the payment for ${input.workspaceName}'s ${label} plan.`,
    [
      { kind: 'heading', text: 'Your payment did not go through' },
      {
        // amber = a human gate: nothing is broken yet, and a person has to act.
        kind: 'finding',
        tone: 'leak',
        headline: `Stripe could not take the payment for the ${label} plan.`,
        detail: ['Update your card on the billing page. If the payment keeps failing, the plan ends and the workspace returns to Free.'],
      },
      { kind: 'button', label: 'Update your card', href: input.billingUrl },
      { kind: 'note', text: 'Tracking is not affected. Your site keeps being read whatever happens to the payment.' },
    ],
  );
}
