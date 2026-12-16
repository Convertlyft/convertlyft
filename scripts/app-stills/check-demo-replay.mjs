// CVL-445: proves the demo's "Watch replay" PLAYS — serves a built /demo (and /app/rec-player.html, as production
// does), opens Recordings → the first recording at phone and desktop sizes, and checks that the stage drew the page
// (its iframe has the recorded text) and that the clock advances while playing.
//
//   node scripts/app-stills/check-demo-replay.mjs <built-demo-dir> [port]
// Exits 1 on any failure. Every request goes to the local server; nothing reaches a network.
import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const DEMO = process.argv[2]; const PORT = Number(process.argv[3] ?? 4785);
const PUBLIC = new URL('../../apps/web/public/', import.meta.url).pathname;
const WS = '00000000-0000-4000-8000-00000000de00';
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = createServer(async (req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = p.startsWith('/demo/') ? join(DEMO, normalize(p.slice(6))) : p.startsWith('/app/') ? join(PUBLIC, normalize(p.slice(5))) : null;
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }); res.end(body);
  } catch {
    // The demo is a single-page app: any other address under /demo/ is its index.html.
    if (!p.startsWith('/demo/')) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(await readFile(join(DEMO, 'index.html')));
  }
}).listen(PORT);

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failed += 1; };
const browser = await chromium.launch();
try {
  for (const [name, view] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: view, isMobile: name === 'phone', hasTouch: name === 'phone' });
    await ctx.route('**/*', (r) => (new URL(r.request().url()).host === `localhost:${PORT}` ? r.continue() : r.abort()));
    const page = await ctx.newPage(); const errs = [];
    page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(`http://localhost:${PORT}/demo/#/replays?ws=${WS}&session=demo-v-1`, { waitUntil: 'load' });
    const stage = page.frameLocator('iframe[src*="rec-player.html"]');
    await page.locator('iframe[src*="rec-player.html"]').waitFor({ timeout: 20000 }).catch(() => {});
    check(await page.locator('iframe[src*="rec-player.html"]').count() === 1, `${name}: the visual stage is shown`);
    check(await page.getByText('Outline only.').count() === 0, `${name}: no "Outline only" note`);
    // The recorded page is drawn inside the stage (its own nested frame holds the visitor's page).
    await page.waitForTimeout(2500);
    const drawn = await page.evaluate(() => {
      const outer = document.querySelector('iframe[src*="rec-player.html"]');
      const doc = outer?.contentDocument; if (!doc) return '';
      const inner = doc.querySelector('iframe');
      return (inner?.contentDocument?.body?.innerText ?? doc.body?.innerText ?? '').slice(0, 400);
    });
    check(/Linen shirt/.test(drawn), `${name}: the stage drew the recorded page ("Linen shirt" in it)`);
    const clock = async () => (await page.locator('text=/\\b\\d+:\\d{2}\\s*\\/\\s*\\d+:\\d{2}\\b/').first().innerText().catch(() => '')).trim();
    const play = page.getByRole('button', { name: /^play$/i }).first();
    if (await play.count()) await play.click();
    const t1 = await clock(); await page.waitForTimeout(3000); const t2 = await clock();
    check(Boolean(t1) && t1 !== t2, `${name}: the clock advances while playing (${t1} → ${t2})`);
    const total = (t2.split('/')[1] ?? '').trim();
    check(total !== '' && total !== '0:00', `${name}: the recording has a length (${total})`);
    check(errs.length === 0, `${name}: no page errors ${errs.length ? JSON.stringify(errs.slice(0, 2)) : ''}`);
    await page.screenshot({ path: `${DEMO}/../replay-${name}.png` });
    await ctx.close();
  }
} finally { await browser.close(); server.close(); }
process.exit(failed ? 1 : 0);
