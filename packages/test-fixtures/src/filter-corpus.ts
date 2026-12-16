/**
 * S9 funnel-filter corpus (fixtures v7): visitors split across utm_source
 * google / newsletter / (none), with utm_campaign variants, full six-stage
 * coverage, and identified purchases (public-key identify -> secret-key
 * email purchases) so the loyalty block is exercisable under filters.
 * Tests must apply the S3 extraMappings (video_watch -> interest,
 * pricing_view -> consideration) before ingesting.
 *
 *   google / "launch":
 *     g1  pv, video_watch, pricing_view, add_to_cart, IDENTIFY, buy $10,
 *         buy $15 (+12h), referral (+18h)
 *     g2  pv, video_watch, pricing_view, add_to_cart, IDENTIFY, buy $20
 *     g3  pv, video_watch, pricing_view, add_to_cart
 *     g4  pv, video_watch, pricing_view
 *     g5  pv, video_watch, pricing_view
 *     g6  pv
 *     g7  pv, video_watch  — stored MIXED-CASE utm ('Google' / 'Launch')
 *     g8  pv(google), add_to_cart(google), IDENTIFY, buy $8 (NO utm),
 *         referral (google, +20h) — mixed-UTM journey: purchase qualifies
 *         loyalty only UNFILTERED; under source=google it vanishes and the
 *         referral loses its qualifier.
 *   newsletter / "weekly" (4): n1 full journey + buy $5 + referral,
 *     n2 pv/vw/pview, n3 pv/vw, n4 pv.
 *   direct (no UTM): d1..d3 pv.
 *   g_old: one google/launch pageview at 2025-06-01 (out of window).
 *
 * In-window expectations:
 *   unfiltered:  15 / 9 / 7 / 5 / 4 / 3, revenue 58 — leak = interest (0.6)
 *   google:       8 / 6 / 5 / 4 / 2 / 1, revenue 45 — leak = purchase (0.5)
 *   newsletter:   4 / 3 / 2 / 1 / 1 / 1, revenue 5
 *   Loyalty block: unfiltered 4 purchasers / 1 / 0.25 / 12h;
 *   google 2 / 1 / 0.5 / 12h (g8's no-UTM purchase excluded).
 */

import { S } from './shift';
export interface FilterEvent {
  visitor_id?: string;
  email?: string;
  event_key: string;
  occurred_at: string;
  event_id: string;
  properties: Record<string, unknown>;
  useSecretKey?: boolean;
}

const T = S('2026-02-10T12:00:00.000Z');

function fid(n: number): string {
  return `e9000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

function buildEvents(): FilterEvent[] {
  const events: FilterEvent[] = [];
  let n = 0;
  const push = (
    visitor: string,
    eventKey: string,
    properties: Record<string, unknown>,
    opts: { at?: string; email?: boolean } = {},
  ) => {
    n += 1;
    const event: FilterEvent = {
      event_key: eventKey,
      occurred_at: opts.at ?? T,
      event_id: fid(n),
      properties,
    };
    if (opts.email) {
      event.email = `${visitor}@example.com`;
      // identify goes through the PUBLIC key (login capture via the snippet);
      // email-only server events use the secret key.
      if (eventKey === 'identify') {
        event.visitor_id = `anon-f-${visitor}`;
      } else {
        event.useSecretKey = true;
      }
    } else {
      event.visitor_id = `anon-f-${visitor}`;
    }
    events.push(event);
  };
  const g = { utm_source: 'google', utm_campaign: 'launch' };
  const nl = { utm_source: 'newsletter', utm_campaign: 'weekly' };

  // google / launch
  push('g1', 'pageview', { ...g });
  push('g1', 'video_watch', { ...g });
  push('g1', 'pricing_view', { ...g });
  push('g1', 'add_to_cart', { ...g });
  push('g1', 'identify', { ...g }, { email: true });
  push('g1', 'purchase', { ...g, revenue: 10 }, { email: true });
  push('g1', 'purchase', { ...g, revenue: 15 }, { email: true, at: S('2026-02-11T00:00:00.000Z') });
  push('g1', 'referral', { ...g }, { at: S('2026-02-11T06:00:00.000Z') });
  push('g2', 'pageview', { ...g });
  push('g2', 'video_watch', { ...g });
  push('g2', 'pricing_view', { ...g });
  push('g2', 'add_to_cart', { ...g });
  push('g2', 'identify', { ...g }, { email: true });
  push('g2', 'purchase', { ...g, revenue: 20 }, { email: true });
  push('g3', 'pageview', { ...g });
  push('g3', 'video_watch', { ...g });
  push('g3', 'pricing_view', { ...g });
  push('g3', 'add_to_cart', { ...g });
  push('g4', 'pageview', { ...g });
  push('g4', 'video_watch', { ...g });
  push('g4', 'pricing_view', { ...g });
  push('g5', 'pageview', { ...g });
  push('g5', 'video_watch', { ...g });
  push('g5', 'pricing_view', { ...g });
  push('g6', 'pageview', { ...g });
  // Stored MIXED-CASE utm — pins the SQL-side LOWER().
  push('g7', 'pageview', { utm_source: 'Google', utm_campaign: 'Launch' });
  push('g7', 'video_watch', { utm_source: 'Google', utm_campaign: 'Launch' });
  // Mixed-UTM journey: google pv/atc, NO-utm purchase, google referral.
  push('g8', 'pageview', { ...g });
  push('g8', 'add_to_cart', { ...g });
  push('g8', 'identify', { ...g }, { email: true });
  push('g8', 'purchase', { revenue: 8 }, { email: true });
  push('g8', 'referral', { ...g }, { at: S('2026-02-11T08:00:00.000Z') });

  // newsletter / weekly
  push('n1', 'pageview', { ...nl });
  push('n1', 'video_watch', { ...nl });
  push('n1', 'pricing_view', { ...nl });
  push('n1', 'add_to_cart', { ...nl });
  push('n1', 'identify', { ...nl }, { email: true });
  push('n1', 'purchase', { ...nl, revenue: 5 }, { email: true });
  push('n1', 'referral', { ...nl }, { at: S('2026-02-11T10:00:00.000Z') });
  push('n2', 'pageview', { ...nl });
  push('n2', 'video_watch', { ...nl });
  push('n2', 'pricing_view', { ...nl });
  push('n3', 'pageview', { ...nl });
  push('n3', 'video_watch', { ...nl });
  push('n4', 'pageview', { ...nl });

  // direct (no UTM at all)
  push('d1', 'pageview', {});
  push('d2', 'pageview', {});
  push('d3', 'pageview', {});

  // out-of-window google pageview (window composition test)
  push('g-old', 'pageview', { ...g }, { at: '2025-06-01T09:00:00.000Z' });

  return events;
}

export interface FilterExpectation {
  awareness: number;
  interest: number;
  consideration: number;
  intent: number;
  purchase: number;
  loyalty: number;
  revenue: number;
}

export const filterCorpus: {
  name: string;
  window: { from: string; to: string };
  events: FilterEvent[];
  expected: {
    unfiltered: FilterExpectation;
    google: FilterExpectation;
    newsletter: FilterExpectation;
    loyaltyUnfiltered: {
      purchasers: number;
      repurchasers: number;
      repurchase_rate: number;
      time_to_second_order_median_hours: number;
    };
    loyaltyGoogle: {
      purchasers: number;
      repurchasers: number;
      repurchase_rate: number;
      time_to_second_order_median_hours: number;
    };
    filterValues: {
      sources: Array<{ value: string; visitors: number }>;
      campaigns: Array<{ value: string; visitors: number }>;
    };
    leak: { threshold: number; unfiltered: string; google: string };
    googleAllTimeAwareness: number;
    /** Intent-stage drill-down, unfiltered and google-filtered. */
    intentDrilldown: {
      unfiltered: {
        top_sources: Array<{ source: string; visitors: number }>;
        event_counts: Array<{ event_key: string; count: number }>;
        abandonment: {
          intent_visitors: number;
          purchased_visitors: number;
          abandoned_visitors: number;
          abandonment_rate: number;
        };
      };
      google: {
        top_sources: Array<{ source: string; visitors: number }>;
        event_counts: Array<{ event_key: string; count: number }>;
        abandonment: {
          intent_visitors: number;
          purchased_visitors: number;
          abandoned_visitors: number;
          abandonment_rate: number;
        };
      };
    };
  };
} = {
  name: 'filter-corpus',
  window: { from: S('2026-02-01T00:00:00.000Z'), to: S('2026-03-01T00:00:00.000Z') },
  events: buildEvents(),
  expected: {
    unfiltered: {
      awareness: 15,
      interest: 9,
      consideration: 7,
      intent: 5,
      purchase: 4,
      loyalty: 3,
      revenue: 58,
    },
    google: {
      awareness: 8,
      interest: 6,
      consideration: 5,
      intent: 4,
      purchase: 2,
      loyalty: 1,
      revenue: 45,
    },
    newsletter: {
      awareness: 4,
      interest: 3,
      consideration: 2,
      intent: 1,
      purchase: 1,
      loyalty: 1,
      revenue: 5,
    },
    loyaltyUnfiltered: {
      purchasers: 4,
      repurchasers: 1,
      repurchase_rate: 0.25,
      time_to_second_order_median_hours: 12,
    },
    loyaltyGoogle: {
      purchasers: 2,
      repurchasers: 1,
      repurchase_rate: 0.5,
      time_to_second_order_median_hours: 12,
    },
    filterValues: {
      sources: [
        { value: 'google', visitors: 9 },
        { value: 'newsletter', visitors: 4 },
      ],
      campaigns: [
        { value: 'launch', visitors: 9 },
        { value: 'weekly', visitors: 4 },
      ],
    },
    leak: { threshold: 4, unfiltered: 'interest', google: 'purchase' },
    googleAllTimeAwareness: 9,
    intentDrilldown: {
      unfiltered: {
        top_sources: [
          { source: 'google', visitors: 4 },
          { source: 'newsletter', visitors: 1 },
        ],
        event_counts: [{ event_key: 'add_to_cart', count: 5 }],
        // g1, g2, g8, n1 purchased; g3 did not.
        abandonment: {
          intent_visitors: 5,
          purchased_visitors: 4,
          abandoned_visitors: 1,
          abandonment_rate: 0.2,
        },
      },
      google: {
        top_sources: [{ source: 'google', visitors: 4 }],
        event_counts: [{ event_key: 'add_to_cart', count: 4 }],
        // g8's no-UTM purchase is filtered out, so g8 abandons under google.
        abandonment: {
          intent_visitors: 4,
          purchased_visitors: 2,
          abandoned_visitors: 2,
          abandonment_rate: 0.5,
        },
      },
    },
  },
};
