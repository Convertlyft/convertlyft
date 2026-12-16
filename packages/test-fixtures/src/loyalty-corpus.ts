/**
 * S7 loyalty corpus (fixtures v6): repeat buyers, referral/review
 * qualification, and exact loyalty-metric expectations.
 *
 * Main corpus (all timestamps in the Feb-2026 window unless noted):
 *   buyer1..buyer10 — identified purchasers (email-only secret-key purchases)
 *     buyer1: second purchase +10h   buyer2: +20h   buyer3: +30h
 *     buyer4..buyer10: single purchase
 *   Loyalty events:
 *     referral from buyer1 (prior in-window purchase)      -> counts
 *     review   from buyer2 (prior in-window purchase)      -> counts
 *     referral from buyer4 via INTERNAL traffic            -> excluded
 *     referral from nopurchase@ (identified, no purchase)  -> not counted
 *     referral from anonymous visitor, no purchase         -> not counted
 *     buyer11: purchase OUT of window (2025-06-01) +
 *              referral IN window                          -> counts
 *     latebuyer: referral at T+50h, only purchase at T+60h
 *              (AFTER the referral)                        -> not counted
 *     internalbuyer: only purchase is INTERNAL + a
 *              non-internal referral                       -> not counted
 *   Expected: purchasers 11, repurchasers 3, rate 0.2727, TTSO median 20.0h,
 *   loyalty stage visitors 3, loyalty conversion 3/11 = 0.2727.
 *
 * evenMedian: 5 purchasers, 4 repurchasers (deltas 10/20/30/40h) ->
 *   rate 0.8, TTSO median = mean(20, 30) = 25.0h.
 */

import { S } from './shift';
export interface LoyaltyEvent {
  visitor_id?: string;
  email?: string;
  event_key: string;
  occurred_at: string;
  event_id: string;
  properties: Record<string, unknown>;
  useSecretKey?: boolean;
  /** Send with the workspace session cookie (marked is_internal). */
  internal?: boolean;
}

const T = S('2026-02-10T12:00:00.000Z');

function loyaltyEventId(n: number): string {
  return `e7000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function hoursLater(iso: string, hours: number): string {
  return new Date(Date.parse(iso) + hours * 3_600_000).toISOString();
}

function purchase(email: string, at: string, id: number): LoyaltyEvent {
  return {
    email,
    event_key: 'purchase',
    occurred_at: at,
    event_id: loyaltyEventId(id),
    properties: { revenue: 10 },
    useSecretKey: true,
  };
}

export interface LoyaltySequence {
  events: LoyaltyEvent[];
  expected: {
    purchasers: number;
    repurchasers: number;
    repurchase_rate: number | null;
    time_to_second_order_median_hours: number | null;
    purchaseStageVisitors: number;
    loyaltyStageVisitors: number;
    loyaltyConversionFromPrevious: number | null;
  };
}

function buildMainEvents(): LoyaltyEvent[] {
  const events: LoyaltyEvent[] = [];
  let id = 0;
  // buyer1..buyer3: two purchases each (+10h, +20h, +30h).
  const deltas = [10, 20, 30];
  for (let b = 1; b <= 3; b++) {
    events.push(purchase(`buyer${b}@example.com`, T, ++id));
    events.push(purchase(`buyer${b}@example.com`, hoursLater(T, deltas[b - 1]!), ++id));
  }
  // buyer4..buyer10: one purchase each.
  for (let b = 4; b <= 10; b++) {
    events.push(purchase(`buyer${b}@example.com`, T, ++id));
  }
  // buyer11: purchase OUTSIDE the window; referral inside it.
  events.push(purchase('buyer11@example.com', '2025-06-01T09:00:00.000Z', ++id));

  // Loyalty events (server-sent, secret key, email-attributed).
  const loyalty = (
    email: string,
    eventKey: 'referral' | 'review',
    internal = false,
  ): LoyaltyEvent => ({
    email,
    event_key: eventKey,
    occurred_at: hoursLater(T, 50),
    event_id: loyaltyEventId(++id),
    properties: {},
    useSecretKey: true,
    internal,
  });
  events.push(loyalty('buyer1@example.com', 'referral')); // counts
  events.push(loyalty('buyer2@example.com', 'review')); // counts
  events.push(loyalty('buyer4@example.com', 'referral', true)); // internal -> excluded
  events.push(loyalty('nopurchase@example.com', 'referral')); // no purchase -> not counted
  events.push(loyalty('buyer11@example.com', 'referral')); // out-of-window purchase -> counts

  // Temporal guard: referral BEFORE the only purchase -> not counted.
  // (The purchase itself is in-window, so purchasers/purchase stage = 11.)
  events.push(loyalty('latebuyer@example.com', 'referral')); // at T+50h
  events.push(purchase('latebuyer@example.com', hoursLater(T, 60), ++id)); // AFTER the referral

  // Internal-purchase guard: ONLY purchase is internal; the referral is not
  // -> not counted (an owner test-purchase must not qualify loyalty).
  events.push({
    ...purchase('internalbuyer@example.com', T, ++id),
    internal: true,
  });
  events.push(loyalty('internalbuyer@example.com', 'referral')); // not counted

  // Anonymous referral with no purchase at all -> stored, not counted.
  events.push({
    visitor_id: 'anon-loyal-random',
    event_key: 'referral',
    occurred_at: hoursLater(T, 51),
    event_id: loyaltyEventId(++id),
    properties: {},
  });
  return events;
}

function buildEvenMedianEvents(): LoyaltyEvent[] {
  const events: LoyaltyEvent[] = [];
  let id = 100;
  // even1..even4: two purchases each (deltas 10/20/30/40h).
  const deltas = [10, 20, 30, 40];
  for (let b = 1; b <= 4; b++) {
    events.push(purchase(`even${b}@example.com`, T, ++id));
    events.push(purchase(`even${b}@example.com`, hoursLater(T, deltas[b - 1]!), ++id));
  }
  // even5: single purchase.
  events.push(purchase('even5@example.com', T, ++id));
  return events;
}

export const loyaltyCorpus: {
  name: string;
  window: { from: string; to: string };
  main: LoyaltySequence;
  evenMedian: Omit<LoyaltySequence, 'expected'> & {
    expected: Pick<
      LoyaltySequence['expected'],
      'purchasers' | 'repurchasers' | 'repurchase_rate' | 'time_to_second_order_median_hours'
    >;
  };
} = {
  name: 'loyalty-corpus',
  window: { from: S('2026-02-01T00:00:00.000Z'), to: S('2026-03-01T00:00:00.000Z') },
  main: {
    events: buildMainEvents(),
    expected: {
      purchasers: 11, // buyer1..buyer10 + latebuyer (internalbuyer's is internal)
      repurchasers: 3,
      repurchase_rate: 0.2727, // 3/11
      time_to_second_order_median_hours: 20,
      purchaseStageVisitors: 11,
      loyaltyStageVisitors: 3, // buyer1, buyer2, buyer11 only
      loyaltyConversionFromPrevious: 0.2727, // 3/11
    },
  },
  evenMedian: {
    events: buildEvenMedianEvents(),
    expected: {
      purchasers: 5,
      repurchasers: 4,
      repurchase_rate: 0.8,
      time_to_second_order_median_hours: 25,
    },
  },
};
