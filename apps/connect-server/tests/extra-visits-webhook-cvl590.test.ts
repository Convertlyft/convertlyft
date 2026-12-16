import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { setWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { stripeEnv } from '../lib/stripe-env.ts';
import { handleStripeWebhook, signStripePayload } from '../lib/stripe-webhook.ts';

/**
 * CVL-590 (CVL-585 S6): the month's extra-visits invoice is one of its own (no subscription), naming the site in its
 * own metadata (extra-visits-job.ts). A failed payment follows today's path: the marker and the grace clock (0270),
 * once Stripe says the invoice is still unpaid. Paying it clears that failure, and only that one: it is not the
 * subscription's renewal, so it never stands in for one in the order of paid invoices.
 */
const TEST_WHSEC = 'whsec_localonly_0000000000000000';
const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000', CVL_STRIPE_WEBHOOK_SECRET: TEST_WHSEC });
const NOV_2 = Date.UTC(2026, 10, 2, 6, 10) / 1000;

let db: ConvertlyftDb;
let store: PgDriver;
let ws: string;
beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  store = db.rawDriver() as unknown as PgDriver;
});
afterAll(async () => { await db.close(); });
beforeEach(async () => {
  ws = (await db.createWorkspace('big shop', 'https://big.example')).workspace_id;
  await setWorkspacePlan(store, ws, 'pro', 'month', 500_000);
});

function invoiceEvent(o: { id: string; type: 'invoice.payment_failed' | 'invoice.paid'; invoice: string; created: number; kind?: string | null }): string {
  return JSON.stringify({
    id: o.id,
    type: o.type,
    livemode: false,
    data: {
      object: {
        id: o.invoice,
        object: 'invoice',
        created: o.created,
        status: o.type === 'invoice.paid' ? 'paid' : 'open',
        billing_reason: 'manual',
        metadata: o.kind === null ? { workspace_id: ws } : { workspace_id: ws, cvl_kind: o.kind ?? 'extra_visits', cvl_month: '2026-10' },
        lines: { data: [{ period: { start: o.created, end: o.created } }] },
      },
    },
  });
}
const deliver = (raw: string, fetchImpl?: typeof fetch) => {
  const at = Date.now();
  return handleStripeWebhook({ store, stripe: STRIPE, raw, signature: signStripePayload(raw, TEST_WHSEC, at), now: new Date(at), fetchImpl });
};
/** Stripe, asked for the invoice's status now. */
const stripeSays = (status: string) =>
  (async (url: string | URL | Request) => {
    if (/\/v1\/invoices\/in_ev\w*$/.test(String(url))) return new Response(JSON.stringify({ id: 'in_ev', status }), { status: 200 });
    return new Response('{"error":{"message":"unexpected"}}', { status: 500 });
  }) as unknown as typeof fetch;
const account = async () => (await store.query<{ failed_at: string | null; failed_created: string | null; paid_created: string | null }>(
  `select a.payment_failed_at::text as failed_at, a.failed_invoice_created::text as failed_created, a.last_paid_invoice_created::text as paid_created
     from billing_accounts a join workspaces w on w.billing_account_id = a.id where w.id = $1`, [ws]))[0]!;

describe('the extra-visits invoice in the webhook', () => {
  it('a failed payment arms today\'s clock, with its marker, once Stripe says it is still open', async () => {
    const out = await deliver(invoiceEvent({ id: 'evt_f1', type: 'invoice.payment_failed', invoice: 'in_ev', created: NOV_2 }), stripeSays('open'));
    expect(out.body).toEqual({ ok: true, applied: 'payment_failed' });
    expect((await account()).failed_at).not.toBeNull();
    expect(await store.query(`select applied from stripe_events where event_id = 'evt_f1'`)).toEqual([{ applied: 'payment_failed' }]);
  });

  it('a failure Stripe says has since been paid is stale: nothing armed', async () => {
    const out = await deliver(invoiceEvent({ id: 'evt_f2', type: 'invoice.payment_failed', invoice: 'in_ev', created: NOV_2 }), stripeSays('paid'));
    expect(out.body).toMatchObject({ ignored: 'invoice.payment_failed', reason: 'stale_failure' });
    expect((await account()).failed_at).toBeNull();
  });

  it('arms even when a renewal paid after it was made: it is not that subscription\'s invoice', async () => {
    await store.exec(`update billing_accounts set last_paid_invoice_created = to_timestamp($2) where id = (select billing_account_id from workspaces where id = $1)`, [ws, NOV_2 + 13 * 86400]);
    const out = await deliver(invoiceEvent({ id: 'evt_f3', type: 'invoice.payment_failed', invoice: 'in_ev', created: NOV_2 }), stripeSays('open'));
    expect(out.body).toEqual({ ok: true, applied: 'payment_failed' });
  });

  it('paying it clears that failure, and is not recorded as the newest paid renewal', async () => {
    await deliver(invoiceEvent({ id: 'evt_f4', type: 'invoice.payment_failed', invoice: 'in_ev', created: NOV_2 }), stripeSays('open'));
    const out = await deliver(invoiceEvent({ id: 'evt_p4', type: 'invoice.paid', invoice: 'in_ev', created: NOV_2 }));
    expect(out.body).toEqual({ ok: true, applied: 'extra_visits_paid' });
    expect(await account()).toEqual({ failed_at: null, failed_created: null, paid_created: null });
  });

  it('paying it leaves another invoice\'s failure armed', async () => {
    await store.exec(`update billing_accounts set payment_failed_at = now(), failed_invoice_created = to_timestamp($2), stripe_subscription_id = 'sub_r' where id = (select billing_account_id from workspaces where id = $1)`, [ws, NOV_2 + 86400]);
    // Not its failure, so Stripe is never asked about the subscription (this fake answers that with a 500).
    const out = await deliver(invoiceEvent({ id: 'evt_p5', type: 'invoice.paid', invoice: 'in_ev', created: NOV_2 }), stripeSays('paid'));
    expect(out.body).toEqual({ ok: true, ignored: 'invoice.paid', reason: 'not_the_failure_on_file' });
    expect((await account()).failed_at).not.toBeNull();
  });

  it('a one-off invoice that is not ours (a pack\'s receipt) is still ignored on both paths', async () => {
    expect((await deliver(invoiceEvent({ id: 'evt_x1', type: 'invoice.paid', invoice: 'in_ev', created: NOV_2, kind: null }))).body)
      .toMatchObject({ ignored: 'invoice.paid', reason: 'one_off_invoice' });
    expect((await deliver(invoiceEvent({ id: 'evt_x2', type: 'invoice.payment_failed', invoice: 'in_ev', created: NOV_2, kind: null }), stripeSays('open'))).body)
      .toMatchObject({ ignored: 'invoice.payment_failed', reason: 'no workspace on the invoice' });
  });
});

describe('review of #1840', () => {
  const setAccount = (sql: string, params: unknown[] = []) =>
    store.exec(`update billing_accounts set ${sql} where id = (select billing_account_id from workspaces where id = $1)`, [ws, ...params]);
  const renewalFailed = (id: string, created: number) => JSON.stringify({
    id, type: 'invoice.payment_failed', livemode: false,
    data: { object: { id: `in_renewal_${id}`, object: 'invoice', created, status: 'open', billing_reason: 'subscription_cycle',
      parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_live', metadata: { workspace_id: ws } } } } },
  });

  it('H5: with a renewal already paid on file, Stripe is still asked once about the extra-visits invoice; paid since is stale', async () => {
    await setAccount(`last_paid_invoice_created = to_timestamp($2), last_paid_invoice_id = 'in_renewal_old'`, [NOV_2 - 20 * 86400]);
    const reads: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      reads.push(String(url));
      return new Response(JSON.stringify({ id: 'in_ev', status: 'paid' }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await deliver(invoiceEvent({ id: 'evt_h5', type: 'invoice.payment_failed', invoice: 'in_ev', created: NOV_2 }), fetchImpl);
    expect(out.body).toMatchObject({ ignored: 'invoice.payment_failed', reason: 'stale_failure' });
    expect((await account()).failed_at).toBeNull();
    expect(reads).toEqual(['https://api.stripe.com/v1/invoices/in_ev']);
  });

  it('H4: an unpaid renewal\'s failure stays on file through an extra-visits failure and its payment', async () => {
    await setAccount(`stripe_subscription_id = 'sub_live', last_paid_invoice_created = to_timestamp($2)`, [NOV_2 - 40 * 86400]);
    const renewalAt = NOV_2 - 86400;
    expect((await deliver(renewalFailed('evt_r1', renewalAt), stripeSays('open'))).body).toEqual({ ok: true, applied: 'payment_failed' });
    expect((await deliver(invoiceEvent({ id: 'evt_f6', type: 'invoice.payment_failed', invoice: 'in_ev', created: NOV_2 }), stripeSays('open'))).body)
      .toEqual({ ok: true, applied: 'payment_failed' });
    const failedOnFile = (await account()).failed_created;
    expect(Date.parse(failedOnFile!)).toBe(renewalAt * 1000);
    expect((await deliver(invoiceEvent({ id: 'evt_p6', type: 'invoice.paid', invoice: 'in_ev', created: NOV_2 }))).body)
      .toEqual({ ok: true, ignored: 'invoice.paid', reason: 'not_the_failure_on_file' });
    expect((await account()).failed_at).not.toBeNull();
  });
});

describe('review of #1840 round 2', () => {
  const setAccount = (sql: string, params: unknown[] = []) =>
    store.exec(`update billing_accounts set ${sql} where id = (select billing_account_id from workspaces where id = $1)`, [ws, ...params]);
  /** Stripe: the extra-visits invoice is open; the subscription's open invoices are `openRenewals`. */
  const stripeWith = (openRenewals: Array<{ id: string; created?: number }>) => {
    const asked: string[] = [];
    const impl = (async (url: string | URL | Request) => {
      const u = String(url);
      asked.push(u);
      if (u.includes('/v1/invoices?subscription=')) return new Response(JSON.stringify({ data: openRenewals }), { status: 200 });
      if (/\/v1\/invoices\/in_ev\w*$/.test(u)) return new Response(JSON.stringify({ id: 'in_ev', status: 'open' }), { status: 200 });
      return new Response('{"error":{"message":"unexpected"}}', { status: 500 });
    }) as unknown as typeof fetch;
    return { impl, asked };
  };

  it('H3: a date a deleted subscription left behind, with no clock armed, is replaced: paying the invoice clears its own clock', async () => {
    await setAccount(`stripe_subscription_id = 'sub_new', failed_invoice_created = to_timestamp($2), payment_failed_at = null`, [NOV_2 - 60 * 86400]);
    const s = stripeWith([]);
    expect((await deliver(invoiceEvent({ id: 'evt_s1', type: 'invoice.payment_failed', invoice: 'in_ev', created: NOV_2 }), s.impl)).body).toEqual({ ok: true, applied: 'payment_failed' });
    expect(Date.parse((await account()).failed_created!)).toBe(NOV_2 * 1000);
    expect((await deliver(invoiceEvent({ id: 'evt_s2', type: 'invoice.paid', invoice: 'in_ev', created: NOV_2 }), s.impl)).body).toEqual({ ok: true, applied: 'extra_visits_paid' });
    expect((await account()).failed_at).toBeNull();
  });

  it('M4: the reverse order: an earlier renewal\'s failure applied after ours; paying ours keeps the clock while Stripe holds the renewal open, and the renewal\'s payment clears it (r3)', async () => {
    await setAccount(`stripe_subscription_id = 'sub_live', last_paid_invoice_created = to_timestamp($2)`, [NOV_2 - 40 * 86400]);
    const s = stripeWith([{ id: 'in_renewal_open', created: NOV_2 - 3600 }]);
    expect((await deliver(invoiceEvent({ id: 'evt_r2', type: 'invoice.payment_failed', invoice: 'in_ev', created: NOV_2 }), s.impl)).body).toEqual({ ok: true, applied: 'payment_failed' });
    const renewal = JSON.stringify({
      id: 'evt_r3', type: 'invoice.payment_failed', livemode: false,
      data: { object: { id: 'in_renewal_open', object: 'invoice', created: NOV_2 - 3600, status: 'open', billing_reason: 'subscription_cycle',
        parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_live', metadata: { workspace_id: ws } } } } },
    });
    expect((await deliver(renewal, s.impl)).body).toEqual({ ok: true, applied: 'payment_failed' });
    expect((await deliver(invoiceEvent({ id: 'evt_r4', type: 'invoice.paid', invoice: 'in_ev', created: NOV_2 }), s.impl)).body)
      .toEqual({ ok: true, ignored: 'invoice.paid', reason: 'renewal_unpaid' });
    expect((await account()).failed_at).not.toBeNull();
    expect(s.asked).toContain('https://api.stripe.com/v1/invoices?subscription=sub_live&status=open&limit=1');
    // The renewal is paid last: both invoices are paid, so the clock is cleared (the billing sweep then ends nothing).
    const renewalPaid = JSON.stringify({
      id: 'evt_r5', type: 'invoice.paid', livemode: false,
      data: { object: { id: 'in_renewal_open', object: 'invoice', created: NOV_2 - 3600, status: 'paid', billing_reason: 'subscription_cycle',
        parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_live', metadata: { workspace_id: ws } } } } },
    });
    expect((await deliver(renewalPaid, s.impl)).status).toBe(200);
    expect(await account()).toMatchObject({ failed_at: null, failed_created: null });
  });
});
