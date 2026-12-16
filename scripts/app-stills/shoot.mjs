// APP STILLS — the marketing site's pictures of the app, shot from the real
// dashboard (apps/web/src/dashboard/Dashboard.jsx, mounted by main.jsx) with
// every network read answered from fixtures/ — a fictional store, "demo-store"
// (demo-store.example). Nothing there is a customer's number, domain or email,
// and nothing here talks to a server: an unmatched read answers 404 and is listed.
//
//   npm run stills                          shoot every still in SHOTS into Home Page/site
//   npm run stills -- --only funnels-desk   one still
//   npm run stills -- --probe               list the reads each room makes that fixtures/ misses
//   npm run stills -- --rooms               shoot each room in ROOMS (full page) to scratchpad/app-stills/
//     env: STILLS_ROOMS=home,errors  STILLS_WIDTH=390  STILLS_SCHEME=dark  STILLS_PORT=5199
//          STILLS_QUERY=pt=never  (the page's own query: a room's fixture state, e.g. fixtures/page-types.js)
//
// Files keep the names the pages reference; a crop's height follows the app, and
// scripts/tests/site-images.test.ts fails if a tag's width/height no longer match.
// CVL-803: an entry may shoot at `scale` (device pixels per CSS pixel; the img/ crops are 3, speed-crop 2) and cut WebP copies
// from its PNG: `webp: ['800', 'phone']` writes ….-800.webp (800 px wide) and ….-phone.webp (780 px), the sizes the
// pages' srcsets name. apps/web/tests/site-app-crops-shoot-cvl803.test.ts fails if a page names one with no entry.
// PNGs are written as 256-colour palettes (png.mjs). The clock is pinned (NOW)
// so the dates in the pictures do not move between runs. A room grows a new read
// → --probe names it → add it to that room's file in fixtures/.
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { shrinkPng } from './png.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = path.resolve(here, '../..');
const SITE = path.join(repo, 'Home Page/site');
const NOW = '2026-10-12T09:30:00+04:00';
const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;

// Rooms the harness renders (route hash after #/). The probe and --rooms walk these.
const ROOMS = (process.env.STILLS_ROOMS || 'home,insights,funnels,replays,heatmaps,errors,swaps,seo,page-types').split(',');
const QUERY = process.env.STILLS_QUERY ? `&${process.env.STILLS_QUERY}` : '';

// Funnels opens on 30 days; 7 keeps the window clear of the Aug 29 – Oct 4
// [removed when published: a note that named a real site or a private business detail]
const FUNNELS = 'funnels?range=7d';
/** The demo heatmap page (fixtures/heatmaps.js has one page with its map). */
const HEATMAP = 'heatmaps?path=%2Fproducts%2Flinen-shirt';
/** CVL-803: one error's page, the demo RangeError (fixtures/errors.js). */
const ISSUE = 'errors?issue=d3a0e1c94b7f2a3a';

const funnelReady = async (page) => {
  // CVL-388 S16 renamed both: the headline counts visits, the last step of the main funnel is "Bought".
  await page.getByText(/(people|visits) finished$/).first().waitFor({ timeout: 20000 });
  await page.getByText('Bought', { exact: true }).first().waitFor({ timeout: 20000 });
};
/** The funnel's answer: from the "N in 100 visits finished" headline to the
 *  bottom of the step table, the full width of the table. */
const funnelAnswer = (page) =>
  page.evaluate(() => {
    const table = document.querySelector('main table') ?? document.querySelector('table');
    const head = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,p,span')].find((e) => /(people|visits) finished$/.test(e.textContent.trim()));
    if (!table || !head) return null;
    const t = table.getBoundingClientRect();
    // 16 px of the card's own background on every side, so nothing touches the edge.
    const PAD = 16;
    const top = head.getBoundingClientRect().top + window.scrollY - PAD;
    return { x: Math.round(t.left - PAD), y: Math.round(top), width: Math.round(t.width + 2 * PAD), height: Math.round(t.bottom + window.scrollY - top + PAD) };
  });

// Every still the marketing pages use. A crop is a function of the page → clip.
const SHOTS = [
  { name: 'funnels-desk', file: 'app-funnels-desk.png', room: FUNNELS, ready: funnelReady, width: 1440, height: 1182 },
  { name: 'funnels-mob', file: 'app-funnels-mob.png', room: FUNNELS, ready: funnelReady, width: 390, height: 844, mobile: true },
  // 1412 wide makes the step table 1080 px, so table + padding is the 1112 the pages declare.
  { name: 'funnels-crop', file: 'stills/app-funnels-crop.png', room: FUNNELS, ready: funnelReady, width: 1412, height: 1400, crop: funnelAnswer },
  { name: 'funnels-crop-dark', file: 'stills/app-funnels-crop-dark.png', room: FUNNELS, ready: funnelReady, width: 1412, height: 1400, crop: funnelAnswer, scheme: 'dark' },
  // Design review 2026-10-16 (/product): the replay and errors cards show the real rooms, not just text.
  { name: 'replays-crop', file: 'stills/app-replays-crop.png', room: 'replays', width: 1412, height: 1000, crop: (page) => between(page, /^What to watch/, /^No finding points|^Recordings —/) },
  { name: 'errors-crop', file: 'stills/app-errors-crop.png', room: 'errors', width: 1412, height: 1400, crop: (page) => between(page, /^Your code$/, /^Ongoing$/) },
  // The tag-is-live moment: Home on the site's first day as the first visitor's page view arrives (fixtures/home.js ?home=first).
  { name: 'taglive-crop', file: 'stills/app-taglive-crop.png', room: 'home', query: 'home=first', width: 520, height: 1000, ready: (p) => p.getByLabel('Tag is live').waitFor({ timeout: 20000 }), crop: (p) => around(p, '[aria-label="Tag is live"]') },
  { name: 'taglive-crop-dark', file: 'stills/app-taglive-crop-dark.png', room: 'home', query: 'home=first', scheme: 'dark', width: 520, height: 1000, ready: (p) => p.getByLabel('Tag is live').waitFor({ timeout: 20000 }), crop: (p) => around(p, '[aria-label="Tag is live"]') },
  { name: 'heatmap-crop', file: 'stills/app-heatmap-crop.png', room: HEATMAP, width: 1412, height: 1600, crop: (page) => below(page, /^The biggest drop/, 880) },
  { name: 'heatmap-crop-dark', file: 'stills/app-heatmap-crop-dark.png', room: HEATMAP, width: 1412, height: 1600, scheme: 'dark', crop: (page) => below(page, /^The biggest drop/, 880) },
  { name: 'replays-crop-dark', file: 'stills/app-replays-crop-dark.png', room: 'replays', width: 1412, height: 1000, scheme: 'dark', crop: (page) => between(page, /^What to watch/, /^No finding points|^Recordings —/) },
  { name: 'errors-crop-dark', file: 'stills/app-errors-crop-dark.png', room: 'errors', width: 1412, height: 1400, scheme: 'dark', crop: (page) => between(page, /^Your code$/, /^Ongoing$/) },
  // CVL-787 VS7: the feature pages' "What to do" block, the real to-do list on demo data: the lost-sales and broken
  // to-dos, from "Lost sales" to the Google section (fixtures/todos.js).
  { name: 'todo-crop', file: 'stills/app-todo-crop.png', room: 'insights', width: 1412, height: 1400, crop: (page) => between(page, /^Lost sales$/, /^Found on Google$/) },
  { name: 'todo-crop-dark', file: 'stills/app-todo-crop-dark.png', room: 'insights', width: 1412, height: 1400, scheme: 'dark', crop: (page) => between(page, /^Lost sales$/, /^Found on Google$/) },
  // CVL-787 /rank-tracking: the SEO room's Rankings on the demo store with rank history (?seo=bands: the position
  // distribution draws), from its heading to the end of the tracked searches.
  { name: 'rankings-crop', file: 'stills/app-rankings-crop.png', room: 'seo?view=rank', query: 'seo=bands', width: 1412, height: 1400, crop: (page) => between(page, /^Rankings$/, /^Showing /) },
  { name: 'rankings-crop-dark', file: 'stills/app-rankings-crop-dark.png', room: 'seo?view=rank', query: 'seo=bands', width: 1412, height: 1400, scheme: 'dark', crop: (page) => between(page, /^Rankings$/, /^Showing /) },
  // CVL-388 R-S29-C01: Connect your AI. Home shows the app's panel; /developers the consent screen
  // (not a dashboard room: consent.ts renders it, see consentHtml) that replaced the 10-11 clips' last frames.
  { name: 'connect-ai-crop', file: 'stills/app-connect-ai-crop.png', room: 'connected-apps', width: 960, height: 1400, crop: (page) => between(page, /^Connect your AI$/, /^AI apps connected to/) },
  { name: 'connect-ai-crop-dark', file: 'stills/app-connect-ai-crop-dark.png', room: 'connected-apps', width: 960, height: 1400, scheme: 'dark', crop: (page) => between(page, /^Connect your AI$/, /^AI apps connected to/) },
  // CVL-787 (owner Q7, 4 Nov): /page-speed shows Site health's speed: what to fix first and the five measures (the hero),
  // then the pages with poor loads.
  { name: 'speed-crop', file: 'stills/app-speed-crop.png', room: 'health', width: 1412, height: 1600, crop: speedHero },
  { name: 'speed-crop-dark', file: 'stills/app-speed-crop-dark.png', room: 'health', width: 1412, height: 1600, scheme: 'dark', crop: speedHero },
  { name: 'speed-pages-crop', file: 'stills/app-speed-pages-crop.png', room: 'health', width: 1412, height: 1600, crop: (page) => between(page, /^Pages with poor loads$/, /^Files that didn/) },
  { name: 'speed-pages-crop-dark', file: 'stills/app-speed-pages-crop-dark.png', room: 'health', width: 1412, height: 1600, scheme: 'dark', crop: (page) => between(page, /^Pages with poor loads$/, /^Files that didn/) },
  // CVL-787 /search-console: the SEO room's Search Console view (by day, top queries), and the Overview's
  // Google numbers beside the visits and sales from search.
  { name: 'search-console-crop', file: 'stills/app-search-console-crop.png', room: 'seo?tab=search-console', width: 1412, height: 1200, crop: (page) => below(page, /^Search Console$/, 656) },
  { name: 'search-console-crop-dark', file: 'stills/app-search-console-crop-dark.png', room: 'seo?tab=search-console', width: 1412, height: 1200, scheme: 'dark', crop: (page) => below(page, /^Search Console$/, 656) },
  { name: 'seo-google-crop', file: 'stills/app-seo-google-crop.png', room: 'seo', width: 1412, height: 1400, crop: (page) => below(page, /^Google sent/, 328) },
  { name: 'seo-google-crop-dark', file: 'stills/app-seo-google-crop-dark.png', room: 'seo', width: 1412, height: 1400, scheme: 'dark', crop: (page) => below(page, /^Google sent/, 328) },
  // CVL-803: the site's img/app-*-crop screens (CVL-795 #2281, first cut by hand). Shot at 3 device px per CSS px,
  // as those were: mostly an 844 CSS px main column (2532 px; 1084 wide with the sidebar), 1024 for the wide rooms
  // (speed-crop alone was 2x, the 1265 px column).
  { name: 'img-connect-ai-crop-dark', file: 'img/app-connect-ai-crop-dark.png', room: 'connected-apps', scheme: 'dark', width: 844, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => box(p, { text: /^Connect your AI$/ }) },
  { name: 'img-error-fix-crop', file: 'img/app-error-fix-crop.png', room: ISSUE, width: 1072, height: 1600, scale: 3, webp: ['800', 'phone'], crop: (p) => box(p, { text: /^More ways to get it fixed$/ }) },
  { name: 'img-error-one-crop', file: 'img/app-error-one-crop.png', room: ISSUE, width: 1072, height: 1200, scale: 3, webp: ['800', 'phone', '2000'], crop: (p) => top(p, /^RangeError: Invalid time value$/, 664, -44) },
  { name: 'img-errors-crop', file: 'img/app-errors-crop.png', room: 'errors', width: 1264, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => between(p, /^Errors — /, /^File didn/) },
  { name: 'img-errors-worse-crop', file: 'img/app-errors-worse-crop.png', room: 'errors', width: 1256, height: 1400, scale: 3, webp: ['800', 'phone', '2000'], crop: (p) => between(p, /^Errors — /, /^Ongoing$/) },
  { name: 'img-funnels-crop', file: 'img/app-funnels-crop.png', room: FUNNELS, ready: funnelReady, width: 1438, height: 1400, scale: 3, webp: ['800', 'phone', '2000'], crop: funnelAnswer },
  { name: 'img-gsc-crop', file: 'img/app-gsc-crop.png', room: 'analytics', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => box(p, { text: /^From Google search$/ }) },
  { name: 'img-health-crop', file: 'img/app-health-crop.png', room: 'health', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => below(p, /^How fast for the typical visitor$/, 332) },
  { name: 'img-heatmap-crop', file: 'img/app-heatmap-crop.png', room: HEATMAP, width: 1264, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => below(p, /^The biggest drop/, 714) },
  { name: 'img-heatmap-desktop-crop', file: 'img/app-heatmap-desktop-crop.png', room: `${HEATMAP}&device=desktop`, width: 1264, height: 1400, scale: 3, webp: ['800', 'phone', '2000'], crop: (p) => below(p, /^Heatmaps — /, 714) },
  { name: 'img-heatmap-mouse-crop', file: 'img/app-heatmap-mouse-crop.png', room: `${HEATMAP}&device=desktop&view=move`, width: 1264, height: 1400, scale: 3, webp: ['800', 'phone'], crop: (p) => box(p, { text: /on a computer$/, pad: 0, height: 530 }) },
  { name: 'img-home-crop', file: 'img/app-home-crop.png', room: 'home', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => below(p, /^demo-store$/, 618) },
  { name: 'img-install-crop', file: 'img/app-install-crop.png', room: 'install', ready: (p) => p.getByLabel('Is it sending?').waitFor({ timeout: 20000 }), width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => box(p, { sel: '[aria-label="Is it sending?"]' }) },
  { name: 'img-live-crop', file: 'img/app-live-crop.png', room: 'live', width: 1084, height: 1200, scale: 3, webp: ['800', '2000'], crop: (p) => box(p, { text: /^Latest visits$/, height: 366 }) },
  { name: 'img-pages-crop', file: 'img/app-pages-crop.png', room: 'analytics?tab=pages', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => below(p, /^Traffic — /, 653) },
  { name: 'img-replay-player-crop', file: 'img/app-replay-player-crop.png', room: 'replays?session=demo-visit', width: 1084, height: 1600, scale: 3, webp: ['800', '2000'], crop: (p) => box(p, { text: /^Keys: Space plays/, pad: 0, height: 934 }) },
  { name: 'img-replays-crop', file: 'img/app-replays-crop.png', room: 'replays', width: 1084, height: 1400, scale: 3, webp: ['800', 'phone', '2000'], crop: (p) => box(p, { text: /^Kept clicking/, up: 1, pad: 10 }) },
  { name: 'img-replays-filters-crop', file: 'img/app-replays-filters-crop.png', room: 'replays', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => top(p, /^Recordings — /, 185, 30) },
  { name: 'img-reviews-crop', file: 'img/app-reviews-crop.png', room: 'reviews', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => top(p, /^What to fix, why/, 514, -26) },
  { name: 'img-sources-crop', file: 'img/app-sources-crop.png', room: 'analytics', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => box(p, { text: /^Where visits come from$/ }) },
  { name: 'img-speed-crop', file: 'img/app-speed-crop.png', room: 'health', width: 1505, height: 1600, scale: 2, webp: ['800', 'phone'], crop: speedHero },
  { name: 'img-speed-pages-crop', file: 'img/app-speed-pages-crop.png', room: 'health', width: 1072, height: 1600, scale: 3, webp: ['800', 'phone'], crop: (p) => box(p, { text: /^Pages with poor loads$/ }) },
  { name: 'img-stuck-crop', file: 'img/app-stuck-crop.png', room: 'friction', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => top(p, /visits \(.*\) hit a click/, 645) },
  { name: 'img-todo-crop', file: 'img/app-todo-crop.png', room: 'insights', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => below(p, /^Lost sales$/, 668) },
  { name: 'img-todo-open-crop', file: 'img/app-todo-open-crop.png', room: 'insights?focus=td-step', width: 844, height: 1200, scale: 3, webp: ['800', '2000'], crop: (p) => box(p, { sel: '[data-block="detail"]', pad: 0 }) },
  { name: 'img-tokens-crop', file: 'img/app-tokens-crop.png', room: 'developer', width: 1084, height: 1400, scale: 3, webp: ['800', '2000'], crop: (p) => box(p, { text: /^Tokens$/ }) },
  { name: 'consent', file: 'stills/app-consent.png', html: consentHtml, width: 720, height: 900, crop: consentTop },
  { name: 'consent-dark', file: 'stills/app-consent-dark.png', html: consentHtml, width: 720, height: 900, scheme: 'dark', crop: consentTop },
];

/** The consent screen's top: who asks, verified by what, and which site (the first card). */
function consentTop(page) {
  return page.evaluate(() => {
    const card = document.querySelector('section.card');
    if (!card) return null;
    return { x: 0, y: 0, width: document.documentElement.clientWidth, height: Math.round(card.getBoundingClientRect().bottom + window.scrollY + 12) };
  });
}

/** The consent screen Claude opens after Add, from today's consent.ts: the demo store, the default (read) scopes. */
async function consentHtml() {
  const { consentPage } = await server.ssrLoadModule(path.join(repo, 'apps/mcp-server/lib/oauth/consent.ts'));
  const { clientIdentity } = await server.ssrLoadModule(path.join(repo, 'apps/mcp-server/lib/oauth/client-identity.ts'));
  const { DEFAULT_SCOPES } = await server.ssrLoadModule(path.join(repo, 'apps/mcp-server/lib/oauth/request.ts'));
  const { isWriteScope } = await server.ssrLoadModule(path.join(repo, 'packages/db/src/api-tokens.ts'));
  const redirectUri = 'https://claude.ai/api/mcp/auth_callback';
  const pending = { clientId: 'cvl_oc_demo', redirectUri, scopes: DEFAULT_SCOPES, state: 's', codeChallenge: 'c', resource: null, pinnedWorkspaceId: null, userId: 'u', exp: 0 };
  return consentPage({
    origin: 'https://convertlyft.example',
    identity: clientIdentity({ clientName: 'Claude', clientHost: null, redirectUri }),
    redirectUri,
    pending,
    workspaces: [{ workspace_id: '00000000-0000-4000-8000-00000000de00', name: 'demo-store', role: 'owner', site_url: 'https://demo-store.example' }],
    token: 'demo',
    email: 'owner@demo-store.example',
  }, isWriteScope);
}

/** /page-speed's hero: what to fix first through the five measures, stopping above the next card's top edge. */
async function speedHero(page) {
  const c = await between(page, /^What to fix first$/, /^Pages with poor loads$/);
  return c && { ...c, height: c.height - 22 };
}

/** A crop around one element, 16 px of its background on every side. */
function around(page, selector) {
  return page.evaluate((sel) => {
    const e = document.querySelector(sel);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: Math.round(r.left - 16), y: Math.round(r.top + window.scrollY - 16), width: Math.round(r.width + 32), height: Math.round(r.height + 32) };
  }, selector);
}

/** CVL-803: a crop of one box: `sel` (or the card, closest to the element in main whose own text matches `text`),
 *  `up` parents higher, `pad` px of the page around it; `height` keeps only its top. */
function box(page, { text, sel = '.MuiCard-root,.MuiPaper-root', up = 0, pad = 16, height }) {
  return page.evaluate(([f, s, u, pd, h]) => {
    const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() || e.textContent.trim();
    // The innermost match: a wrapper with no text of its own reads as its children's text, and matches too.
    const hits = f ? [...document.querySelectorAll('main h1,main h2,main h3,main h4,main h5,main h6,main p,main span,main div')].filter((e) => new RegExp(f).test(own(e))) : [];
    const hit = hits.find((e) => !hits.some((o) => o !== e && e.contains(o)));
    let e = f ? hit?.closest(s) : document.querySelector(s);
    for (let i = 0; e && i < u; i++) e = e.parentElement;
    if (!e) return null;
    const r = e.getBoundingClientRect();
    const height = Math.round(h ?? r.height + 2 * pd);
    return { x: Math.round(r.left - pd), y: Math.round(r.top + window.scrollY - pd), width: Math.round(r.width + 2 * pd), height };
  }, [text?.source ?? null, sel, up, pad, height ?? null]);
}

/** CVL-803: below(), from the innermost element matching `from` (a wrapper with no text of its own matches too), moved `dy` px. */
function top(page, from, height, dy = 0) {
  return page.evaluate(([f, h, d]) => {
    const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() || e.textContent.trim();
    const hits = [...document.querySelectorAll('main h1,main h2,main h3,main h4,main h5,main h6,main p,main span,main div')].filter((e) => new RegExp(f).test(own(e)));
    const a = hits.find((e) => !hits.some((o) => o !== e && e.contains(o)));
    const main = document.querySelector('main');
    if (!a || !main) return null;
    const m = main.getBoundingClientRect();
    return { x: Math.round(m.left), y: Math.round(a.getBoundingClientRect().top + window.scrollY - 16 + d), width: Math.round(m.width), height: h };
  }, [from.source, height, dy]);
}

/** A crop of `height` px from the element whose own text matches `from`, the main column wide. */
function below(page, from, height) {
  return page.evaluate(([f, h]) => {
    const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() || e.textContent.trim();
    const a = [...document.querySelectorAll('main h1,main h2,main h3,main h4,main h5,main h6,main p,main span,main div')].find((e) => new RegExp(f).test(own(e)));
    const main = document.querySelector('main');
    if (!a || !main) return null;
    const m = main.getBoundingClientRect();
    return { x: Math.round(m.left), y: Math.round(a.getBoundingClientRect().top + window.scrollY - 16), width: Math.round(m.width), height: h };
  }, [from.source, height]);
}

/** A crop from the element whose own text matches `from` to the top of the one matching `to`, the main column's width. */
function between(page, from, to) {
  return page.evaluate(([f, t]) => {
    const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim() || e.textContent.trim();
    const all = [...document.querySelectorAll('main h1,main h2,main h3,main h4,main h5,main h6,main p,main span,main div')];
    const a = all.find((e) => new RegExp(f).test(own(e)));
    const b = all.find((e) => new RegExp(t).test(own(e)) && a && e.getBoundingClientRect().top > a.getBoundingClientRect().top);
    const main = document.querySelector('main');
    if (!a || !b || !main) return null;
    const PAD = 16;
    const m = main.getBoundingClientRect();
    const top = a.getBoundingClientRect().top + window.scrollY - PAD;
    return { x: Math.round(m.left), y: Math.round(top), width: Math.round(m.width), height: Math.round(b.getBoundingClientRect().top + window.scrollY - top) };
  }, [from.source, to.source]);
}

const server = await createServer({ configFile: path.join(here, 'vite.config.mjs') });
await server.listen();
const base = `http://127.0.0.1:${process.env.STILLS_PORT || 5199}/`;
const browser = await chromium.launch();

async function open({ room, width, height, mobile = false, scheme = 'light', ready, query, scale = 1 }) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    isMobile: mobile,
    hasTouch: mobile,
    colorScheme: scheme,
    reducedMotion: 'reduce',
  });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(NOW));
  page.on('pageerror', (e) => console.error(`  [${room}] page error: ${e.message}`));
  await page.goto(`${base}?scheme=${scheme}${query ? `&${query}` : QUERY}#/${room}`, { waitUntil: 'networkidle' });
  // Settled = no loading skeleton left (a room that never settles is shot as it is).
  await page.waitForFunction(() => document.querySelector('main') && !document.querySelector('.MuiSkeleton-root'), null, { timeout: 20000 }).catch(() => console.error(`  [${room}] still loading after 20s`));
  if (ready) await ready(page);
  await page.waitForTimeout(800);
  return { ctx, page };
}

/** A page that is not a dashboard room: its HTML, set as is (the server's own CSS travels inside it). */
async function openHtml({ html, width, height, scheme = 'light' }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: scheme, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.setContent(await html(), { waitUntil: 'load' });
  await page.waitForTimeout(300);
  return { ctx, page };
}

/** CVL-803: the WebP widths a SHOTS entry's `webp` names (the pages' srcset sizes). */
const WEBP_WIDTH = { 800: 800, phone: 780, 2000: 2000 };

/** A PNG scaled to `width` px and encoded as WebP by the browser itself (no image library in the repo). */
function toWebp(page, png, width) {
  return page.evaluate(async ([b64, w]) => {
    // Not fetch(data:…): main.jsx answers the page's fetch from fixtures/, and a data: URL is not one of them.
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], { type: 'image/png' }));
    const c = new OffscreenCanvas(w, Math.round((bmp.height * w) / bmp.width));
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await c.convertToBlob({ type: 'image/webp', quality: 0.82 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }, [png.toString('base64'), width]).then((b) => Buffer.from(b, 'base64'));
}

const missedOf = (page) => page.evaluate(() => [...new Set(window.__stillsMissed)]);

try {
  if (flag('--probe')) {
    for (const room of ROOMS) {
      const { ctx, page } = await open({ room, width: 1440, height: 900 });
      console.log(`${room}:`);
      for (const m of await missedOf(page)) console.log(`  ${m}`);
      await ctx.close();
    }
  } else if (!flag('--rooms')) {
    for (const s of SHOTS.filter((x) => !only || x.name === only)) {
      const { ctx, page } = s.html ? await openHtml(s) : await open(s);
      const out = path.join(SITE, s.file);
      let size = `${s.width}x${s.height}`;
      let shot;
      if (s.crop) {
        const clip = await s.crop(page);
        if (!clip) throw new Error(`${s.name}: the crop's region is not on screen`);
        shot = await page.screenshot({ clip, fullPage: true });
        size = `${clip.width}x${clip.height}`;
      } else {
        shot = await page.screenshot({ fullPage: Boolean(s.html) });
      }
      const small = shrinkPng(shot);
      await writeFile(out, small);
      console.log(`${s.file}  ${size}  ${Math.round(small.length / 1024)} KB`);
      for (const v of s.webp ?? []) {
        // CVL-928: the 2,000 px desktop copy is cut from the PNG by libwebp at its smallest setting (ImageMagick, method 6).
        // The browser's canvas encoder made it about as big as the 256-colour PNG (7% less over 24 crops; libwebp 29%).
        const webp = v === '2000'
          ? execFileSync('convert', [out, '-resize', '2000x', '-quality', '82', '-define', 'webp:method=6', 'webp:-'])
          : await toWebp(page, shot, WEBP_WIDTH[v]);
        const file = s.file.replace(/\.png$/, `-${v}.webp`);
        await writeFile(path.join(SITE, file), webp);
        console.log(`${file}  ${WEBP_WIDTH[v]} wide  ${Math.round(webp.length / 1024)} KB`);
      }
      await ctx.close();
    }
  } else {
    const dir = path.join(repo, 'scratchpad/app-stills');
    await mkdir(dir, { recursive: true });
    for (const room of ROOMS) {
      const width = Number(process.env.STILLS_WIDTH || 1440);
      const scheme = process.env.STILLS_SCHEME === 'dark' ? 'dark' : 'light';
      const { ctx, page } = await open({ room, width, height: 900, mobile: width < 600, scheme });
      const file = `${`${room}${QUERY}`.replace(/[^a-z0-9-]+/gi, '_')}-${width}-${scheme}.png`;
      await page.screenshot({ path: path.join(dir, file), fullPage: true });
      const missed = await missedOf(page);
      console.log(`scratchpad/app-stills/${file}${missed.length ? `\n  unfixtured: ${missed.join('\n  unfixtured: ')}` : ''}`);
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  await server.close();
}
