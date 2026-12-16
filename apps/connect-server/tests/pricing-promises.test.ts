import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FREE_STEP, PRICING_WORDS, PRO_STEPS, TALK_TO_US } from '../../../packages/db/src/pricing-v2.ts';
import { v2Billing, type RawTier } from '../lib/billing-tiers-payload.ts';
// @ts-expect-error — plain ESM JavaScript: the /pricing page under PRICING_V2.
import { renderPricingV2Page } from '../../../staging/api/_lib/pricing-page-v2.mjs';

/**
 * CVL-388 lost item R-OWN-1020-09: the owner's three pricing promises hold through S35–S40. Source: the OWNER's
 * [removed when published: a note that named a real site or a private business detail]
 * visits. Pro: $15, $29, $49, $89, $199 and $349 … Keep the prices exactly as they are. No add-ons and no visible
 * credits."
 *   1. prices unchanged: that ladder (shipped in #858). A change is the owner's call and edits this table with a
 *      `guard: <why>` line (#1238). Yearly = 10 × monthly is as shipped (pricing-v2.ts), not an owner promise.
 *   2. no add-ons: nothing a customer buys on top of the plan (no pack, top-up or add-on) on /pricing or in billing.
 *   3. no visible credits: the internal pool stays server-side; no credit figure or word reaches /pricing or the
 *      billing payload.
 * pricing-v2-every-channel.test.ts proves every channel shows the module's prices; this proves the module's prices
 * are still the owner's.
 */
const OWNER_LADDER: Array<[visits: number, usdMonthly: number]> = [
  [5_000, 0],
  [10_000, 15], [25_000, 29], [50_000, 49], [100_000, 89], [250_000, 199], [500_000, 349],
];
const ADD_ON = /\b(add-?ons?|top-?ups?|top up|credit packs?|buy more|extra credits?)\b/i;
const CREDIT = /\bcredits?\b/i;
const visibleText = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe("the owner's pricing promises (R-OWN-1020-09)", () => {
  it('prices unchanged: Free and every Pro step, monthly (owner); yearly = 10 × monthly as shipped', () => {
    expect([FREE_STEP, ...PRO_STEPS].map((s) => [s.visits, s.priceUsdMonthly])).toEqual(OWNER_LADDER);
    for (const s of [FREE_STEP, ...PRO_STEPS]) expect(s.priceUsdYearly, `${s.visits} yearly`).toBe(s.priceUsdMonthly * 10);
  });

  it('/pricing names no add-on and no credit, in its text or its slider data', () => {
    const html: string = renderPricingV2Page({ free: FREE_STEP, steps: PRO_STEPS, talkTo: TALK_TO_US, words: PRICING_WORDS });
    const text = visibleText(html);
    expect(text.match(ADD_ON)?.[0] ?? null, 'an add-on on /pricing').toBeNull();
    expect(text.match(CREDIT)?.[0] ?? null, 'a credit on /pricing').toBeNull();
    const ladder = html.match(/<script type="application\/json" id="v2-ladder">(.*?)<\/script>/s)![1]!;
    expect(ladder).not.toMatch(/credit/i);
  });

  it('the billing payload under v2 carries no credit figure, pack, top-up or credit price', () => {
    const step = { visits: 10_000, credits_per_month: 12_000 };
    const raw = {
      plan: { key: 'pro', credits_per_month: 12_000 },
      tiers: [{ key: 'pro', credits_per_month: 12_000, steps: [step] }] as unknown as RawTier[],
      credits: { remaining: 9_000, used: 3_000 },
      pack: { usd: 10, credits: 5_000 },
      prices: [{ action: 'brief', credits: 250 }],
    };
    const out = v2Billing(raw, null, null);
    const leaks: string[] = [];
    const walk = (v: unknown, at: string) => {
      if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) {
        if (/credit|pack|top_?up/i.test(k) && x !== null && !(Array.isArray(x) && x.length === 0)) leaks.push(`${at}.${k}`);
        walk(x, `${at}.${k}`);
      }
    };
    walk(out, 'billing');
    expect(leaks).toEqual([]);
    expect(out.prices).toEqual([]);
  });

  // guard: CVL-448 (a) — the credit pack (CreditsPack.jsx) is deleted, switch or not, so the room draws none at all.
  it('the billing room draws no credit pack (BillingGrid)', () => {
    const grid = readFileSync(fileURLToPath(new URL('../../web/src/dashboard/components/BillingGrid.jsx', import.meta.url)), 'utf8');
    expect(grid).not.toContain('CreditsPack');
  });
});
