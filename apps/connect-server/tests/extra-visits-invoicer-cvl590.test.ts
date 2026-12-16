import { describe, expect, it } from 'vitest';
import { stripeInvoicer } from '../lib/extra-visits-invoicer.ts';

/**
 * CVL-590 (CVL-585 S6): the job's Stripe calls. The invoice is a draft of its own (auto_advance off, no pending item
 * swept in) charged to the subscription's own card (review of #1840, H3) until the last call finalises it; every write
 * carries the job's Idempotency-Key, and the reads let a retry find what an earlier run made (B2).
 */
const stripe = { secretKey: 'sk_test_x', publishableKey: null, webhookSecret: null };

function fakeFetch(answer: (url: string, method: string) => { status: number; body: unknown }) {
  const calls: Array<{ url: string; method: string; key: string | null; body: URLSearchParams }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    calls.push({ url, method: String(init.method), key: headers['Idempotency-Key'] ?? null, body: new URLSearchParams(String(init.body ?? '')) });
    const a = answer(url, String(init.method));
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as typeof fetch;
  return { impl, calls };
}

describe('stripeInvoicer', () => {
  it('a draft invoice of its own on the given card, one line with our metadata, then finalised: each with its key', async () => {
    const f = fakeFetch((url) => ({ status: 200, body: { id: url.endsWith('/invoiceitems') ? 'ii_1' : 'in_1' } }));
    const inv = stripeInvoicer(stripe, f.impl);
    expect(await inv.createInvoice({ customer: 'cus_1', paymentMethod: 'pm_sub', metadata: { workspace_id: 'w', cvl_kind: 'extra_visits' }, key: 'k-inv' })).toBe('in_1');
    expect(await inv.addItem({ customer: 'cus_1', invoice: 'in_1', cents: 24_400, description: 'Extra visits', metadata: { cvl_month: '2026-10' }, key: 'k-item' })).toBe('ii_1');
    await inv.finalize({ invoice: 'in_1', key: 'k-fin' });

    const [create, item, fin] = f.calls;
    expect(create!.url).toBe('https://api.stripe.com/v1/invoices');
    expect(create!.key).toBe('k-inv');
    expect(Object.fromEntries(create!.body)).toMatchObject({
      customer: 'cus_1', collection_method: 'charge_automatically', default_payment_method: 'pm_sub', auto_advance: 'false',
      pending_invoice_items_behavior: 'exclude', 'metadata[workspace_id]': 'w', 'metadata[cvl_kind]': 'extra_visits',
    });
    expect(item!.url).toBe('https://api.stripe.com/v1/invoiceitems');
    expect(item!.key).toBe('k-item');
    expect(Object.fromEntries(item!.body)).toEqual({ customer: 'cus_1', invoice: 'in_1', amount: '24400', currency: 'usd', description: 'Extra visits', 'metadata[cvl_month]': '2026-10' });
    expect(fin!.url).toBe('https://api.stripe.com/v1/invoices/in_1/finalize');
    expect(fin!.key).toBe('k-fin');
    expect(Object.fromEntries(fin!.body)).toEqual({ auto_advance: 'true' });
  });

  it('H3: the card is the subscription\'s default payment method, an id or an expanded object; none is null', async () => {
    for (const [pm, want] of [['pm_1', 'pm_1'], [{ id: 'pm_2' }, 'pm_2'], [null, null]] as const) {
      const f = fakeFetch(() => ({ status: 200, body: { id: 'sub_1', default_payment_method: pm } }));
      expect(await stripeInvoicer(stripe, f.impl).paymentMethod({ subscription: 'sub_1' })).toBe(want);
      expect(f.calls[0]!.url).toBe('https://api.stripe.com/v1/subscriptions/sub_1');
    }
  });

  it('B2: finds the customer\'s draft for the month by our metadata, and reads an invoice\'s status, total and lines', async () => {
    const f = fakeFetch((url) => url.includes('/invoices?')
      ? { status: 200, body: { data: [{ id: 'in_x', metadata: { cvl_kind: 'extra_visits', cvl_month: '2026-09' } }, { id: 'in_ours', metadata: { cvl_kind: 'extra_visits', cvl_month: '2026-10' } }] } }
      : { status: 200, body: { id: 'in_ours', status: 'draft', total: 24_400, lines: { data: [{ id: 'il_1', amount: 24_400, metadata: { cvl_month: '2026-10' } }] } } });
    const inv = stripeInvoicer(stripe, f.impl);
    expect(await inv.findDraft({ customer: 'cus_1', month: '2026-10' })).toBe('in_ours');
    expect(f.calls[0]!.url).toBe('https://api.stripe.com/v1/invoices?customer=cus_1&status=draft&limit=100');
    expect(await inv.getInvoice({ invoice: 'in_ours' })).toEqual({ id: 'in_ours', status: 'draft', total: 24_400, lines: [{ id: 'il_1', amount: 24_400, metadata: { cvl_month: '2026-10' } }] });
  });

  it('a refusal throws, so the job keeps the month pending and charges nothing more', async () => {
    const f = fakeFetch(() => ({ status: 402, body: { error: { message: 'Your card was declined.' } } }));
    await expect(stripeInvoicer(stripe, f.impl).finalize({ invoice: 'in_1', key: 'k' })).rejects.toThrow(/402 Your card was declined/);
  });
});
