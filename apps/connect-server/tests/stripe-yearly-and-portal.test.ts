import { describe, expect, it } from 'vitest';
import { PLANS, PLAN_LIST } from '../../../packages/db/src/plans.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import {
  createCheckoutSession,
  createPortalSession,
  expectedAmountCents,
  readPurchase,
} from '../lib/stripe-client.ts';

/**
 * YEARLY BILLING AND THE BILLING PORTAL — what we ask Stripe for.
 *
 * The pricing page has sold "annual · 2 months free" since it was written, and
 * until now the checkout route hard-coded `interval=month`, so the sale could
 * not be honoured. §11.3: "Annual billing = 2 months free. Whole dollars." So a
 * year is ten months, read from the same table the monthly price comes from.
 *
 * The portal is the second half of "cancel anytime": invoices, the card and
 * cancelling live on Stripe's own page, opened for the customer id the first
 * completed Checkout handed back. Nothing here reaches the network — the
 * request we WOULD send is captured and read, the same rule as the client test.
 */

const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000' })!;
const WS = 'cd8ca513-6c40-4041-808c-9f5d3d1a398b';

function capture(answer: unknown = { id: 'cs_test_captured', url: 'https://checkout.example/x' }) {
  let body = '';
  let url = '';
  const fetchImpl = (async (target: string | URL | Request, init?: RequestInit) => {
    url = String(target);
    body = String(init?.body ?? '');
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, params: () => new URLSearchParams(body), url: () => url };
}

const request = (purchase: Parameters<typeof expectedAmountCents>[0]) => ({
  referralCode: null as string | null,
  purchase,
  workspaceId: WS,
  actorUserId: null,
  successUrl: 'https://app.example/app/#/billing?ws=x&checkout=done',
  cancelUrl: 'https://app.example/app/#/billing?ws=x&checkout=cancelled',
});

describe('§11.3: a year is ten months, on every paid tier', () => {
  it('prices every paid tier’s year at exactly 10× its month, and Free at 0', () => {
    for (const plan of PLAN_LIST) {
      expect(plan.priceUsdYearly, plan.id).toBe(plan.priceUsdMonthly * 10);
    }
    expect(PLANS.free.priceUsdYearly).toBe(0);
  });
});

describe('readPurchase — the interval is a word we sell, or the default', () => {
  it('defaults to a month when the body says nothing', () => {
    expect(readPurchase({ kind: 'plan', plan: 'pro' })).toEqual({
      kind: 'plan',
      plan: 'pro',
      interval: 'month',
      visits: null,
    });
  });
  it('accepts a year', () => {
    expect(readPurchase({ kind: 'plan', plan: 'pro', interval: 'year', visits: null })).toEqual({
      kind: 'plan',
      plan: 'pro',
      interval: 'year',
      visits: null,
    });
  });
  it('refuses any other interval rather than guessing', () => {
    expect(readPurchase({ kind: 'plan', plan: 'pro', interval: 'week' })).toBeNull();
    expect(readPurchase({ kind: 'plan', plan: 'pro', interval: 12 })).toBeNull();
  });
});

describe('expectedAmountCents — the yearly figure', () => {
  it('is the table’s yearly price in cents', () => {
    expect(expectedAmountCents({ kind: 'plan', plan: 'pro', interval: 'year', visits: null })).toBe(
      PLANS.pro.priceUsdYearly * 100,
    );
    expect(expectedAmountCents({ kind: 'plan', plan: 'pro', interval: 'month', visits: null })).toBe(
      PLANS.pro.priceUsdMonthly * 100,
    );
  });
});

describe('the yearly request we send Stripe', () => {
  it('asks for a YEARLY subscription at ten months’ price, and says so on the line', async () => {
    const cap = capture();
    const result = await createCheckoutSession(
      STRIPE,
      request({ kind: 'plan', plan: 'pro', interval: 'year', visits: null }),
      cap.fetchImpl,
    );
    expect(result.ok).toBe(true);
    const p = cap.params();
    expect(p.get('mode')).toBe('subscription');
    expect(p.get('line_items[0][price_data][recurring][interval]')).toBe('year');
    expect(p.get('line_items[0][price_data][unit_amount]')).toBe(String(PLANS.pro.priceUsdYearly * 100));
    expect(p.get('line_items[0][price_data][product_data][name]')).toMatch(/yearly/i);
    // The interval rides on the metadata too, so the webhook prices the
    // session against the same figure rather than assuming a month.
    expect(p.get('metadata[cvl_interval]')).toBe('year');
    expect(p.get('subscription_data[metadata][cvl_interval]')).toBe('year');
  });
  it('a monthly request still says month, on the line and in the metadata', async () => {
    const cap = capture();
    await createCheckoutSession(STRIPE, request({ kind: 'plan', plan: 'pro', interval: 'month', visits: null }), cap.fetchImpl);
    const p = cap.params();
    expect(p.get('line_items[0][price_data][recurring][interval]')).toBe('month');
    expect(p.get('metadata[cvl_interval]')).toBe('month');
    expect(p.get('line_items[0][price_data][product_data][name]')).not.toMatch(/yearly/i);
  });
});

describe('the portal session — Stripe’s page for invoices, the card and cancelling', () => {
  it('asks Stripe for a portal session on the customer, returning to the room', async () => {
    const cap = capture({ id: 'bps_test_1', url: 'https://billing.stripe.com/session/x' });
    const result = await createPortalSession(
      STRIPE,
      { customerId: 'cus_test_123', returnUrl: 'https://app.example/app/#/billing?ws=x' },
      cap.fetchImpl,
    );
    expect(result).toEqual({ ok: true, url: 'https://billing.stripe.com/session/x' });
    expect(cap.url()).toBe('https://api.stripe.com/v1/billing_portal/sessions');
    const p = cap.params();
    expect(p.get('customer')).toBe('cus_test_123');
    expect(p.get('return_url')).toBe('https://app.example/app/#/billing?ws=x');
  });
  it('reports Stripe’s refusal without the request, and a missing url as a refusal', async () => {
    const refused = (async () => new Response('{"error":{"message":"No such customer"}}', { status: 404 })) as unknown as typeof fetch;
    const r1 = await createPortalSession(STRIPE, { customerId: 'cus_x', returnUrl: 'https://a' }, refused);
    expect(r1.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.detail).toMatch(/404/);
      expect(r1.detail).not.toMatch(/sk_test/);
    }
    const r2 = await createPortalSession(STRIPE, { customerId: 'cus_x', returnUrl: 'https://a' }, capture({ id: 'bps' }).fetchImpl);
    expect(r2.ok).toBe(false);
  });
});
