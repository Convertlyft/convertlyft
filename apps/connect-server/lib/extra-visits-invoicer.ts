import type { DraftInvoice, Invoicer } from '../../../packages/db/src/extra-visits-job.ts';
import { EXTRA_VISITS_INVOICE_KIND } from '../../../packages/db/src/pricing-v2.ts';
import { stripeCall } from './stripe-client.ts';
import type { StripeEnv } from './stripe-env.ts';

/**
 * CVL-590 (CVL-585 S6): the extra-visits job's Stripe calls (packages/db/src/extra-visits-job.ts says how they are
 * used, and why each write carries an Idempotency-Key and is preceded by a read). The invoice is the month's own:
 * charged automatically to the card the subscription is charged with (Checkout puts it on the subscription, not the
 * customer, and a standalone invoice would otherwise find none: review of #1840, H3), holding no pending item but its
 * own line, and a draft until finalised (auto_advance off), so nothing is charged before the last call; finalising
 * turns auto_advance on, and Stripe then takes the payment and retries as for any invoice.
 */
export function stripeInvoicer(stripe: StripeEnv, fetchImpl: typeof fetch = fetch): Invoicer {
  const get = async (path: string) => {
    const r = await stripeCall(stripe, path, { method: 'GET' }, fetchImpl);
    if (!r.ok) throw new Error(`stripe ${path.split('?')[0]}: ${r.detail}`);
    return r.body;
  };
  const post = async (path: string, pairs: Array<[string, string]>, key: string) => {
    const r = await stripeCall(stripe, path, { method: 'POST', pairs, idempotencyKey: key }, fetchImpl);
    if (!r.ok) throw new Error(`stripe ${path}: ${r.detail}`);
    if (typeof r.body.id !== 'string') throw new Error(`stripe ${path}: no id in the answer`);
    return r.body.id;
  };
  const metaPairs = (metadata: Record<string, string>) => Object.entries(metadata).map(([k, v]) => [`metadata[${k}]`, v] as [string, string]);
  const idOf = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' ? (v as { id: string }).id : null);
  return {
    paymentMethod: async ({ subscription }) => idOf((await get(`/subscriptions/${encodeURIComponent(subscription)}`)).default_payment_method),
    findDraft: async ({ customer, month }) => {
      const list = await get(`/invoices?customer=${encodeURIComponent(customer)}&status=draft&limit=100`);
      const found = ((list.data ?? []) as Array<{ id: string; metadata?: Record<string, string> }>)
        .find((i) => i.metadata?.cvl_kind === EXTRA_VISITS_INVOICE_KIND && i.metadata?.cvl_month === month);
      return found?.id ?? null;
    },
    createInvoice: ({ customer, paymentMethod, metadata, key }) =>
      post('/invoices', [
        ['customer', customer],
        ['collection_method', 'charge_automatically'],
        ['default_payment_method', paymentMethod],
        ['auto_advance', 'false'],
        ['pending_invoice_items_behavior', 'exclude'],
        ...metaPairs(metadata),
      ], key),
    getInvoice: async ({ invoice }): Promise<DraftInvoice> => {
      const body = await get(`/invoices/${encodeURIComponent(invoice)}`);
      const lines = ((body.lines as { data?: Array<{ id: string; amount: number; metadata?: Record<string, string> }> } | undefined)?.data ?? [])
        .map((l) => ({ id: l.id, amount: l.amount, metadata: l.metadata ?? {} }));
      return { id: String(body.id), status: String(body.status), total: Number(body.total), lines };
    },
    addItem: ({ customer, invoice, cents, description, metadata, key }) =>
      post('/invoiceitems', [
        ['customer', customer],
        ['invoice', invoice],
        ['amount', String(cents)],
        ['currency', 'usd'],
        ['description', description],
        ...metaPairs(metadata),
      ], key),
    finalize: async ({ invoice, key }) => {
      await post(`/invoices/${encodeURIComponent(invoice)}/finalize`, [['auto_advance', 'true']], key);
    },
  };
}
