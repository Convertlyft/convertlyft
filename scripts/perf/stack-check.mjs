/**
 * L2: what the local perf stack actually serves — run under local-stack.ts `--then`. Opens Home and a few
 * rooms, counts each read's status, and fails when the rooms are measuring an error state instead of data:
 * a 4xx/5xx read, or a page that says it could not load. Screenshots go to --shots <dir> when given.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const BASE = process.env.CVL_PERF_BASE;
const WS = process.env.CVL_PERF_WS;
const shotsArg = process.argv.indexOf('--shots');
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null;
if (!BASE || !WS) { console.error('stack-check: run me under scripts/perf/local-stack.ts --then'); process.exit(2); }

const { chromium } = await import('playwright');
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || undefined, headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
if (process.env.CVL_ACCOUNT) await ctx.addCookies([{ name: '__Host-cvl_account', value: process.env.CVL_ACCOUNT, url: BASE, secure: true, httpOnly: true, sameSite: 'Lax' }]);
const page = await ctx.newPage();
const reads = [];
page.on('response', (r) => {
  const u = new URL(r.url());
  if (u.origin === BASE && !u.pathname.startsWith('/app')) reads.push({ path: u.pathname, status: r.status() });
});
const BAD = /Can.t load|could not load|couldn.t load|signed out|Sign in again|Something went wrong/i;
const problems = [];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
for (const room of ['', 'errors', 'analytics', 'sessions', 'alerts', 'settings', 'ask']) {
  reads.length = 0;
  await page.goto(`${BASE}/app#/${room}?ws=${WS}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const text = await page.locator('main').innerText().catch(() => '');
  // A 409 is a real state the seed cannot avoid (a Google connection with no live token), shown honestly;
  // a favicon is the marketing site's, not the app's.
  // CVL-916: GET /connect/desk answers 404 by design while the AI-at-work switch is off.
  const failed = reads.filter((r) => r.status >= 400 && r.status !== 409 && !(r.status === 404 && r.path === '/connect/desk') && !/favicon/.test(r.path));
  const said = text.match(BAD)?.[0] ?? null;
  console.log(`${(room || 'home').padEnd(10)} reads ${reads.length} · failed ${failed.map((r) => `${r.path} ${r.status}`).join(', ') || 'none'} · ${said ? `says "${said}"` : 'no load error on screen'}`);
  if (failed.length || said) problems.push(room || 'home');
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${room || 'home'}.png`) });
}
await browser.close();
if (problems.length) { console.error(`stack-check: these rooms show errors, not data: ${problems.join(', ')}`); process.exit(1); }
