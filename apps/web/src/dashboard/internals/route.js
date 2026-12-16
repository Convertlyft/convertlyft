// Hash-URL routing: #/<page>?ws=&range=&from=&to=&compare=&path=&device=&session=&day=&event=&github=&reason=
// Pure parse/format so refresh, Back, and bookmarks reproduce the exact view.
// Defaults are omitted from the URL to keep it short.

import { askEnabled } from './askSwitch';

export const RANGE_KEYS = ['today', 'yesterday', '7d', '14d', '30d', '60d', 'live', 'custom'];

// The range a page opens on when the URL names none: the last 7 days (owner, 10 Nov 2026,
// [removed when published: a note that named a real site or a private business detail]
// 30 and 60 days are a pick away. 'live' is still a range — Since <the day the site was
// added> — but it is chosen, not assumed, because it reads the whole history.
export const DEFAULT_RANGE = '7d';

// Funnels opens on the last 30 days (owner, 2026-10-05, fix batch m3–4): it
// counts live on every edit, and caps at 90. A range somebody picked still
// travels from page to page (routeTo); only the unpicked default changes.
const PAGE_DEFAULT_RANGE = { funnels: '30d' };
export const defaultRangeOf = (page) => PAGE_DEFAULT_RANGE[page] ?? DEFAULT_RANGE;

// CVL-388 S7: the filter bar's own keys (beside range and compare). They follow you from room
// to room; every other param belongs to the room it was set in. Values outside these are dropped.
export const FILTER_VALUES = { devices: ['phones', 'computers'] };
const FILTER_KEYS = ['devices', 'sources'];
const SOURCE_RE = /^[a-z][a-z0-9_-]{0,31}$/; // a channel key (analyticsModel CHANNELS); rooms check the name

/** The route for going to `page`: the range and the filter bar come along (the range unless it
 *  was only the page we left's default, in which case it is the next page's). */
export function routeTo(cur, page, params) {
  const rangeKey = cur.rangeKey === defaultRangeOf(cur.page) ? defaultRangeOf(page) : cur.rangeKey;
  const carried = Object.fromEntries(FILTER_KEYS.filter((k) => cur.params?.[k]).map((k) => [k, cur.params[k]]));
  return { ...cur, page, params: { ...carried, ...(params ?? {}) }, rangeKey };
}

// Extra params a page may carry (deep-link filters; github/reason carry the
// connect callback's outcome onto the channels page; error/seen carry the
// sign-in gate's refusal off #/auth; area and view carry the SEO room's area
// and sub-view (S26) and `draft` the draft open inside one, so a reload comes
// back to the screen that was open; `addMarket` opens the add-a-market form
// the Market bar sends an owner to; `tab` is the SEO room's OLD key, kept
// because every saved link and every in-product deep link carries one and a
// URL has no migration;
// focus the issue id an overview action deep-links to inside that tab, and
// market the SEO market — country, language and device — every SEO tab reads
// and writes. The market is here rather than in a component's state because it
// decides what is BOUGHT: it was state, so switching from Rank tracking to
// Keyword research dropped it and research was then bought in whatever locale
// the server fell back to, with nothing on screen saying so).
// checkout/checkout_session carry Stripe's redirect back onto the billing page.
// The Stripe id is `checkout_session` and NOT `session` on purpose: auth.js
// reads a raw-hash `session` as the OAuth token to sign in with, so a `cs_...`
// parked under that name would be handed to the sign-in gate as a credential.
// Anything else is dropped.
// for/mode carry an invite page's state (TEAM-INVITES S5): `for` is the address a
// wrong-address sign-in was refused for, `mode=signup` the invite's sign-up form.
// issue is the Errors room's open error (its fingerprint): the room shows that one error's page.
// at is the moment a recording opens on (Replays, an event key such as dead_click).
// channel is the Sessions filter an Analytics channel row opens with (#/sessions?channel=paid).
// funnel is the Funnels room's open funnel (its id), so a reload, Back and a link open it.
// section is the Settings section a page sends someone to (team, site, kept-out).
// connect is the provider a link into Connections is about (Home's Search Console step, SEO):
// that row is outlined and its Connect is the page's one contained button.
// finding is the What to do finding a recording was opened from (its stableKey): Replays names it above the player.
// country, didnt, replay and sort are the rest of the Sessions list's state (redesign,
// app audit 2026-09-30): with view, event, path, channel, device and session, a
// filtered list and its open visit can be shared and reloaded.
const EXTRA_KEYS = ['path', 'device', 'session', 'day', 'event', 'github', 'reason', 'error', 'seen', 'tab', 'area', 'view', 'draft', 'addMarket', 'focus', 'market', 'checkout', 'checkout_session', 'for', 'mode', 'review', 'issue', 'at', 'channel', 'funnel', 'section', 'connect', 'finding', 'country', 'didnt', 'replay', 'sort',
  // SEO room rebuild (2026-10-07): a room screen's filters, page and open item live in the URL
  // (shareable, Back-safe): kw = keyword detail, brief = the open brief, pg = page filter.
  'kw', 'brief', 'lane', 'q', 'src', 'intent', 'money', 'gap', 'act', 'cursor', 'period', 'pg', 'unmapped',
  // CVL-388 S38: Keywords' Tracked tile (tracked=1) was dropped from the URL, so the tile did nothing.
  'tracked',
  // CVL-388 S26: Opportunities shows one item per page; all=1 is every stored search (the table).
  'all',
  // CVL-482 1.1: the page a "Refresh this page" brief is locked to (lock=<its address>).
  'lock',
  // [removed when published: a note that named a real site or a private business detail]
  'cols',
  // CVL-482 3.3: Competitors' "Hidden (N)" opened (dismissed=1); all=1 above is its "Show all".
  'dismissed',
  // CVL-482 3.6: the competitor audit open on Competitors (audit=<its crawl id>); without it Open audit did nothing.
  'audit',
  // CVL-388 S7: the filter bar (FILTER_KEYS).
  'devices', 'sources',
  // PT21: the Site audit's Issues grouped by page type, and its page type filter.
  'group', 'ptype',
  // E10 (SPEED-SCALE-BUILD): a report's "recorded visits behind this" opens Replays with these.
  'segment', 'fingerprint',
  // F6: a heatmap element's "Watch the N sessions that clicked this".
  'el',
  // Q35: the plan picked on /pricing, which Billing opens its change summary on (internals/plan-pick.js).
  'plan', 'interval', 'visits',
  // CVL-388 S9-4: Site audit showing only a to-do's problems (?only=<ids>); Funnels opened on a step pair (?steps=a>b).
  'only', 'steps',
  // CVL-388 S9-3: What to do opens its "Add a to-do" form (?add=1).
  'add',
  // CVL-388: Heatmaps opened from a "nothing people follow is a way to act" to-do outlines the ways to act (?show=actions).
  'show',
  // Page types (PT8): the card whose table is open, and its "Group by folder".
  'type', 'group',
  // QA-114: a to-do's "Watch these visits" opens the newest match (open=first), on a phone as on a computer.
  'open',
  // CVL-388 S15b: the page whose Page detail is open, over any room (a path on the site).
  'page',
  // CVL-889 S5: Visits opened on a funnel step's "Who stopped here?" (the step, with the funnel's steps and device).
  'stop', 'fdevice'];

const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
const WS_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The site a URL with no ?ws= lands on: the one this browser was last on (shell/boot-hint.js)
 *  while it is still one of the user's, else the roster's first. */
export function landingWs(workspaceIds, lastWs) {
  return lastWs && workspaceIds.includes(lastWs) ? lastWs : (workspaceIds[0] ?? null);
}

/** parseRoute's context for a loaded roster: its ids and the site a ws-less URL lands on. */
export function routeCtxFor(workspaces, lastWs) {
  const workspaceIds = workspaces.map((w) => w.id);
  return { defaultWs: landingWs(workspaceIds, lastWs), workspaceIds };
}

/** CVL-388 S9-3: the Tasks board folded into What to do (an owner's own to-do), the Alerts tab into Settings.
 *  S15b: Journeys into Traffic › Pages; its picked page (`path`) opens as that page's Page detail (`page`). */
const MOVED = {
  tasks: { page: 'insights', params: {} },
  alerts: { page: 'settings', params: { section: 'alerts' } },
  paths: { page: 'analytics', params: { tab: 'pages' }, keep: { path: 'page', group: 'group' } },
};
// ?page= is a path on the site, as /page-detail takes it (server.mjs pageParam).
const isPagePath = (p) => p.startsWith('/') && p.length <= 1024;

export function parseRoute(hash, { defaultWs, workspaceIds }) {
  // compare: null = no explicit choice — the page default applies (on when a
  // full prior window exists). 1/0 are the user's persisted toggle.
  const out = { page: 'home', ws: defaultWs, rangeKey: DEFAULT_RANGE, fromIso: null, toIso: null, compare: null, params: {} };
  const h = (hash ?? '').replace(/^#\/?/, '');
  if (!h) return out;
  const [pagePart, queryPart] = h.split('?');
  if (pagePart) out.page = decodeURIComponent(pagePart);
  // Ask is switched off (askSwitch.js): a bookmarked #/ask lands on Home
  // rather than on a chat nothing else links to.
  if (out.page === 'ask' && !askEnabled()) out.page = 'home';
  // CVL-388 S9-3: retired rooms answer as their new home (journey J4: an old link is never a dead end).
  const moved = MOVED[out.page];
  out.rangeKey = defaultRangeOf(out.page);
  const q = new URLSearchParams(queryPart ?? '');
  const ws = q.get('ws');
  // The roster arrives from the server, so at first parse there is nothing to
  // check membership against and shape is all we have. Once it has loaded,
  // membership narrows it and an id that is not ours falls back to the default.
  // The list used to be a build-time constant, which meant a URL for a real
  // workspace missing from it was silently redirected to someone else's.
  if (ws && (workspaceIds?.length ? workspaceIds.includes(ws) : WS_RE.test(ws))) out.ws = ws;
  // A link naming a site that is not ours (a seat removed, a link meant for
  // someone else): marked so the shell can say it is showing another site.
  else if (ws && workspaceIds?.length) out.wsRefused = true;
  const range = q.get('range');
  if (range && RANGE_KEYS.includes(range)) out.rangeKey = range;
  const from = q.get('from');
  const to = q.get('to');
  if (out.rangeKey === 'custom') {
    if (ISO_RE.test(from ?? '') && ISO_RE.test(to ?? '')) {
      out.fromIso = from;
      out.toIso = to;
    } else {
      out.rangeKey = defaultRangeOf(out.page); // custom without valid dates falls back
    }
  }
  const cmp = q.get('compare');
  if (cmp === '1') out.compare = true;
  else if (cmp === '0') out.compare = false;
  for (const k of EXTRA_KEYS) {
    const v = q.get(k);
    if (v) out.params[k] = v;
  }
  if (moved) {
    const kept = Object.entries(moved.keep ?? {}).filter(([from]) => out.params[from]).map(([from, to]) => [to, out.params[from]]);
    out.page = moved.page;
    out.params = { ...moved.params, ...Object.fromEntries(kept) };
    out.moved = true; // the shell rewrites the address to the new home (Dashboard settleRoute)
  }
  if (out.params.devices && !FILTER_VALUES.devices.includes(out.params.devices)) delete out.params.devices;
  if (out.params.sources && !SOURCE_RE.test(out.params.sources)) delete out.params.sources;
  if (out.params.page && !isPagePath(out.params.page)) delete out.params.page;
  // ?day=YYYY-MM-DD is shorthand for a single-day custom range (digest deep links).
  if (out.params.day && ISO_RE.test(out.params.day) && out.rangeKey !== 'custom') {
    out.rangeKey = 'custom';
    out.fromIso = out.params.day;
    out.toIso = out.params.day;
  }
  return out;
}

export function formatRoute({ page, ws, rangeKey, fromIso, toIso, compare, params }, { defaultWs }) {
  const q = new URLSearchParams();
  // CVL-388 S9-4 (live audit: 134/136 landings had no ws=): the site is always in the address, so a
  // shared link or a reload opens the same site, never the reader's own default.
  if (ws) q.set('ws', ws);
  if (rangeKey && rangeKey !== defaultRangeOf(page)) q.set('range', rangeKey);
  if (rangeKey === 'custom' && fromIso && toIso) {
    q.set('from', fromIso);
    q.set('to', toIso);
  }
  if (compare === true) q.set('compare', '1');
  else if (compare === false) q.set('compare', '0');
  for (const k of EXTRA_KEYS) {
    if (params?.[k]) q.set(k, params[k]);
  }
  const query = q.toString();
  return `#/${encodeURIComponent(page ?? 'home')}${query ? `?${query}` : ''}`;
}
