import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { PLANS } from '../../../packages/db/src/plans.ts';
import { setWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import { grantMonthlyCredits } from '../../../packages/db/src/credit-ledger.ts';
import { createPromo, readPromoInput } from '../../../packages/db/src/promo-admin.ts';
import { reserveCheckoutDiscount } from '../../../packages/db/src/promo.ts';
import { startReverseTrial } from '../../../packages/db/src/plan-overrides.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { handleStripeWebhook, readCompletedSession, signStripePayload } from '../lib/stripe-webhook.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Admin A3, customer side (decisions §6.2; Q5, R6): one validator behind the
 * Billing room's "Redeem code", checkout pre-validation and the checkout
 * itself; a discount reserved by us and attached as the session's coupon, never
 * Stripe's open promo box; and the webhook pricing a discounted session as
 * AMOUNT MINUS DISCOUNT (before 0255 it granted nothing on any discount).
 */

const ADMIN = '33333333-3333-4333-8333-333333333333';
const WHSEC = 'whsec_localonly_0000000000000000';
const STRIPE_ENV = { ...AUTHZ_ENV, CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: WHSEC };
const STRIPE = stripeEnv(STRIPE_ENV);

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let acct: string;
let owner: Principal;
let member: Principal;
let closed: { server: Server; base: string };
let open: { server: Server; base: string };
let stripeCalls: Array<{ path: string; body: URLSearchParams }> = [];

const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(url)).pathname.replace('/v1', '');
  stripeCalls.push({ path, body: new URLSearchParams(String(init?.body ?? '')) });
  if (path === '/coupons') return new Response(JSON.stringify({ id: 'x' }), { status: 200 });
  if (path === '/checkout/sessions') return new Response(JSON.stringify({ id: 'cs_test_promo', url: 'https://checkout.stripe.com/c/x' }), { status: 200 });
  return new Response('{}', { status: 500 });
}) as unknown as typeof fetch;

async function serve(paidPlansOpen: boolean) {
  const server = createConnectServer({ env: STRIPE_ENV, store: driver, fetchImpl, paidPlansOpen });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const post = (at: { base: string }, path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${at.base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

async function promo(body: Record<string, unknown>) {
  const read = readPromoInput(body);
  if (!read.ok) throw new Error(read.error);
  const made = await createPromo(driver, read.input, ADMIN);
  if (!made.ok) throw new Error(made.reason);
  return made.promo;
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('shop', 'https://shop.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await setWorkspacePlan(driver, ws, 'free');
  await grantMonthlyCredits(driver, ws, new Date().toISOString().slice(0, 7));
  acct = (await driver.query<{ a: string }>('SELECT billing_account_id::text AS a FROM workspaces WHERE id = $1', [ws]))[0]!.a;
  closed = await serve(false);
  open = await serve(true);
});
afterAll(async () => {
  await new Promise((r) => closed.server.close(r));
  await new Promise((r) => open.server.close(r));
  await db.close();
});
beforeEach(() => {
  stripeCalls = [];
});

describe('POST /connect/billing/promo — the Billing room door', () => {
  it('is owner-only, before anything is read', async () => {
    const p = await promo({ kind: 'discount', percent_off: 15, duration: 'once' });
    expect((await post(closed, '/connect/billing/promo', { ws, code: p.code }, as(member))).status).toBe(403);
    expect((await post(closed, '/connect/billing/promo', { ws, code: p.code }, anonymous)).status).toBe(401);
  });

  // guard: CVL-448 (a) — credit promo codes are retired: the old "checks, then applies a credits code once" case is
  // replaced. An existing credits code answers offer_ended and grants nothing; one redeemed before stays listed,
  // with no credit figure on the wire.
  it('an existing credits code says the offer ended and grants nothing; an old redemption stays listed, figure-free', async () => {
    const [made] = await driver.query<{ id: string; code: string }>(
      `INSERT INTO promo_codes (code, vanity, kind, credits, created_by) VALUES ('OLDC-REDT-CODE-AAAA', false, 'credits', 700, $1) RETURNING id::text, code`, [ADMIN]);
    const check = await post(closed, '/connect/billing/promo', { ws, code: made!.code.toLowerCase() }, as(owner));
    expect(check.status).toBe(409);
    expect(await check.json()).toEqual({ error: 'offer_ended' });
    const applied = await post(closed, '/connect/billing/promo', { ws, code: made!.code, apply: true }, as(owner));
    expect(applied.status).toBe(409);
    expect(await applied.json()).toEqual({ error: 'offer_ended' });
    expect(await driver.query(`SELECT 1 FROM credit_ledger WHERE billing_account_id = $1 AND entry_type = 'promo'`, [acct])).toHaveLength(0);
    // One redeemed before the retirement keeps its row; the owner's list shows it without a credit figure.
    const [old] = await driver.query<{ id: string; code: string }>(
      `INSERT INTO promo_codes (code, vanity, kind, credits, created_by, redeemed_count) VALUES ('OLDC-USED-CODE-BBBB', false, 'credits', 500, $1, 1) RETURNING id::text, code`, [ADMIN]);
    await driver.exec(`INSERT INTO promo_redemptions (promo_id, billing_account_id, status, via, redeemed_at) VALUES ($1, $2, 'redeemed', 'billing', now())`, [old!.id, acct]);
    const list = (await (await fetch(`${closed.base}/connect/billing/promos?ws=${ws}`, { headers: as(owner) })).json()) as { promotions: Array<Record<string, unknown>> };
    expect(list.promotions.find((x) => x.code === old!.code)).toMatchObject({ kind: 'credits', status: 'redeemed', credits: null });
    expect(JSON.stringify(list)).not.toMatch(/"credits":\s*\d/);
  });

  it('says why a code does not work: unknown 404, expired 409', async () => {
    expect((await post(closed, '/connect/billing/promo', { ws, code: 'ABCD-ABCD-ABCD-ABCD' }, as(owner))).status).toBe(404);
    const p = await promo({ kind: 'discount', percent_off: 5, duration: 'once', expires_on: '2099-01-01' });
    await driver.exec(`UPDATE promo_codes SET expires_at = now() - interval '1 day' WHERE id = $1`, [p.id]);
    const res = await post(closed, '/connect/billing/promo', { ws, code: p.code }, as(owner));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'expired' });
  });

  it('a discount code is valid but applies at checkout, not in Billing', async () => {
    const p = await promo({ kind: 'discount', percent_off: 25, duration: 'once' });
    const check = await post(closed, '/connect/billing/promo', { ws, code: p.code }, as(owner));
    expect(await check.json()).toMatchObject({ ok: true, offer: { kind: 'discount', percent_off: 25 }, paid_plans_open: false });
    const apply = await post(closed, '/connect/billing/promo', { ws, code: p.code, apply: true }, as(owner));
    expect(await apply.json()).toEqual({ error: 'discount_at_checkout' });
  });

  it('checkout pre-validation names the new total from our price and our percentage', async () => {
    const p = await promo({ kind: 'discount', percent_off: 20, duration: 'once' });
    const res = await post(closed, '/connect/billing/promo', { ws, code: p.code, plan: 'pro', interval: 'month' }, as(owner));
    // 0268: only the lineup is sold (Free / Pro / Scale); a legacy tier is refused at checkout.
    const price = PLANS.pro.priceUsdMonthly * 100;
    expect(await res.json()).toMatchObject({ ok: true, price_cents: price, discount_cents: price / 5, total_cents: price - price / 5 });
  });
});

describe('POST /connect/billing/checkout {promo}', () => {
  it('while paid plans are closed: 409 before any reservation or Stripe call', async () => {
    const p = await promo({ kind: 'discount', percent_off: 20, duration: 'once' });
    const res = await post(closed, '/connect/billing/checkout', { ws, kind: 'plan', plan: 'pro', promo: p.code }, as(owner));
    expect(await res.json()).toEqual({ error: 'paid_plans_not_open' });
    expect(stripeCalls).toHaveLength(0);
    expect(await driver.query('SELECT 1 FROM promo_redemptions WHERE promo_id = $1', [p.id])).toHaveLength(0);
  });

  it('once open: reserves, makes the ONE coupon, attaches discounts[0][coupon], never the open promo box', async () => {
    const p = await promo({ kind: 'discount', percent_off: 100, duration: 'forever', max_redemptions: 5 });
    const res = await post(open, '/connect/billing/checkout', { ws, kind: 'plan', plan: 'pro', price_version: 1, promo: p.code }, as(owner));
    expect(res.status).toBe(200);
    const coupon = stripeCalls.find((c) => c.path === '/coupons')!;
    expect(coupon.body.get('id')).toBe(`cvl_promo_${p.id}`);
    expect(coupon.body.get('percent_off')).toBe('100');
    const session = stripeCalls.find((c) => c.path === '/checkout/sessions')!.body;
    expect(session.get('discounts[0][coupon]')).toBe(`cvl_promo_${p.id}`);
    expect(session.has('allow_promotion_codes')).toBe(false);
    expect(session.get('payment_method_collection')).toBe('if_required');
    expect(Number(session.get('expires_at'))).toBeGreaterThan(Date.now() / 1000 + 3000);
    const [r] = await driver.query<{ status: string; stripe_session_id: string }>('SELECT status, stripe_session_id FROM promo_redemptions WHERE promo_id = $1', [p.id]);
    expect(r).toEqual({ status: 'pending', stripe_session_id: 'cs_test_promo' });
    expect(session.get('metadata[cvl_promo_redemption]')).toBeTruthy();
    // A4 (R7 A): the version and the promo ride on the session and the subscription.
    expect(session.get('metadata[cvl_price_version]')).toBe('1');
    expect(session.get('subscription_data[metadata][cvl_price_version]')).toBe('1');
    expect(session.get('metadata[cvl_promo_id]')).toBe(p.id);
  });

  it('a pack cannot take a discount code (no pack is sold at all now)', async () => {
    const p = await promo({ kind: 'discount', percent_off: 10, duration: 'once' });
    const res = await post(open, '/connect/billing/checkout', { ws, kind: 'topup', packs: 1, price_version: 1, promo: p.code }, as(owner));
    // guard: CVL-448 (a) — packs are never sold now (switch or not), so the pack is refused before its promo is read.
    expect(await res.json()).toEqual({ error: 'packs_not_sold' });
    expect(stripeCalls).toEqual([]);
  });
});

describe('the webhook prices a discounted session as amount minus discount', () => {
  // 0268: the tier bought must be one sold; Pro stands in for the old Starter.
  const price = PLANS.pro.priceUsdMonthly * 100;
  const session = (over: Record<string, unknown>) => ({
    id: 'cs_test_d', object: 'checkout.session', mode: 'subscription', payment_status: 'paid', currency: 'usd',
    amount_subtotal: price, amount_total: price, total_details: { amount_discount: 0 },
    metadata: { workspace_id: ws, cvl_kind: 'plan', cvl_plan: 'pro', cvl_interval: 'month' }, ...over,
  });

  it('readCompletedSession: exact without a discount; a discount needs a matching reservation', () => {
    expect(readCompletedSession(session({})).ok).toBe(true);
    const off = price / 2;
    const discounted = session({ amount_total: price - off, total_details: { amount_discount: off }, discounts: [{ coupon: 'c1' }] });
    expect(readCompletedSession(discounted).ok).toBe(false);
    expect(readCompletedSession(discounted, { percentOff: 50, couponId: 'c1' }).ok).toBe(true);
    expect(readCompletedSession(discounted, { percentOff: 40, couponId: 'c1' }).ok).toBe(false);
    expect(readCompletedSession(discounted, { percentOff: 50, couponId: 'other' }).ok).toBe(false);
  });

  it('applies the plan and marks the reservation redeemed, once', async () => {
    const p = await promo({ kind: 'discount', percent_off: 50, duration: 'once' });
    await driver.exec('UPDATE promo_codes SET stripe_coupon_id = $2 WHERE id = $1', [p.id, `cvl_promo_${p.id}`]);
    await driver.exec(`DELETE FROM promo_redemptions WHERE billing_account_id = $1 AND status = 'pending'`, [acct]);
    const held = await reserveCheckoutDiscount(driver, { code: p.code, billingAccountId: acct, actorUserId: owner.userId });
    if (!held.ok) throw new Error(held.reason);
    const off = price / 2;
    const raw = JSON.stringify({
      id: 'evt_promo_1', type: 'checkout.session.completed', livemode: false, created: Math.floor(Date.now() / 1000),
      data: { object: session({
        amount_total: price - off, total_details: { amount_discount: off }, discounts: [{ coupon: `cvl_promo_${p.id}` }],
        metadata: { workspace_id: ws, cvl_kind: 'plan', cvl_plan: 'pro', cvl_interval: 'month', cvl_promo_redemption: held.redemptionId },
      }) },
    });
    const now = new Date();
    const out = await handleStripeWebhook({ store: driver, stripe: STRIPE, raw, signature: signStripePayload(raw, WHSEC, now.getTime()), now });
    expect(out).toMatchObject({ status: 200, body: { ok: true, applied: 'plan' } });
    const [r] = await driver.query<{ status: string }>('SELECT status FROM promo_redemptions WHERE id = $1', [held.redemptionId]);
    expect(r!.status).toBe('redeemed');
    expect((await driver.query<{ plan: string }>('SELECT plan FROM billing_accounts WHERE id = $1', [acct]))[0]!.plan).toBe('pro');
  });

  it('a session naming a reservation we do not hold is acknowledged and grants nothing', async () => {
    const raw = JSON.stringify({
      id: 'evt_promo_2', type: 'checkout.session.completed', livemode: false, created: Math.floor(Date.now() / 1000),
      data: { object: session({ metadata: { workspace_id: ws, cvl_kind: 'plan', cvl_plan: 'scale', cvl_promo_redemption: '00000000-0000-4000-8000-000000000000' } }) },
    });
    const now = new Date();
    const out = await handleStripeWebhook({ store: driver, stripe: STRIPE, raw, signature: signStripePayload(raw, WHSEC, now.getTime()), now });
    expect(out.body).toMatchObject({ ok: true, ignored: 'checkout.session.completed' });
    expect((await driver.query<{ plan: string }>('SELECT plan FROM billing_accounts WHERE id = $1', [acct]))[0]!.plan).not.toBe('scale');
  });
});

// CVL-640: the Billing read says whether the open override is the reverse trial, so the app's welcome note names it
// and never a re-offer's or a code's trial.
describe('GET /connect/billing/promos — the reverse trial', () => {
  it('reverse_trial is true on the trial a new direct account started, false on a re-offer', async () => {
    const site = (await db.createWorkspace('direct', 'https://direct.example')).workspace_id;
    const boss = await seedPrincipal(db, 'direct-owner@example.com');
    await grant(db, site, boss, 'owner');
    const account = (await driver.query<{ a: string }>('SELECT billing_account_id::text AS a FROM workspaces WHERE id = $1', [site]))[0]!.a;
    expect(await startReverseTrial(driver as never, account)).toMatchObject({ started: true });
    const read = async () => ((await (await fetch(`${closed.base}/connect/billing/promos?ws=${site}`, { headers: as(boss) })).json()) as { override: Record<string, unknown> | null }).override;
    expect(await read()).toMatchObject({ plan: 'pro', source: 'promo', reverse_trial: true });
    await driver.exec(`UPDATE plan_overrides SET reason = 're-offer (S36b)' WHERE billing_account_id = $1`, [account]);
    expect(await read()).toMatchObject({ source: 'promo', reverse_trial: false });
  });
});

