import { describe, expect, it } from 'vitest';
import { PLANS, TOPUP_CREDITS_PER_PACK, TOPUP_USD_PER_PACK } from '../../../packages/db/src/plans.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import {
  MAX_PACKS,
  STRIPE_API_VERSION,
  createCheckoutSession,
  createPortalSession,
  expectedAmountCents,
  readPurchase,
  stripeCall,
} from '../lib/stripe-client.ts';

/**
 * WHAT WE ASK STRIPE TO CHARGE — and that it is §11.3's number and no other.
 *
 * NOTHING HERE REACHES THE NETWORK. `createCheckoutSession` takes its `fetch`,
 * so the request it WOULD have sent is captured and read. That is the only way
 * to assert the amount: the interesting property is what we asked for, not what
 * Stripe answered, and a live call would prove the second while hiding the
 * first. A real session WAS created against the owner's test key on 2026-08-27
 * and its evidence is in `docs/BUILD-PROGRESS.md`; this file is the part that
 * runs on every commit.
 *
 * THE FIGURES ARE READ FROM `PLANS`, NOT TYPED. §11.3 says "one vocabulary,
 * verbatim on every surface" and `packages/db/tests/plans.test.ts` pins that
 * table to the document — so asserting `PLANS.pro.priceUsdMonthly * 100`
 * here is asserting §11.3 by transitivity, while typing `4900` would be a
 * fourth copy of a number that has already drifted once in this product's life.
 */

const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000' })!;
const WS = 'cd8ca513-6c40-4041-808c-9f5d3d1a398b';

/** Captures the request instead of sending it, and hands back the params. */
function capture(): { fetchImpl: typeof fetch; params: () => URLSearchParams; headers: () => Headers } {
  let body = '';
  let headers = new Headers();
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    body = String(init?.body ?? '');
    headers = new Headers((init?.headers ?? {}) as Record<string, string>);
    return new Response(JSON.stringify({ id: 'cs_test_captured', url: 'https://checkout.example/x' }), {
      status: 200,
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, params: () => new URLSearchParams(body), headers: () => headers };
}

const request = (purchase: Parameters<typeof expectedAmountCents>[0]) => ({
  referralCode: null as string | null,
  purchase,
  workspaceId: WS,
  actorUserId: null,
  successUrl: 'https://app.example/app/billing?ws=x&checkout=done',
  cancelUrl: 'https://app.example/app/billing?ws=x&checkout=cancelled',
});

describe('readPurchase — a caller names a tier or a number of packs, never a price', () => {
  it('accepts each PAID tier sold — Scale at its base step when the body names none', () => {
    expect(readPurchase({ kind: 'plan', plan: 'pro' })).toEqual({ kind: 'plan', plan: 'pro', interval: 'month', visits: null });
    expect(readPurchase({ kind: 'plan', plan: 'scale' })).toEqual({ kind: 'plan', plan: 'scale', interval: 'month', visits: 25_000 });
  });

  it('accepts a Scale step from the ladder, and refuses a value that is not one — never rounded', () => {
    expect(readPurchase({ kind: 'plan', plan: 'scale', visits: 100_000, interval: 'year' })).toEqual({ kind: 'plan', plan: 'scale', interval: 'year', visits: 100_000 });
    expect(readPurchase({ kind: 'plan', plan: 'scale', visits: 70_000 })).toBeNull();
    expect(readPurchase({ kind: 'plan', plan: 'scale', visits: 'fifty' })).toBeNull();
    // A numeric string is read as its number (Stripe hands metadata back as strings).
    expect(readPurchase({ kind: 'plan', plan: 'scale', visits: '50000' })).toEqual({ kind: 'plan', plan: 'scale', interval: 'month', visits: 50_000 });
    // A step on a tier that has none is ignored, not an error.
    expect(readPurchase({ kind: 'plan', plan: 'pro', visits: 100_000 })).toEqual({ kind: 'plan', plan: 'pro', interval: 'month', visits: null });
  });

  it('REFUSES Free — a $0 checkout that grants a tier is a paywall with the gate open', () => {
    expect(readPurchase({ kind: 'plan', plan: 'free' })).toBeNull();
  });

  it('refuses a tier this product does not sell, the legacy tiers included (0268)', () => {
    expect(readPurchase({ kind: 'plan', plan: 'enterprise' })).toBeNull();
    for (const legacy of ['starter', 'growth', 'business', 'agency']) expect(readPurchase({ kind: 'plan', plan: legacy }), legacy).toBeNull();
    expect(readPurchase({ kind: 'plan' })).toBeNull();
  });

  it('accepts whole packs from one to the ceiling, and refuses either side of it', () => {
    expect(readPurchase({ kind: 'topup', packs: 1 })).toEqual({ kind: 'topup', packs: 1 });
    expect(readPurchase({ kind: 'topup', packs: MAX_PACKS })).toEqual({
      kind: 'topup',
      packs: MAX_PACKS,
    });
    expect(readPurchase({ kind: 'topup', packs: 0 })).toBeNull();
    expect(readPurchase({ kind: 'topup', packs: -3 })).toBeNull();
    expect(readPurchase({ kind: 'topup', packs: MAX_PACKS + 1 })).toBeNull();
    expect(readPurchase({ kind: 'topup', packs: 1.5 })).toBeNull();
  });

  it('refuses a body that names a price', () => {
    // There is no field for one, and this is the assertion that says so: an
    // amount on the wire is simply not read.
    expect(readPurchase({ kind: 'plan', plan: 'pro', amount: 1 })).toEqual({
      kind: 'plan',
      plan: 'pro',
      interval: 'month',
      visits: null,
    });
    expect(readPurchase({ amount_total: 100 })).toBeNull();
    expect(readPurchase(null)).toBeNull();
  });
});

describe('expectedAmountCents — §11.3 and §9, in cents', () => {
  it('prices every paid tier at the table’s own figure, and a Scale step at the ladder’s', () => {
    expect(expectedAmountCents({ kind: 'plan', plan: 'pro', interval: 'month', visits: null })).toBe(PLANS.pro.priceUsdMonthly * 100);
    expect(expectedAmountCents({ kind: 'plan', plan: 'scale', interval: 'month', visits: 25_000 })).toBe(PLANS.scale.priceUsdMonthly * 100);
    expect(expectedAmountCents({ kind: 'plan', plan: 'scale', interval: 'year', visits: 100_000 })).toBe(3_290 * 100);
  });

  it('prices a pack at the spec’s $10, and N packs at N times it', () => {
    expect(expectedAmountCents({ kind: 'topup', packs: 1 })).toBe(TOPUP_USD_PER_PACK * 100);
    expect(expectedAmountCents({ kind: 'topup', packs: 4 })).toBe(4 * TOPUP_USD_PER_PACK * 100);
  });
});

describe('the request we send Stripe', () => {
  it('asks for a monthly SUBSCRIPTION at the tier’s price, with the workspace on it', async () => {
    const cap = capture();
    const result = await createCheckoutSession(
      STRIPE,
      request({ kind: 'plan', plan: 'pro', interval: 'month', visits: null }),
      cap.fetchImpl,
    );
    expect(result).toEqual({ ok: true, id: 'cs_test_captured', url: 'https://checkout.example/x' });

    const p = cap.params();
    expect(p.get('mode')).toBe('subscription');
    expect(p.get('line_items[0][price_data][unit_amount]')).toBe(
      String(PLANS.pro.priceUsdMonthly * 100),
    );
    expect(p.get('line_items[0][price_data][currency]')).toBe('usd');
    expect(p.get('line_items[0][price_data][recurring][interval]')).toBe('month');
    expect(p.get('line_items[0][quantity]')).toBe('1');
    expect(p.get('client_reference_id')).toBe(WS);
    expect(p.get('metadata[workspace_id]')).toBe(WS);
    expect(p.get('metadata[cvl_kind]')).toBe('plan');
    expect(p.get('metadata[cvl_plan]')).toBe('pro');
    // ON THE SUBSCRIPTION TOO. Without this the second month's renewal invoice
    // carries nothing that names whose credits to grant.
    expect(p.get('subscription_data[metadata][workspace_id]')).toBe(WS);
    // A subscription's charges map through the customer; only one-offs carry it on the intent.
    expect(p.has('payment_intent_data[metadata][workspace_id]')).toBe(false);
    expect(p.has('metadata[cvl_visits]')).toBe(false);
  });

  it('a Scale step is priced from the ladder, named on the line, and rides on the metadata', async () => {
    const cap = capture();
    await createCheckoutSession(STRIPE, request({ kind: 'plan', plan: 'scale', interval: 'year', visits: 250_000 }), cap.fetchImpl);
    const p = cap.params();
    expect(p.get('line_items[0][price_data][unit_amount]')).toBe(String(6_990 * 100));
    expect(p.get('line_items[0][price_data][product_data][name]')).toBe('Convertlyft Scale — 250,000 visits a month (yearly)');
    expect(p.get('metadata[cvl_visits]')).toBe('250000');
    expect(p.get('subscription_data[metadata][cvl_visits]')).toBe('250000');
  });

  it('asks for a ONE-OFF payment for packs — a top-up must never renew', async () => {
    const cap = capture();
    await createCheckoutSession(STRIPE, request({ kind: 'topup', packs: 3 }), cap.fetchImpl);
    const p = cap.params();
    expect(p.get('mode')).toBe('payment');
    // Priced per pack and multiplied by quantity, so the receipt shows what was
    // bought rather than a total to be re-derived.
    expect(p.get('line_items[0][price_data][unit_amount]')).toBe(String(TOPUP_USD_PER_PACK * 100));
    expect(p.get('line_items[0][quantity]')).toBe('3');
    expect(p.get('metadata[cvl_packs]')).toBe('3');
    expect(p.has('line_items[0][price_data][recurring][interval]')).toBe(false);
    expect(p.has('subscription_data[metadata][workspace_id]')).toBe(false);
    // R13 A (admin A5): a refund or dispute on this top-up's charge must name the workspace.
    expect(p.get('payment_intent_data[metadata][workspace_id]')).toBe(WS);
    expect(p.get('payment_intent_data[metadata][cvl_kind]')).toBe('topup');
    expect(p.get('payment_intent_data[metadata][cvl_packs]')).toBe('3');
    // Spec §5.4: the pack's card is kept for the auto top-up executor, on a customer of its own.
    expect(p.get('customer_creation')).toBe('always');
    expect(p.get('payment_intent_data[setup_future_usage]')).toBe('off_session');
  });

  /**
   * Q43 (owner, 2026-10-14): a pack is a one-off, so Stripe makes no invoice for
   * it unless asked. `invoice_creation` asks, and the buyer is emailed a numbered
   * invoice PDF. The invoice names the workspace, the billing account and the
   * packs, so a person reading it in the dashboard can tell whose it is.
   */
  it('a pack asks Stripe for a post-purchase INVOICE naming the workspace, the account and the packs (Q43)', async () => {
    const cap = capture();
    const acct = 'db1e23e1-4b97-4ba5-88cc-021b0b49c09e';
    await createCheckoutSession(STRIPE, { ...request({ kind: 'topup', packs: 3 }), actorUserId: 'u_1', billingAccountId: acct }, cap.fetchImpl);
    const p = cap.params();
    expect(p.get('invoice_creation[enabled]')).toBe('true');
    expect(p.get('invoice_creation[invoice_data][description]')).toBe(`Convertlyft credits — 3 packs (${(3 * TOPUP_CREDITS_PER_PACK).toLocaleString('en-US')} credits)`);
    expect(p.get('invoice_creation[invoice_data][metadata][workspace_id]')).toBe(WS);
    expect(p.get('invoice_creation[invoice_data][metadata][cvl_billing_account]')).toBe(acct);
    expect(p.get('invoice_creation[invoice_data][metadata][cvl_kind]')).toBe('topup');
    expect(p.get('invoice_creation[invoice_data][metadata][cvl_packs]')).toBe('3');
    expect(p.get('invoice_creation[invoice_data][metadata][cvl_actor]')).toBe('u_1');
    // No footer: there is no approved invoice footer copy to put there.
    expect(p.has('invoice_creation[invoice_data][footer]')).toBe(false);
  });

  it('one pack is named in the singular, and no account is invented when none is given', async () => {
    const cap = capture();
    await createCheckoutSession(STRIPE, request({ kind: 'topup', packs: 1 }), cap.fetchImpl);
    const p = cap.params();
    expect(p.get('invoice_creation[invoice_data][description]')).toBe(`Convertlyft credits — 1 pack (${TOPUP_CREDITS_PER_PACK.toLocaleString('en-US')} credits)`);
    expect(p.has('invoice_creation[invoice_data][metadata][cvl_billing_account]')).toBe(false);
  });

  it('a plan asks for no invoice_creation — a subscription invoices itself, and Stripe refuses the field outside payment mode', async () => {
    const cap = capture();
    await createCheckoutSession(STRIPE, request({ kind: 'plan', plan: 'pro', interval: 'month', visits: null }), cap.fetchImpl);
    expect([...cap.params().keys()].some((k) => k.startsWith('invoice_creation'))).toBe(false);
  });

  it('a plan keeps Stripe’s own saving of the card: no off-session flag on a subscription', async () => {
    const cap = capture();
    await createCheckoutSession(STRIPE, request({ kind: 'plan', plan: 'pro', interval: 'month', visits: null }), cap.fetchImpl);
    expect(cap.params().has('payment_intent_data[setup_future_usage]')).toBe(false);
    expect(cap.params().has('customer_creation')).toBe(false);
  });

  /**
   * ONE STRIPE CUSTOMER PER BILLING ACCOUNT. Walked 2026-10-14 in TEST mode: a Scale
   * subscriber bought one pack, Checkout made a SECOND customer, the webhook stored
   * it over the first, and the room then said "Stripe has no active subscription for
   * this site" to a paying customer — downgrade, cancel, the portal and the dunning
   * card door all read the wrong customer, and "Choose a plan" would open a second
   * subscription. With a customer on file, every Checkout names it.
   */
  it('a customer on file is named on every Checkout, plan or pack, and none is created', async () => {
    for (const purchase of [{ kind: 'topup', packs: 1 }, { kind: 'plan', plan: 'pro', interval: 'month', visits: null }] as const) {
      const cap = capture();
      await createCheckoutSession(STRIPE, { ...request(purchase), customerId: 'cus_onfile', customerEmail: 'owner@example.com' }, cap.fetchImpl);
      const p = cap.params();
      expect(p.get('customer')).toBe('cus_onfile');
      expect(p.has('customer_creation')).toBe(false);
      expect(p.has('customer_email')).toBe(false);
    }
  });

  it('a pack on a customer on file still keeps its card for the auto top-up', async () => {
    const cap = capture();
    await createCheckoutSession(STRIPE, { ...request({ kind: 'topup', packs: 1 }), customerId: 'cus_onfile' }, cap.fetchImpl);
    expect(cap.params().get('payment_intent_data[setup_future_usage]')).toBe('off_session');
  });

  it('with no customer on file, the signed-in email is filled in for the buyer', async () => {
    for (const purchase of [{ kind: 'topup', packs: 1 }, { kind: 'plan', plan: 'pro', interval: 'month', visits: null }] as const) {
      const cap = capture();
      await createCheckoutSession(STRIPE, { ...request(purchase), customerId: null, customerEmail: 'owner@example.com' }, cap.fetchImpl);
      expect(cap.params().get('customer_email')).toBe('owner@example.com');
      expect(cap.params().has('customer')).toBe(false);
    }
  });

  it('a blank email is not sent', async () => {
    const cap = capture();
    await createCheckoutSession(STRIPE, { ...request({ kind: 'topup', packs: 1 }), customerEmail: ' ' }, cap.fetchImpl);
    expect(cap.params().has('customer_email')).toBe(false);
  });

  it('sends the key as a bearer token and the body as a form', async () => {
    const cap = capture();
    await createCheckoutSession(STRIPE, request({ kind: 'topup', packs: 1 }), cap.fetchImpl);
    expect(cap.headers().get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(cap.headers().get('authorization')).toBe(`Bearer ${STRIPE.secretKey}`);
  });

  it('pins the API version on every call, so the live account answers in the shapes the sandbox was probed with', async () => {
    // The sandbox account defaults to 2026-08-26.dahlia (every shape the webhook and the
    // schedule read was probed there); the live account's default is older. Unpinned,
    // the same code would read different payloads the day the keys change.
    const calls = [
      (f: typeof fetch) => createCheckoutSession(STRIPE, request({ kind: 'topup', packs: 1 }), f),
      (f: typeof fetch) => createPortalSession(STRIPE, { customerId: 'cus_x', returnUrl: 'https://convertlyft.example/app' }, f),
      (f: typeof fetch) => stripeCall(STRIPE, '/subscriptions/sub_x', { method: 'GET' }, f),
    ];
    for (const call of calls) {
      const cap = capture();
      await call(cap.fetchImpl);
      expect(cap.headers().get('stripe-version')).toBe(STRIPE_API_VERSION);
    }
    expect(STRIPE_API_VERSION).toBe('2026-08-26.dahlia');
  });

  it('carries the actor when there is one, and omits it rather than inventing one', async () => {
    const actor = 'db1e23e1-4b97-4ba5-88cc-021b0b49c09e';
    const withActor = capture();
    await createCheckoutSession(
      STRIPE,
      { ...request({ kind: 'topup', packs: 1 }), actorUserId: actor },
      withActor.fetchImpl,
    );
    expect(withActor.params().get('metadata[cvl_actor]')).toBe(actor);

    const without = capture();
    await createCheckoutSession(STRIPE, request({ kind: 'topup', packs: 1 }), without.fetchImpl);
    expect(without.params().has('metadata[cvl_actor]')).toBe(false);
  });
});

describe('when Stripe refuses', () => {
  it('reports the status and Stripe’s own message, and NEVER the request', async () => {
    const fetchImpl = (async () =>
      new Response('{"error":{"message":"No such price"}}', { status: 400 })) as unknown as typeof fetch;
    const result = await createCheckoutSession(
      STRIPE,
      request({ kind: 'plan', plan: 'pro', interval: 'month', visits: null }),
      fetchImpl,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('stripe_refused');
      expect(result.detail).toContain('400');
      expect(result.detail).toContain('No such price');
      // The request body carried the bearer token. Echoing it back would
      // publish the key to every log this refusal reaches.
      expect(result.detail).not.toContain(STRIPE.secretKey);
    }
  });

  it('reports a refusal rather than throwing when the call itself fails', async () => {
    const fetchImpl = (async () => {
      throw new Error('socket hang up');
    }) as unknown as typeof fetch;
    const result = await createCheckoutSession(
      STRIPE,
      request({ kind: 'topup', packs: 1 }),
      fetchImpl,
    );
    expect(result.ok).toBe(false);
  });

  it('refuses an answer with no url rather than sending a browser nowhere', async () => {
    const fetchImpl = (async () =>
      new Response('{"id":"cs_test_x"}', { status: 200 })) as unknown as typeof fetch;
    const result = await createCheckoutSession(
      STRIPE,
      request({ kind: 'topup', packs: 1 }),
      fetchImpl,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('no_url');
  });
});
