/**
 * S5 ecommerce corpus (fixtures v4): money events, email-identified server
 * events, and abandoners. Split from index.ts to keep files under the size
 * limit. Default seeded mappings cover everything here (add_to_cart and
 * checkout_start -> intent, purchase -> purchase).
 *
 * Visitors:
 *   e1  add_to_cart, checkout_start, purchase $29.99
 *   e2  add_to_cart, purchase $10
 *   e3  add_to_cart only (abandoner)
 *   e4  checkout_start only (abandoner)
 *   e5  EMAIL-ONLY server purchase $20 (ada@example.com, no visitor_id)
 *   e6  first contact: add_to_cart with fresh visitor_id AND email
 *       (bob@example.com) -> links; then email-only purchase $15
 *   e7  add_to_cart + purchase WITHOUT revenue (contributes 0)
 */

import { S } from './shift';
export interface EcommerceEvent {
  /** Omitted for email-only server events. */
  visitor_id?: string;
  email?: string;
  event_key: string;
  occurred_at: string;
  event_id: string;
  properties: Record<string, unknown>;
}

const T = S('2026-02-10T12:00:00.000Z');

function ecoEventId(n: number): string {
  return `e5000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export const ecommerceCorpus: {
  name: string;
  window: { from: string; to: string };
  events: EcommerceEvent[];
  expected: {
    intentVisitors: number;
    purchaseVisitors: number;
    intentToPurchaseConversion: number;
    purchaseRevenueTotal: number;
    abandonment: {
      intent_visitors: number;
      purchased_visitors: number;
      abandoned_visitors: number;
      abandonment_rate: number;
    };
    emailOnlyEmail: string;
    linkedEmail: string;
    linkedAnonymousId: string;
  };
} = {
  name: 'ecommerce-corpus',
  window: { from: S('2026-02-01T00:00:00.000Z'), to: S('2026-03-01T00:00:00.000Z') },
  events: [
    { visitor_id: 'anon-eco-e1', event_key: 'add_to_cart', occurred_at: T, event_id: ecoEventId(1), properties: { sku: 'plan-pro' } },
    { visitor_id: 'anon-eco-e1', event_key: 'checkout_start', occurred_at: T, event_id: ecoEventId(2), properties: {} },
    { visitor_id: 'anon-eco-e1', event_key: 'purchase', occurred_at: T, event_id: ecoEventId(3), properties: { revenue: 29.99, currency: 'USD', order_id: 'ord_e1' } },
    { visitor_id: 'anon-eco-e2', event_key: 'add_to_cart', occurred_at: T, event_id: ecoEventId(4), properties: { sku: 'plan-basic' } },
    { visitor_id: 'anon-eco-e2', event_key: 'purchase', occurred_at: T, event_id: ecoEventId(5), properties: { revenue: 10, order_id: 'ord_e2' } },
    { visitor_id: 'anon-eco-e3', event_key: 'add_to_cart', occurred_at: T, event_id: ecoEventId(6), properties: { sku: 'plan-pro' } },
    { visitor_id: 'anon-eco-e4', event_key: 'checkout_start', occurred_at: T, event_id: ecoEventId(7), properties: {} },
    // Email-only server purchase — no visitor_id at all.
    { email: 'ada@example.com', event_key: 'purchase', occurred_at: T, event_id: ecoEventId(8), properties: { revenue: 20, order_id: 'ord_e5' } },
    // First contact: fresh anonymous id + email -> links to the email visitor.
    { visitor_id: 'anon-eco-e6', email: 'bob@example.com', event_key: 'add_to_cart', occurred_at: T, event_id: ecoEventId(9), properties: { sku: 'plan-team' } },
    // Subsequent email-only event must hit the SAME visitor row.
    { email: 'bob@example.com', event_key: 'purchase', occurred_at: T, event_id: ecoEventId(10), properties: { revenue: 15, order_id: 'ord_e6' } },
    { visitor_id: 'anon-eco-e7', event_key: 'add_to_cart', occurred_at: T, event_id: ecoEventId(11), properties: { sku: 'plan-basic' } },
    // Purchase without a numeric revenue -> counts as purchase, $0 revenue.
    { visitor_id: 'anon-eco-e7', event_key: 'purchase', occurred_at: T, event_id: ecoEventId(12), properties: { order_id: 'ord_e7' } },
  ],
  expected: {
    intentVisitors: 6, // e1,e2,e3,e4,e6,e7
    purchaseVisitors: 5, // e1,e2,e5(email),e6,e7
    intentToPurchaseConversion: 0.8333, // 5/6
    purchaseRevenueTotal: 74.99, // 29.99 + 10 + 20 + 15 (+ 0)
    abandonment: {
      intent_visitors: 6,
      purchased_visitors: 4, // e1,e2,e6,e7 (e5 never showed intent)
      abandoned_visitors: 2, // e3,e4
      abandonment_rate: 0.3333,
    },
    emailOnlyEmail: 'ada@example.com',
    linkedEmail: 'bob@example.com',
    linkedAnonymousId: 'anon-eco-e6',
  },
};
