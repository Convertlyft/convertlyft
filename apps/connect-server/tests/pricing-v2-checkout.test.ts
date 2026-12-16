import { afterEach, describe, expect, it } from 'vitest';
import { expectedAmountCents, lineName, readStep } from '../lib/stripe-client.ts';
import { lineup, rawTier } from '../lib/billing-tiers-payload.ts';
import { planEntitlements } from '../../../packages/db/src/plans.ts';
import type { BillingSummary } from '../../../packages/db/src/credit-ledger.ts';

/**
 * Pricing v2 V1 (pricing-v2-build-plan.md): with CVL_PRICING_V2=1 the room sells Free + Pro by visit
 * step and checkout charges the pricing-v2.ts amount; with it off every reader is the v1 lineup.
 */
const was = process.env.CVL_PRICING_V2;
afterEach(() => {
  if (was === undefined) delete process.env.CVL_PRICING_V2;
  else process.env.CVL_PRICING_V2 = was;
});

const ctx = { paidPlansOpen: true, paymentConnected: true, fits: null };
const summaryOn = (plan: 'free' | 'pro' | 'scale' | null, visits: number | null = null) =>
  ({ plan, entitlements: plan === null ? null : planEntitlements(plan, visits) }) as unknown as BillingSummary;

describe('checkout, switch on', () => {
  it('Pro is bought by step: 25k is $29 a month, $290 a year; an unknown step is refused', () => {
    process.env.CVL_PRICING_V2 = '1';
    expect(readStep('pro', '25000')).toBe(25_000);
    expect(readStep('pro', undefined)).toBe(10_000);
    expect(readStep('pro', '30000')).toBeUndefined();
    expect(expectedAmountCents({ kind: 'plan', plan: 'pro', interval: 'month', visits: 25_000 })).toBe(2_900);
    expect(expectedAmountCents({ kind: 'plan', plan: 'pro', interval: 'year', visits: 25_000 })).toBe(29_000);
    // The v1 book is not what v2 Pro is charged from.
    const book = { version: 1, plans: [] } as never;
    expect(expectedAmountCents({ kind: 'plan', plan: 'pro', interval: 'month', visits: 500_000 }, book)).toBe(34_900);
    expect(lineName({ kind: 'plan', plan: 'pro', interval: 'year', visits: 25_000 })).toBe('Convertlyft Pro — 25,000 visits a month (yearly)');
  });
});

describe('checkout, switch off', () => {
  it('Pro has no step and is $39, as before', () => {
    delete process.env.CVL_PRICING_V2;
    expect(readStep('pro', '25000')).toBeNull();
    expect(expectedAmountCents({ kind: 'plan', plan: 'pro', interval: 'month', visits: null })).toBe(3_900);
  });
});

describe('the lineup', () => {
  it('on: Free and Pro with its six steps; a Scale account keeps its card, not for sale', () => {
    const tiers = lineup('scale', true).map((t) => rawTier(t, summaryOn('scale', 25_000), ctx, true));
    expect(tiers.map((t) => [t.key, t.purchasable])).toEqual([['free', false], ['pro', true], ['scale', false]]);
    expect(tiers[1]!.steps.map((s) => [s.visits, s.price.amount])).toEqual([
      [10_000, 15], [25_000, 29], [50_000, 49], [100_000, 89], [250_000, 199], [500_000, 349],
    ]);
    expect(tiers[2]!.steps).toEqual([]);
  });
  it('on: a Pro account reads its own step', () => {
    process.env.CVL_PRICING_V2 = '1';
    const pro = rawTier(planEntitlements('pro', null)!, summaryOn('pro', 100_000), ctx, true);
    expect([pro.current, pro.visits_per_month, pro.price.amount]).toEqual([true, 100_000, 89]);
  });
  it('off: Free, Pro, Scale; only Scale has steps', () => {
    const tiers = lineup(null, false).map((t) => rawTier(t, summaryOn(null), ctx, false));
    expect(tiers.map((t) => [t.key, t.steps.length > 0])).toEqual([['free', false], ['pro', false], ['scale', true]]);
  });
});

describe('the billing payload under v2', () => {
  it('no credit figure leaves the server; the allowances take their place', async () => {
    const { v2Billing } = await import('../lib/billing-tiers-payload.ts');
    const tiers = lineup(null, true).map((t) => rawTier(t, summaryOn(null), ctx, true));
    const out = v2Billing({ plan: { key: 'pro', credits_per_month: 40_000 }, tiers, credits: { balance: 1 }, pack: {}, prices: [{}] }, null);
    expect(JSON.stringify({ ...out, allowances: undefined })).not.toMatch(/"credits_per_month":\d/);
    expect([out.credits, out.pack, out.prices]).toEqual([null, null, []]);
    expect('auto_topup' in out).toBe(false);
    expect(out.tiers[1]!.steps[1]).toMatchObject({ visits: 25_000, keywords_tracked: 150, page_plans: 30, competitors_watched: 15 });
    expect(out.tiers[1]!.steps[1]).not.toHaveProperty('fix_drafts'); // owner 2026-10-17: never shown
  });
});
