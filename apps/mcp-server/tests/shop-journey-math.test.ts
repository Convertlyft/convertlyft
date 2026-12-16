/**
 * CVL-474: the pure arithmetic behind the shop-journey reads — the Poisson tail and its tiers, the page-type
 * baselines, the checkout value buckets, the search-term privacy gate and the traffic rows. Synthetic numbers only.
 */
import { describe, expect, it } from 'vitest';
import {
  autoWidth, bucketCheckouts, fitDays, pageBaselines, poissonTail, shownTerm, tierOf, trafficRows, viewedAgainst,
} from '../lib/tools/shop-journey-math';

describe('poissonTail', () => {
  it('matches hand-worked values', () => {
    // λ = 2: P(X ≤ 0) = e^-2, P(X ≥ 5) = 1 - P(X ≤ 4).
    const t0 = poissonTail(0, 2);
    expect(t0.below).toBeCloseTo(Math.exp(-2), 10);
    expect(t0.above).toBeCloseTo(1, 10);
    const p4 = Math.exp(-2) * (1 + 2 + 2 + 4 / 3 + 2 / 3);
    expect(poissonTail(5, 2).above).toBeCloseTo(1 - p4, 10);
    expect(poissonTail(4, 2).below).toBeCloseTo(p4, 10);
  });

  it('stays finite and ordered for large expectations', () => {
    const t = poissonTail(400, 500);
    expect(t.below).toBeGreaterThan(0);
    expect(t.below).toBeLessThan(1e-4);
    expect(t.above).toBeCloseTo(1, 4);
    // The two tails overlap at the observed count: below + above = 1 + P(X = k).
    expect(t.below + t.above).toBeGreaterThan(1);
    const mid = poissonTail(500, 500);
    expect(mid.below).toBeGreaterThan(0.5);
    expect(mid.above).toBeGreaterThan(0.48);
  });

  it('expected 0: nothing is surprising below, anything above is certain-impossible', () => {
    expect(poissonTail(0, 0)).toEqual({ below: 1, above: 1 });
    expect(poissonTail(2, 0).above).toBe(0);
  });
});

describe('tierOf', () => {
  it('strong_below needs <1% and at least 5 expected', () => {
    expect(tierOf(0, 6)).toMatchObject({ tier: 'strong_below' });
    // e^-4.6 ≈ 0.01: 0 of 4.6 is under 1% but expected is under 5, so it is watch_below.
    expect(tierOf(0, 4.7)).toMatchObject({ tier: 'watch_below' });
  });

  it('watch_below needs <5% and at least 3 expected', () => {
    expect(tierOf(0, 3.2)).toMatchObject({ tier: 'watch_below' });
    expect(tierOf(0, 2.9)).toMatchObject({ tier: null });
    expect(tierOf(4, 6)).toMatchObject({ tier: null });
  });

  it('the thresholds are inclusive: 5 expected is enough for strong_below, 3 for watch_below', () => {
    // e^-5 ≈ 0.0067 and e^-3 ≈ 0.0498.
    expect(tierOf(0, 5)).toMatchObject({ tier: 'strong_below' });
    expect(tierOf(0, 3)).toMatchObject({ tier: 'watch_below' });
  });

  it('above is the high side under 1%', () => {
    expect(tierOf(9, 2)).toMatchObject({ tier: 'above' });
    expect(tierOf(4, 2)).toMatchObject({ tier: null });
  });

  it('chance is the tail on the side the page fell, rounded', () => {
    const low = tierOf(0, 6);
    expect(low.chance).toBeCloseTo(Math.round(Math.exp(-6) * 1e4) / 1e4, 10);
    expect(tierOf(3, 3).chance).toBeNull();
  });
});

describe('pageBaselines', () => {
  const typeOf = (p: string) => (p.startsWith('/products/') ? 'product' : p === '/' ? 'home' : p.startsWith('/collections/') ? 'category_listing' : null);
  const rows = [
    { path: '/', visits: 1000, converted: 20 },
    { path: '/products/a', visits: 400, converted: 0 },
    { path: '/products/b', visits: 400, converted: 24 },
    { path: '/products/c', visits: 200, converted: 6 },
    { path: '/collections/x', visits: 20, converted: 1 },
    { path: '/about-us', visits: 50, converted: 0 },
  ];

  it('one baseline per landing page type: sum of converted over sum of visits', () => {
    const out = pageBaselines(rows, typeOf, { minVisits: 30, type: null });
    const product = out.types.find((t) => t.type === 'product')!;
    expect(product).toMatchObject({ visits: 1000, converted: 30, pages: 3, rate: 0.03 });
    const home = out.types.find((t) => t.type === 'home')!;
    expect(home).toMatchObject({ visits: 1000, converted: 20, rate: 0.02 });
  });

  it('a type under 30 visits has no rate, and its pages are not judged', () => {
    const out = pageBaselines(rows, typeOf, { minVisits: 1, type: null });
    expect(out.types.find((t) => t.type === 'category_listing')).toMatchObject({ visits: 20, rate: null });
    expect(out.pages.find((p) => p.path === '/collections/x')).toMatchObject({ expected: null, chance: null, tier: null });
  });

  it('pages get expected = visits × their type rate, and the tier from the Poisson tail', () => {
    const out = pageBaselines(rows, typeOf, { minVisits: 30, type: null });
    const a = out.pages.find((p) => p.path === '/products/a')!;
    expect(a).toMatchObject({ visits: 400, converted: 0, expected: 12, tier: 'strong_below' });
    const b = out.pages.find((p) => p.path === '/products/b')!;
    expect(b).toMatchObject({ expected: 12, tier: 'above' });
    // Flagged pages first.
    expect(out.pages.slice(0, 2).map((p) => p.tier).sort()).toEqual(['above', 'strong_below']);
  });

  it('min_visits drops thin pages from the list but never from the baseline', () => {
    const out = pageBaselines(rows, typeOf, { minVisits: 300, type: null });
    expect(out.pages.map((p) => p.path).sort()).toEqual(['/', '/products/a', '/products/b']);
    expect(out.types.find((t) => t.type === 'product')).toMatchObject({ visits: 1000, converted: 30 });
  });

  it('a page with no type is listed without a judgement; type narrows the pages and the types', () => {
    const all = pageBaselines(rows, typeOf, { minVisits: 30, type: null });
    expect(all.pages.find((p) => p.path === '/about-us')).toMatchObject({ type: null, expected: null, tier: null });
    expect(all.untyped).toEqual({ pages: 1, visits: 50, converted: 0 });
    const only = pageBaselines(rows, typeOf, { minVisits: 30, type: 'product' });
    expect(only.types.map((t) => t.type)).toEqual(['product']);
    expect(only.pages.every((p) => p.type === 'product')).toBe(true);
  });

  it('visits with no landing page recorded are untyped, never typed by the lookup and never listed', () => {
    // pagePathKey('') is '/', so a lookup would call them home.
    const blank = [...rows, { path: '', visits: 60, converted: 5 }];
    const out = pageBaselines(blank, (p) => (p === '' ? 'home' : typeOf(p)), { minVisits: 1, type: null });
    expect(out.types.find((t) => t.type === 'home')).toMatchObject({ visits: 1000, converted: 20 });
    expect(out.untyped).toEqual({ pages: 1, visits: 110, converted: 5 });
    expect(out.pages.some((p) => p.path === '')).toBe(false);
  });

  it('a page’s own rate is null under 30 visits', () => {
    const out = pageBaselines(rows, typeOf, { minVisits: 1, type: null });
    expect(out.pages.find((p) => p.path === '/collections/x')).toMatchObject({ rate: null });
    expect(out.pages.find((p) => p.path === '/about-us')).toMatchObject({ rate: 0 });
  });
});

describe('viewedAgainst: a page viewed anywhere, against the whole site', () => {
  it('expected = its visits × the site’s rate, with the same tiers as a landing page', () => {
    expect(viewedAgainst({ visits: 1000, converted: 50 }, { visits: 200, converted: 0 }))
      .toMatchObject({ visits: 200, converted: 0, rate: 0, expected: 10, tier: 'strong_below' });
    expect(viewedAgainst({ visits: 1000, converted: 50 }, { visits: 200, converted: 10 })).toMatchObject({ expected: 10, chance: null, tier: null });
  });

  it('a site under 30 visits has no rate, so nothing is expected or judged', () => {
    expect(viewedAgainst({ visits: 20, converted: 5 }, { visits: 10, converted: 1 })).toMatchObject({ rate: null, expected: null, chance: null, tier: null });
  });
});

describe('checkout value buckets', () => {
  it('auto width is 25, 50 or 100 for ordinary carts, wider only for big-unit currencies', () => {
    expect(autoWidth([10, 40, 80, 120, 150])).toBe(25);
    expect(autoWidth([100, 300, 500, 550])).toBe(50);
    expect(autoWidth([400, 900, 1100])).toBe(100);
    expect(autoWidth([20_000, 40_000, 90_000])).toBeGreaterThan(100);
    expect(autoWidth([])).toBe(25);
  });

  const rows = [
    { currency: 'AAA', value: 10, paid: false, ordered: false, visits: 20 },
    { currency: 'AAA', value: 12, paid: true, ordered: true, visits: 15 },
    { currency: 'AAA', value: 60, paid: true, ordered: false, visits: 5 },
    { currency: 'AAA', value: 60, paid: true, ordered: true, visits: 25 },
    { currency: 'AAA', value: null, paid: false, ordered: false, visits: 4 },
    { currency: 'BBB', value: 5, paid: false, ordered: false, visits: 3 },
    { currency: null, value: 7, paid: false, ordered: false, visits: 2 },
  ];

  it('per currency: checkouts, payment submissions and orders per value bucket, rates null under 30', () => {
    const out = bucketCheckouts(rows, 25);
    const aaa = out.find((c) => c.currency === 'AAA')!;
    expect(aaa).toMatchObject({ width: 25, checkouts: 69, without_value: 4 });
    expect(aaa.buckets[0]).toEqual({ from: 0, to: 25, checkouts: 35, paid: 15, orders: 15, payment_rate: 0.4286, order_rate: 0.4286 });
    expect(aaa.buckets[1]).toEqual({ from: 25, to: 50, checkouts: 0, paid: 0, orders: 0, payment_rate: null, order_rate: null });
    expect(aaa.buckets[2]).toMatchObject({ from: 50, to: 75, checkouts: 30, paid: 30, orders: 25, order_rate: 0.8333 });
    expect(out.find((c) => c.currency === 'BBB')!.buckets[0]).toMatchObject({ checkouts: 3, order_rate: null });
    expect(out.find((c) => c.currency === null)).toMatchObject({ checkouts: 2 });
  });

  it('values past the last bucket fall in an open one', () => {
    const out = bucketCheckouts([{ currency: 'AAA', value: 100_000, paid: false, ordered: false, visits: 1 },
      { currency: 'AAA', value: 3, paid: false, ordered: false, visits: 1 }], 25);
    const b = out[0]!.buckets;
    expect(b.at(-1)).toMatchObject({ to: null, checkouts: 1 });
    expect(b.length).toBeLessThanOrEqual(20);
  });

  it('a currency name that is not a three-letter code reads as not recorded', () => {
    const out = bucketCheckouts([{ currency: 'drop table', value: 3, paid: false, ordered: false, visits: 1 }], 25);
    expect(out[0]!.currency).toBeNull();
  });
});

describe('shownTerm: the search-term privacy gate', () => {
  it('lower-cases, trims and caps at 60 characters', () => {
    expect(shownTerm('  Face Serum ')).toBe('face serum');
    expect(shownTerm('x'.repeat(80))).toHaveLength(60);
  });

  it.each([
    ['an email', 'someone@example.test'],
    ['an email with spaces around', ' Someone.Name@Mail.Example '],
    ['a phone number', '+971 50 123 4567'],
    ['a phone number with dashes', '050-123-4567'],
    ['a url', 'https://shop.example/x'],
    ['a www address', 'www.example.test'],
    ['a bare domain', 'example.com'],
    ['a six-digit run', 'order 123456'],
    ['a long number', '98765432101'],
    ['a phone number in Arabic-Indic digits', '٠٥٠١٢٣٤٥٦٧'],
    ['an order number in Persian digits', 'order ۱۲۳۴۵۶'],
    ['a long number in full-width digits', '１２３４５６７'],
  ])('drops %s', (_why, term) => {
    expect(shownTerm(term)).toBeNull();
  });

  it.each(['vitamin c serum', 'spf 50', 'size 10', 'serum 30ml', '2 in 1 shampoo', 'عطر ٥٠ مل'])('keeps %s', (term) => {
    expect(shownTerm(term)).toBe(term);
  });

  it('empty after trimming is no term', () => {
    expect(shownTerm('   ')).toBeNull();
  });
});

describe('trafficRows', () => {
  const rows = [
    { k: 'AA', visits: 100, converted: 3, new_visits: 60, engaged_ms_median: 12_000 },
    { k: 'BB', visits: 40, converted: 0, new_visits: 39, engaged_ms_median: 900 },
    { k: 'CC', visits: 10, converted: 1, new_visits: 10, engaged_ms_median: 5_000 },
    { k: '', visits: 5, converted: 0, new_visits: 5, engaged_ms_median: null },
  ];

  it('rates, new-visitor share and the median are null under 30 visits', () => {
    const out = trafficRows(rows, 'country', 25);
    expect(out.rows[0]).toEqual({ key: 'AA', visits: 100, converted: 3, rate: 0.03, new_share: 0.6, engaged_ms_median: 12_000 });
    expect(out.rows.find((r) => r.key === 'CC')).toMatchObject({ rate: null, new_share: null, engaged_ms_median: null });
  });

  it('an empty key is not recorded (null), and a limit folds the rest into other', () => {
    const out = trafficRows(rows, 'country', 2);
    expect(out.rows.map((r) => r.key)).toEqual(['AA', 'BB']);
    expect(out.other).toEqual({ groups: 2, visits: 15, converted: 1, new_visits: 15 });
    expect(trafficRows(rows, 'country', 25).rows.at(-1)!.key).toBeNull();
  });

  it('hour lists all 24 hours in order, zeros included', () => {
    const out = trafficRows([{ k: '3', visits: 40, converted: 1, new_visits: 20, engaged_ms_median: 1000 }], 'hour', 25);
    expect(out.rows).toHaveLength(24);
    expect(out.rows[3]).toMatchObject({ key: '3', visits: 40 });
    expect(out.rows[0]).toMatchObject({ key: '0', visits: 0, rate: null });
    expect(out.other).toBeNull();
  });
});

describe('fitDays: how many of the most recent days one read may look through', () => {
  it('every day when the window holds no more than the budget', () => {
    expect(fitDays([5_000, 5_000, 10_000], 20_000)).toBe(3);
    expect(fitDays([0, 0, 0], 20_000)).toBe(3);
  });

  it('the most recent days whose rows fit, counted day by day', () => {
    expect(fitDays([5_000, 5_000, 5_000, 5_000, 5_000, 5_000, 5_000], 20_000)).toBe(4);
    // Rows bunched at the end (a site that started sending lately): an even spread would say 14 of 31 days.
    expect(fitDays([...Array<number>(23).fill(0), ...Array<number>(8).fill(15_000)], 60_000)).toBe(4);
  });

  it('0 when the most recent day alone is over', () => {
    expect(fitDays([3_000, 25_000], 20_000)).toBe(0);
  });
});
