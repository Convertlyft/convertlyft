import { afterEach, describe, expect, it } from 'vitest';
import { FREE_STEP, PRICING_WORDS, PRO_STEPS, TALK_TO_US } from '../../../packages/db/src/pricing-v2.ts';
import { planEntitlements } from '../../../packages/db/src/plans.ts';
import type { BillingSummary } from '../../../packages/db/src/credit-ledger.ts';
import { lineup, rawTier } from '../lib/billing-tiers-payload.ts';
import { expectedAmountCents } from '../lib/stripe-client.ts';
import { renderPlanCancelledEmail } from '../../../packages/db/src/billing-email-templates.ts';
// @ts-expect-error — plain ESM JavaScript: the /pricing page under PRICING_V2.
import { renderPricingV2Page } from '../../../staging/api/_lib/pricing-page-v2.mjs';

/**
 * Pricing v2 V7 (owner decisions 2026-10-16 Q7: same prices on every channel). ONE source —
 * packages/db/src/pricing-v2.ts — and every channel that names a price is held to it here:
 *   the website's /pricing (cards, ladder table, the slider's data; D27: no per-visit price),
 *   the billing room's plan list (billing-tiers-payload rawTier),
 *   Stripe checkout's charged amount (stripe-client expectedAmountCents), monthly and yearly.
 * Shopify App Pricing (V6) joins this test when it ships.
 */
const env = process.env as Record<string, string | undefined>;
const was = env.CVL_PRICING_V2;
afterEach(() => { if (was === undefined) delete env.CVL_PRICING_V2; else env.CVL_PRICING_V2 = was; });
const fmt = (n: number) => n.toLocaleString('en-US');

describe('pricing v2: every channel shows pricing-v2.ts\'s prices', () => {
  it('the website: every step\'s monthly and yearly price, and the slider data, are the module\'s; no per-visit price (D27)', () => {
    const html: string = renderPricingV2Page({ free: FREE_STEP, steps: PRO_STEPS, talkTo: TALK_TO_US, words: PRICING_WORDS });
    for (const s of PRO_STEPS) {
      expect(html, `${s.visits} monthly`).toContain(`<td>$${fmt(s.priceUsdMonthly)}</td>`);
      expect(html, `${s.visits} yearly`).toContain(`<td>$${fmt(s.priceUsdYearly)}</td>`);
      expect(s.priceUsdYearly).toBe(s.priceUsdMonthly * 10); // "2 months free"
    }
    const json = JSON.parse(html.match(/<script type="application\/json" id="v2-ladder">(.*?)<\/script>/s)![1]!);
    expect(json.steps.map((s: { visits: number; priceUsdMonthly: number }) => [s.visits, s.priceUsdMonthly]))
      .toEqual([FREE_STEP, ...PRO_STEPS].map((s) => [s.visits, s.priceUsdMonthly]));
    expect(html).not.toMatch(/¢|per visit/);
  });

  it('the billing room: Pro lists every step at the module\'s monthly and yearly price', () => {
    const summary = { plan: null, entitlements: null } as unknown as BillingSummary;
    const ctx = { paidPlansOpen: true, paymentConnected: true, fits: null };
    const pro = lineup(null, true).map((t) => rawTier(t, summary, ctx, true)).find((t) => t.key === 'pro')!;
    expect(pro.steps.map((s) => [s.visits, s.price.amount, s.price_yearly.amount]))
      .toEqual(PRO_STEPS.map((s) => [s.visits, s.priceUsdMonthly, s.priceUsdYearly]));
    expect(planEntitlements('free', null, true)!.priceUsdMonthly).toBe(0);
  });

  it('Stripe checkout charges the module\'s price for every step, monthly and yearly', () => {
    env.CVL_PRICING_V2 = '1';
    for (const s of PRO_STEPS) {
      expect(expectedAmountCents({ kind: 'plan', plan: 'pro', interval: 'month', visits: s.visits } as never), `${s.visits} month`).toBe(s.priceUsdMonthly * 100);
      expect(expectedAmountCents({ kind: 'plan', plan: 'pro', interval: 'year', visits: s.visits } as never), `${s.visits} year`).toBe(s.priceUsdYearly * 100);
    }
  });

  it('briefs and competitors (0368): the website, the billing room and the on-Free email print the module counts', () => {
    const html: string = renderPricingV2Page({ free: FREE_STEP, steps: PRO_STEPS, talkTo: TALK_TO_US, words: PRICING_WORDS });
    for (const s of [FREE_STEP, ...PRO_STEPS]) {
      const row = html.match(new RegExp(`<tr[^>]*><td>${fmt(s.visits)}</td>.*?</tr>`))![0];
      expect(row, `${s.visits} briefs`).toContain(`<td>${fmt(s.pagePlans)} ${PRICING_WORDS.aMonth}</td>`);
      expect(row, `${s.visits} competitors`).toContain(`<td>${fmt(s.competitorsWatched)} (${PRICING_WORDS.checkedMonthly})</td>`);
    }
    const summary = { plan: null, entitlements: null } as unknown as BillingSummary;
    const ctx = { paidPlansOpen: true, paymentConnected: true, fits: null };
    const pro = lineup(null, true).map((t) => rawTier(t, summary, ctx, true)).find((t) => t.key === 'pro')!;
    expect(pro.steps.map((s) => [s.page_plans, s.competitors_watched])).toEqual(PRO_STEPS.map((s) => [s.pagePlans, s.competitorsWatched]));
    const mail = JSON.stringify(renderPlanCancelledEmail({ workspaceName: 'w', billingUrl: 'https://x', v2: true })).replace(/<[^>]+>/g, '');
    expect(mail).toContain(`${PRICING_WORDS.pagePlans} ${fmt(FREE_STEP.pagePlans)}`);
    expect(mail).toContain(`${PRICING_WORDS.competitorsWatched} ${fmt(FREE_STEP.competitorsWatched)}`);
  });
});
