#!/usr/bin/env node
/**
 * L2 (docs/design/SPEED-SCALE-BUILD.md) — THE LAB ROOM-SWITCH HARNESS.
 *
 * Times what a person feels when they change room in a dashboard that is already
 * open (a warm switch): from the hash change to the FIRST FRAME that shows the new
 * room with no skeleton ("paint"), kept apart from the moment the background reads
 * finish ("settled"), which a person does not wait for. Also counts the reads a
 * switch sends and whether a skeleton showed. Master plan Q14's gate: warm switch
 * < 100 ms p75.
 *
 * Two ways to run it:
 *  - against a deployed site (default https://convertlyft.example), what people get;
 *  - with --dist <dir>: a LOCAL build (`vite build --base=/app/`) is served for
 *    /app/* while every data read still goes to the site — a branch measured on
 *    real data before it merges. Build with VITE_AUTH_GATE=1 VITE_CONNECT_BASE=''
 *    VITE_MCP_BASE='' like scripts/build-staging.mjs (in Git Bash, MSYS_NO_PATHCONV=1
 *    or --base is rewritten into a Windows path).
 *
 * Read-only: every non-GET request is answered by a fake 204 and never reaches
 * the site. The session comes from CVL_ACCOUNT (a `__Host-cvl_account` token of a
 * member of --ws) and is never printed.
 *
 * Usage:
 *   CVL_ACCOUNT=<token> node scripts/perf/room-switch.mjs --ws <id> [--base https://convertlyft.example]
 *     [--dist <dir>] [--runs 5] [--all] [--cold] [--out result.json] [--gate 100]
 *   --all: a warm switch from Home into EVERY room (ROOMS), not only the five SWITCHES.
 *   --skip a,b: rooms this site does not have (the local CI stack has no Ask: it holds no model key).
 *   --cold: also a cold load of every room — a fresh browser context each, timed from
 *   navigation to the room's first frame with content and no skeleton.
 *   --gate N: exit 1 when the p75 paint of any switch is over N ms (a lab budget, so
 *   compare branches on the same machine, interleaved — one machine's load moves it).
 *   --advisory: name and record the switches over the gate, but exit 0 (CI until the gate turns required).
 *   exit 0 within the gate (or no gate) · 1 over it · 2 not measured
 */
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Percentile of numbers (nulls dropped), nearest-rank on the sorted list; null when none. */
export function percentile(values, p) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.max(0, Math.ceil(p * v.length) - 1))];
}

/** Per switch ("from→to"): runs, paint p50/p75, settled p50, skeleton runs, reads p50. */
export function summarise(runs) {
  const by = new Map();
  for (const r of runs) {
    const k = `${r.from}→${r.to}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  return Object.fromEntries([...by].map(([k, v]) => [k, {
    runs: v.length,
    paintP50: percentile(v.map((r) => r.paintMs), 0.5),
    paintP75: percentile(v.map((r) => r.paintMs), 0.75),
    settledP50: percentile(v.map((r) => r.settledMs), 0.5),
    skeletonRuns: v.filter((r) => r.skeletonMs > 0).length,
    readsP50: percentile(v.map((r) => r.reads.length), 0.5),
  }]));
}

/** The exit for a run whose switches `over` the gate: 1, unless the gate is only advisory. */
export const gateExit = (over, advisory) => (over.length && !advisory ? 1 : 0);

/** Switches whose p75 paint is over the gate, or that never painted. */
export function overGate(summary, gateMs) {
  return Object.entries(summary).filter(([, s]) => s.paintP75 === null || s.paintP75 > gateMs).map(([k, s]) => `${k} p75 ${s.paintP75 ?? 'never painted'} ms`);
}

export const SWITCHES = [['', 'errors'], ['errors', ''], ['', 'insights'], ['insights', 'analytics'], ['analytics', '']];

/** Every room RoomSwitch serves ('' is Home). */
export const ROOMS = ['', 'live', 'insights', 'errors', 'friction', 'analytics', 'funnels', 'paths', 'sessions', 'replays', 'heatmaps', 'seo', 'swaps', 'tasks', 'digests', 'alerts', 'channels', 'install', 'destinations', 'developer', 'settings', 'billing', 'notifications', 'connected-apps', 'ask'];

/** The warm switches to time: the five above, or Home → each room and back with --all. */
export function switchesFor(all, skip = []) {
  const rooms = ROOMS.slice(1).filter((r) => !skip.includes(r));
  return all ? rooms.flatMap((r) => [['', r], [r, '']]) : SWITCHES.filter(([a, b]) => !skip.includes(a) && !skip.includes(b));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
  // L2: under scripts/perf/local-stack.ts the base and workspace come from the stack (CVL_PERF_BASE / _WS).
  const BASE = new URL(arg('base', process.env.CVL_PERF_BASE || 'https://convertlyft.example'));
  const WS = arg('ws', process.env.CVL_PERF_WS || '');
  const LOCAL = ['127.0.0.1', 'localhost'].includes(BASE.hostname);
  const DIST = arg('dist', null);
  const RUNS = Number(arg('runs', '5'));
  const OUT = arg('out', null);
  const GATE = arg('gate', null);
  const ADVISORY = process.argv.includes('--advisory');
  const ALL = process.argv.includes('--all');
  const COLD = process.argv.includes('--cold');
  const SKIP = String(arg('skip', '')).split(',').filter(Boolean);
  const ACCOUNT = process.env.CVL_ACCOUNT ?? '';
  const say = (s) => console.log(ACCOUNT ? String(s).split(ACCOUNT).join('<token>') : String(s));
  // A loopback stack needs no account: its servers run as the local roster owner, with synthetic data.
  if ((!ACCOUNT && !LOCAL) || !WS) { say('room-switch: set CVL_ACCOUNT and pass --ws <workspace id>'); process.exit(2); }
  if (DIST && !existsSync(path.join(DIST, 'index.html'))) { say(`room-switch: no index.html in ${DIST}`); process.exit(2); }

  const { chromium } = await import('playwright');
  const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };
  const API = /^\/(api\/|connect\/|seo\/|live|summary|analytics|sessions?|events-recent|errors|insights|workspaces|install-verify|latest-page-views|heat|replay|team|funnel|friction|paths|page-flow)/;
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined, headless: true, args: ['--disable-blink-features=AutomationControlled'] });
  // One signed-in, read-only context. A cold load gets a fresh one (empty HTTP cache, no boot hint).
  async function newContext() {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (ACCOUNT) await ctx.addCookies([{ name: '__Host-cvl_account', value: ACCOUNT, url: BASE.origin, secure: true, httpOnly: true, sameSite: 'Lax' }]);
  await ctx.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
  await ctx.route((u) => u.origin === BASE.origin, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (req.method() !== 'GET' && req.method() !== 'HEAD' && !u.pathname.startsWith('/api/auth/session')) return route.fulfill({ status: 204, body: '' });
    if (DIST && (u.pathname === '/app' || u.pathname.startsWith('/app/'))) {
      const p = u.pathname.slice('/app'.length).replace(/^\//, '') || 'index.html';
      const file = path.join(DIST, p);
      if (existsSync(file) && !statSync(file).isDirectory()) {
        const headers = { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' };
        if (p === 'index.html') {
          // the local build runs under the site's own CSP
          const orig = await route.fetch().catch(() => null);
          if (orig) for (const [k, v] of Object.entries(orig.headers())) if (/content-security-policy/i.test(k)) headers[k] = v;
        }
        return route.fulfill({ status: 200, headers, body: readFileSync(file) });
      }
    }
    return route.continue();
  });
  return ctx;
  }
  const ctx = await newContext();
  const page = await ctx.newPage();
  const reqs = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.origin === BASE.origin && API.test(u.pathname)) reqs.push({ path: u.pathname, t0: Date.now(), t1: null, r }); });
  page.on('requestfinished', (r) => { const x = reqs.find((q) => q.r === r); if (x) x.t1 = Date.now(); });
  page.on('requestfailed', (r) => { const x = reqs.find((q) => q.r === r); if (x) x.t1 = Date.now(); });

  // A per-frame probe inside the page: first frame of the NEW room (main's text changed, no skeleton,
  // not the Suspense fallback), and how long a skeleton showed. A refresh bar is not a skeleton.
  const PROBE = () => {
    const sk = 'main .MuiSkeleton-root, main [data-skeleton]';
    window.__sw = { t0: performance.now(), before: document.querySelector('main')?.innerText ?? '', paint: null, skFirst: null, skLast: null, done: false };
    const tick = () => {
      const s = window.__sw;
      if (s.done) return;
      const txt = document.querySelector('main')?.innerText ?? '';
      const skeleton = Boolean(document.querySelector(sk));
      if (skeleton) { s.skFirst ??= performance.now() - s.t0; s.skLast = performance.now() - s.t0; }
      if (s.paint === null && !skeleton && txt.trim().length > 40 && txt !== s.before && !document.querySelector('[data-room-loading]')) s.paint = performance.now() - s.t0;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  // Cold: from navigation start, the first frame where <main> has content, no skeleton, not the room fallback.
  const PROBE_COLD = () => {
    window.__cold = { paint: null };
    const tick = () => {
      if (window.__cold.paint !== null) return;
      const main = document.querySelector('main');
      const ready = main && main.innerText.trim().length > 40 && !document.querySelector('main .MuiSkeleton-root, main [data-skeleton], [data-room-loading]');
      if (ready) window.__cold.paint = performance.now();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  async function go(from, to) {
    reqs.length = 0;
    const start = Date.now();
    await page.evaluate(PROBE);
    await page.evaluate((h) => { window.location.hash = h; }, `#/${to}?ws=${WS}`);
    let quiet = 0;
    const cap = Date.now() + 15_000;
    while (Date.now() < cap) {
      await page.waitForTimeout(100);
      quiet = reqs.some((r) => !r.t1) ? 0 : quiet + 100;
      if (quiet >= 1500) break;
    }
    const s = await page.evaluate(() => { window.__sw.done = true; return window.__sw; });
    const end = reqs.reduce((m, r) => Math.max(m, r.t1 ?? 0), start);
    return {
      from: from || 'home', to: to || 'home',
      paintMs: s.paint === null ? null : Math.round(s.paint),
      settledMs: reqs.length ? end - start : 0,
      skeletonMs: s.skFirst === null ? 0 : Math.round(s.skLast - s.skFirst),
      reads: reqs.map((r) => r.path),
    };
  }

  try {
    await page.goto(new URL(`/app#/?ws=${WS}`, BASE).href, { waitUntil: 'networkidle' });
    // warm every room once (its chunk and its reads) before measuring
    const plan = switchesFor(ALL, SKIP);
    for (const [, to] of plan) await go('', to);
    const runs = [];
    for (let i = 0; i < RUNS; i += 1) for (const [from, to] of plan) runs.push(await go(from, to));
    const summary = summarise(runs);
    for (const [k, s] of Object.entries(summary)) say(`${k.padEnd(20)} paint p50 ${String(s.paintP50).padStart(5)} p75 ${String(s.paintP75).padStart(5)} ms · settled p50 ${s.settledP50} ms · skeleton ${s.skeletonRuns}/${s.runs} · reads ${s.readsP50}`);
    const cold = [];
    if (COLD) {
      for (const room of ROOMS.filter((r) => !SKIP.includes(r))) {
        const coldCtx = await newContext();
        const page2 = await coldCtx.newPage();
        let reads = 0;
        page2.on('request', (r) => { const u = new URL(r.url()); if (u.origin === BASE.origin && API.test(u.pathname)) reads += 1; });
        await page2.addInitScript(PROBE_COLD);
        await page2.goto(new URL(`/app#/${room}?ws=${WS}`, BASE).href, { waitUntil: 'domcontentloaded' });
        await page2.waitForLoadState('networkidle').catch(() => {});
        await page2.waitForTimeout(500);
        const ms = await page2.evaluate(() => window.__cold?.paint ?? null);
        cold.push({ room: room || 'home', paintMs: ms === null ? null : Math.round(ms), reads });
        say(`cold ${(room || 'home').padEnd(16)} paint ${String(ms === null ? 'never' : Math.round(ms)).padStart(6)} ms · reads ${reads}`);
        await coldCtx.close();
      }
    }
    const over = GATE === null ? [] : overGate(summary, Number(GATE));
    const gate = GATE === null ? null : { ms: Number(GATE), advisory: ADVISORY, over };
    if (OUT) writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), base: BASE.origin, dist: DIST, runs, summary, cold, gate }, null, 1));
    if (over.length) say(`room-switch: over the ${GATE} ms gate${ADVISORY ? ' (advisory: recorded, not failed)' : ''} — ${over.join('; ')}`);
    process.exitCode = gateExit(over, ADVISORY);
  } catch (e) {
    say(`room-switch: not measured — ${String(e?.message ?? e).split('\n')[0]}`);
    process.exitCode = 2;
  } finally {
    await browser.close();
  }
}
