// The Friction room (#/friction) for demo-store: GET /friction, in the shape apps/web/friction-sql.mjs
// FRICTION_SQL builds (the `blob` apps/web/server.mjs serves). See fixtures/demo.js for the rules: demo data only.
//
// The room's default 60 days (Aug 14 – Oct 12): `sessions` is the /analytics visit count for the same window
// (fixtures/analytics.js), the linen shirt's dead clicks are the heat map's (fixtures/heatmaps.js: the size guide
// link, both devices), and every Watch sample is a recorded visit from fixtures/replays.js or fixtures/sessions.js.
// Another window scales by its days. ?event narrows the LIST to one kind; totals and the series never move with it.

const daysIn = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
/** A wavy daily series of n days that sums to exactly `total`. */
function spread(n, total, seed) {
  const raw = Array.from({ length: n }, (_, i) => 1 + 0.4 * Math.sin((i + seed) / 2.7));
  const sum = raw.reduce((a, x) => a + x, 0);
  const out = raw.map((x) => Math.floor((x / sum) * total));
  out[n - 1] += total - out.reduce((a, x) => a + x, 0);
  return out;
}

// One page: [path, pageviews, devices, countries, dead part, rage part]. Visits per page are the union of its two parts.
const dead = (n, visits, recorded, on, off, sig, text, top, distinct, samples) => ({
  n, visits, recorded, onControls: on, offControls: off, unknownControls: n - on - off,
  topElement: { sig, text, n: top }, distinctElements: distinct, samples,
});
const rage = (n, visits, recorded, samples) => ({ n, visits, recorded, samples });
const PAGES = [
  { path: '/products/linen-shirt', visits: 640, pageviews: 9_900, devices: { mobile: 450, desktop: 190 }, countries: { AE: 470, SA: 110, GB: 35, KW: 25 },
    dead: dead(804, 587, 410, 690, 82, 'a.size-guide', 'Size guide', 587, 4, ['demo-rec-01048', 'demo-rec-00900', 'demo-rec-00789']),
    rage: rage(134, 100, 71, ['demo-rec-01048', 'demo-rec-00937']) },
  { path: '/search', visits: 205, pageviews: 1_300, devices: { mobile: 161, desktop: 44 }, countries: { AE: 168, SA: 37 },
    dead: dead(118, 74, 52, 96, 14, 'button.search__submit', 'Search', 61, 3, ['demo-v-3']),
    rage: rage(178, 138, 96, ['demo-v-1', 'demo-v-3']) },
  { path: '/cart', visits: 188, pageviews: 3_900, devices: { mobile: 129, desktop: 59 }, countries: { AE: 141, SA: 47 },
    dead: dead(163, 121, 84, 128, 27, 'button.cart__update', 'Update', 77, 4, ['demo-rec-01011', 'demo-rec-00752']),
    rage: rage(88, 79, 51, ['demo-rec-01011', 'demo-rec-00752']) },
  { path: '/checkout', visits: 151, pageviews: 2_600, devices: { mobile: 118, desktop: 33 }, countries: { AE: 104, SA: 31, KW: 16 },
    dead: dead(97, 70, 48, 81, 9, 'button.checkout__continue', 'Continue to shipping', 52, 2, ['demo-rec-00863']),
    rage: rage(107, 96, 61, ['demo-rec-00863']) },
  { path: '/', visits: 97, pageviews: 13_000, devices: { mobile: 71, desktop: 26 }, countries: { AE: 78, SA: 19 },
    dead: dead(121, 97, 58, 12, 101, 'img.hero__image', null, 64, 3, ['demo-rec-00974', 'demo-rec-00678']),
    rage: null },
  { path: '/products/cotton-chinos', visits: 64, pageviews: 2_100, devices: { mobile: 47, desktop: 17 }, countries: { AE: 52, SA: 12 },
    dead: dead(79, 64, 0, 70, 6, 'button.swatch', 'Navy', 41, 2, []),
    rage: null },
];
// Distinct visits across pages (one visit can be stuck on two), and the dead clicks something answered.
const TOTALS = { visitsAny: 1_214, visitsDead: 968, visitsRage: 389, answeredDead: 610 };
const OUTBOUND = [
  { href: 'https://instagram.example/demo-store', n: 41, path: '/' },
  { href: 'https://pinterest.example/demo-store', n: 17, path: '/products/linen-shirt' },
];

function friction(url) {
  const from = url.searchParams.get('from') ?? '2026-08-14';
  const to = url.searchParams.get('to') ?? '2026-10-12';
  const event = url.searchParams.get('event') || null;
  const days = daysIn(from, to);
  const k = days / 60;
  const s = (n) => Math.round(n * k);
  const part = (p) => p && {
    ...p, n: s(p.n), visits: s(p.visits), recorded: s(p.recorded),
    ...('onControls' in p ? { onControls: s(p.onControls), offControls: s(p.offControls), unknownControls: s(p.n) - s(p.onControls) - s(p.offControls), topElement: { ...p.topElement, n: s(p.topElement.n) } } : {}),
  };
  const pages = PAGES.map((p) => ({ ...p, dead: part(p.dead), rage: part(p.rage) }));
  const deadN = pages.reduce((a, p) => a + p.dead.n, 0);
  const rageN = pages.reduce((a, p) => a + (p.rage?.n ?? 0), 0);
  // `event` narrows the list: each page counts only that kind's visits and clicks, and the other part is gone.
  const listed = pages
    .map((p) => {
      if (!event) return { ...p, visits: s(p.visits), clicks: p.dead.n + (p.rage?.n ?? 0), pageviews: s(p.pageviews) };
      const own = event === 'dead_click' ? p.dead : p.rage;
      if (!own) return null;
      return { ...p, visits: own.visits, clicks: own.n, pageviews: s(p.pageviews), dead: event === 'dead_click' ? p.dead : null, rage: event === 'rageclick' ? p.rage : null };
    })
    .filter(Boolean)
    .sort((a, b) => b.visits - a.visits || b.clicks - a.clicks || a.path.localeCompare(b.path))
    .map(({ path, visits, clicks, pageviews, dead: d, rage: r, devices, countries }) => ({
      path, visits, clicks, pageviews, dead: d, rage: r,
      devices: Object.fromEntries(Object.entries(devices).map(([key, n]) => [key, s(n)])),
      countries: Object.fromEntries(Object.entries(countries).map(([key, n]) => [key, s(n)])),
    }));
  return {
    at: '09:30',
    sessions: s(18_400),
    totals: {
      dead: deadN, rage: rageN, visitsAny: s(TOTALS.visitsAny), visitsDead: s(TOTALS.visitsDead), visitsRage: s(TOTALS.visitsRage),
      pages: PAGES.length, answeredDead: s(TOTALS.answeredDead),
    },
    list: { event, total: listed.length, pages: listed },
    daily: [{ key: 'dead_click', daily: spread(days, deadN, 0) }, { key: 'rageclick', daily: spread(days, rageN, 3) }],
    outbound: OUTBOUND.map((o) => ({ ...o, n: s(o.n) })),
  };
}

export const routes = {
  'GET /friction': friction,
};
