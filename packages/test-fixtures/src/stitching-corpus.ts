/**
 * S6 identity-stitching corpus (fixtures v5).
 *
 * singleDevice: anon-stitch-1 browses (pageview -> awareness, add_to_cart ->
 * intent) via the PUBLIC key, identifies via public-key `identify` (like a
 * real login capture), then a server-side email-only purchase (secret key)
 * lands on the same identity -> exactly ONE visitor at awareness, intent,
 * purchase.
 *
 * twoDevices: two anonymous rows identify with the same email -> one visitor
 * at every stage.
 */

import { S } from './shift';
export interface StitchEvent {
  visitor_id?: string;
  email?: string;
  event_key: string;
  occurred_at: string;
  event_id: string;
  properties: Record<string, unknown>;
  /** True = authenticate with the secret key (server-side); default public. */
  useSecretKey?: boolean;
}

const T = S('2026-02-10T12:00:00.000Z');

function stitchEventId(n: number): string {
  return `e6000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

export interface StitchSequence {
  events: StitchEvent[];
  email: string;
  expected: {
    awarenessVisitors: number;
    intentVisitors: number;
    purchaseVisitors: number;
    purchaseRevenueTotal: number;
  };
}

export const stitchingCorpus: {
  name: string;
  window: { from: string; to: string };
  singleDevice: StitchSequence;
  twoDevices: StitchSequence;
} = {
  name: 'stitching-corpus',
  window: { from: S('2026-02-01T00:00:00.000Z'), to: S('2026-03-01T00:00:00.000Z') },
  singleDevice: {
    email: 'stitcher@example.com',
    events: [
      // Anonymous browsing, public key (the snippet on the customer's site).
      { visitor_id: 'anon-stitch-1', event_key: 'pageview', occurred_at: T, event_id: stitchEventId(1), properties: { url: 'https://customer.example/' } },
      { visitor_id: 'anon-stitch-1', event_key: 'add_to_cart', occurred_at: T, event_id: stitchEventId(2), properties: { sku: 'plan-pro' } },
      // Login capture: identify via the PUBLIC key.
      { visitor_id: 'anon-stitch-1', email: 'stitcher@example.com', event_key: 'identify', occurred_at: T, event_id: stitchEventId(3), properties: {} },
      // POST-identify browsing with the SAME anonymous id (the tracker keeps
      // sending its cookie value) — must still count as the stitched visitor.
      { visitor_id: 'anon-stitch-1', event_key: 'pageview', occurred_at: T, event_id: stitchEventId(5), properties: { url: 'https://customer.example/pricing' } },
      // Server-side purchase carries only the email (secret key).
      { email: 'stitcher@example.com', event_key: 'purchase', occurred_at: T, event_id: stitchEventId(4), properties: { revenue: 42, order_id: 'ord_s1' }, useSecretKey: true },
    ],
    expected: {
      awarenessVisitors: 1,
      intentVisitors: 1,
      purchaseVisitors: 1,
      purchaseRevenueTotal: 42,
    },
  },
  twoDevices: {
    email: 'twodev@example.com',
    events: [
      // Device A: pageview. Device B: add_to_cart. Both anonymous.
      { visitor_id: 'anon-dev-a', event_key: 'pageview', occurred_at: T, event_id: stitchEventId(11), properties: {} },
      { visitor_id: 'anon-dev-b', event_key: 'add_to_cart', occurred_at: T, event_id: stitchEventId(12), properties: { sku: 'plan-basic' } },
      // Both devices identify with the same email (public key).
      { visitor_id: 'anon-dev-a', email: 'twodev@example.com', event_key: 'identify', occurred_at: T, event_id: stitchEventId(13), properties: {} },
      { visitor_id: 'anon-dev-b', email: 'twodev@example.com', event_key: 'identify', occurred_at: T, event_id: stitchEventId(14), properties: {} },
      // Server-side purchase on the shared identity.
      { email: 'twodev@example.com', event_key: 'purchase', occurred_at: T, event_id: stitchEventId(15), properties: { revenue: 19, order_id: 'ord_s2' }, useSecretKey: true },
    ],
    expected: {
      awarenessVisitors: 1,
      intentVisitors: 1,
      purchaseVisitors: 1,
      purchaseRevenueTotal: 19,
    },
  },
};
