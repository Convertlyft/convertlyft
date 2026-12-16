// CVL-482 3.2 / 3.3 (?seo=columns): Rankings with 7 tracked competitors — 5 columns (pins first, then the highest
// scores; `cols` in the read swaps them, as the server does), the rest under "Also tracked" — and Competitors as the
// tracked list: the account's allowance (used here and on other sites), suggestions sharing 2+ buying searches, the
// rest behind "Show all", and a dismissed site under "Hidden (1)". Demo data only (fixtures/demo.js rules).
const LOC = 2840;
const SITE = 'https://demo-store.example';
const seoState = () => new URLSearchParams(globalThis.location?.search ?? '').get('seo');

// Tracked, in the read's order: pins first, then by score.
const TRACKED = [
  { domain: 'linenhouse-rival.example', pinned: true, score: 1081 },
  { domain: 'the-linen-company-online.example', pinned: true, score: 220 },
  { domain: 'tablecloth-store.example', pinned: false, score: 912 },
  { domain: 'home-textiles-direct.example', pinned: false, score: 640 },
  { domain: 'napkinworld.example', pinned: false, score: 515 },
  { domain: 'bedding-and-table.example', pinned: false, score: 300 },
  { domain: 'flaxandco.example', pinned: false, score: 120 },
];
const POS = {
  'linen napkins': [4, { 'linenhouse-rival.example': 2, 'tablecloth-store.example': 7, 'napkinworld.example': 2, 'bedding-and-table.example': 9 }],
  'cotton table runner': [1, { 'linenhouse-rival.example': 3, 'home-textiles-direct.example': 6, 'flaxandco.example': 5 }],
  'washable tablecloth': [8, { 'tablecloth-store.example': 1, 'the-linen-company-online.example': 4 }],
};

function columns(cols) {
  const asked = String(cols ?? '').split(',').filter(Boolean);
  const out = [];
  for (const d of asked) { const r = TRACKED.find((x) => x.domain === d); if (r && !out.includes(r)) out.push(r); }
  for (const r of TRACKED) if (!out.includes(r)) out.push(r);
  return out.slice(0, 5).map((r) => r.domain);
}

function rank(url) {
  const used = columns(url.searchParams.get('cols'));
  const rows = Object.entries(POS).map(([keyword, [position, at]]) => ({
    keyword, position, delta: 0, url: `${SITE}/collections/${keyword.replace(/ /g, '-')}`, checkedOn: '2026-10-11', volume: 880, difficulty: 22,
    gscAvgPosition: null, features: [], neverFound: null, source: 'manual', addedAt: '2026-09-01', rivalsCheckedTo: 10,
    rivals: Object.fromEntries(used.map((d) => [d, at[d] ?? null])),
    rivalUrls: Object.fromEntries(used.filter((d) => at[d] != null).map((d) => [d, `https://${d}/${keyword.replace(/ /g, '-')}`])),
  }));
  return {
    rows, rivals: used, alsoTracked: TRACKED.filter((r) => !used.includes(r.domain)).map((r) => ({ domain: r.domain, pinned: r.pinned })),
    rivalsScoredAt: '2026-10-11T02:40:00Z', rivalsNotSeen: [], rivalsPending: false, total: rows.length, next: null, earlier: [], bandsSeries: [], checks: 1,
    meta: { locationCode: LOC, device: 'desktop', schedule: 'daily', lastCheck: '2026-10-11', nextCheck: '2026-10-12' },
    checkNow: { locationCode: LOC, languageCode: 'en', device: 'desktop', keywords: rows.length },
  };
}

const row = (domain, score, sharedMoney, state, extra = {}) => ({
  domain, label: 'business', score, sharedMoney, ofMoney: 19, top3: sharedMoney > 3 ? 1 : 0, state, used: state === 'pinned' || state === 'auto', notSeen: false,
  reason: `ranks on ${sharedMoney} of your 19 money keywords`, ...extra,
});
const competitors = {
  market: LOC, lane: 'business', basedOn: 19, refreshedAt: '2026-10-01T05:00:00Z', scoredAt: '2026-10-11T02:40:00Z', laneCounts: { authority: 1 }, nothingFound: null, hiddenUnrelated: 0,
  allowance: { limit: 10, used: 9, here: 7 },
  rows: [
    ...TRACKED.map((t) => row(t.domain, t.score, t.pinned ? 2 : 4, t.pinned ? 'pinned' : 'auto')),
    row('linen-and-loom-marketplace.example', 410, 3, 'none'),
    row('cushion-cover-shop.example', 160, 2, 'none'),
    row('quilts-only.example', 90, 1, 'none'),
    row('one-search-only.example', null, 1, 'none'),
    row('dismissed-rival.example', 380, 3, 'dismissed', { dismissUntil: '2027-04-09T00:00:00Z' }),
  ],
};

// What this page changed (Pin, Dismiss, Show again, their Undo), so the next read keeps it, as the server does.
const changed = new Map();

/** The ?seo=columns answer for a read, or undefined to fall through to the other states. */
export function columnsOnly(route, url) {
  if (seoState() !== 'columns') return undefined;
  if (route === 'rank') return rank(url);
  if (route === 'competitors') {
    return { ...competitors, rows: competitors.rows.map((r) => (changed.has(r.domain) ? { ...r, state: changed.get(r.domain), used: ['pinned', 'auto'].includes(changed.get(r.domain)) } : r)) };
  }
  return undefined;
}

/** POST /seo/action set-competitor-state under ?seo=columns: kept for the next read, and recorded for the test. */
export function columnsWrite(b) {
  if (seoState() !== 'columns' || b.action !== 'set-competitor-state') return undefined;
  (globalThis.__seoActions ??= []).push(`set-competitor-state:${b.domain}:${b.state}`);
  changed.set(b.domain, b.state);
  return { ok: true };
}
