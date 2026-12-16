// The social card for every marketing page: 1200×630 PNGs at
// Home Page/site/assets/og/<page>.png, one per page, so a link shared to a chat
// or a social network shows that page's own headline instead of one image for
// all sixteen (SEO-LINKS-COMPETITORS.md checklist 27).
//
//   node scripts/render-og-images.mjs
//
// Dev-time, like scripts/sync-site-chrome.mjs (which writes the og:image tags
// that point here). The words on each card are the page's own: its H1 and its
// meta description — nothing is written for the card that the page does not
// already say. Light theme, the site's fonts, the C mark from favicon.svg.
// Needs Chromium for Playwright (npx playwright install chromium).
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { SITE_DIR, headlineOf, ogSlug, pages, pathFor } from './sync-site-chrome.mjs';

const OUT = path.join(SITE_DIR, 'assets', 'og');
const MAX_BYTES = 150 * 1024;

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const decode = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function card({ headline, description, url }) {
  const fonts = pathToFileURL(path.join(SITE_DIR, 'fonts')).href;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:'Schibsted Grotesk';font-weight:400 700;src:url('${fonts}/SchibstedGrotesk-400.woff2') format('woff2')}
@font-face{font-family:'JetBrains Mono';font-weight:400 600;src:url('${fonts}/JetBrainsMono-400.woff2') format('woff2')}
*{box-sizing:border-box;margin:0}
html,body{width:1200px;height:630px}
body{background:hsl(210,20%,99%);color:hsl(220,30%,10%);font-family:'Schibsted Grotesk',sans-serif;padding:64px 72px;display:flex;flex-direction:column;
  border-top:10px solid #0B7A55}
.brand{display:flex;align-items:center;gap:14px;font-size:34px;font-weight:600;letter-spacing:-.01em}
.brand svg{width:46px;height:46px}
h1{margin-top:auto;font-size:${headline.length > 48 ? 58 : 68}px;line-height:1.08;font-weight:700;letter-spacing:-.02em;max-width:1020px}
p{margin-top:24px;font-size:27px;line-height:1.4;color:hsl(220,12%,36%);max-width:1000px;
  display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.url{margin-top:auto;padding-top:28px;font-family:'JetBrains Mono',monospace;font-size:22px;color:hsl(220,10%,46%);
  border-top:1px solid hsl(220,15%,86%)}
</style></head><body>
<div class="brand"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17.75 16.82 A7.5 7.5 0 1 1 17.75 7.18" fill="none" stroke="hsl(220,30%,10%)" stroke-width="4" stroke-linecap="round"/><path d="M19.34 3.29 L21.64 3.29 L21.64 5.59" fill="none" stroke="#0B7A55" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>convertlyft</div>
<h1>${esc(headline)}</h1>
<p>${esc(description)}</p>
<div class="url">${esc(url)}</div>
</body></html>`;
}

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
const tmp = path.join(OUT, '.card.html');
let failed = 0;
// What each card shows, so a site test can tell when a page's words moved on (site-og-headlines.test.ts).
const drawn = {};
for (const f of pages()) {
  const route = pathFor(f);
  if (route === null) continue; // the 404 has no social card
  const html = readFileSync(path.join(SITE_DIR, f), 'utf8');
  const description = decode(/<meta name="description" content="([^"]*)">/.exec(html)?.[1] ?? '');
  const url = `convertlyft.example${route === '/' ? '' : route}`;
  drawn[ogSlug(f)] = { headline: headlineOf(html), description };
  writeFileSync(tmp, card({ headline: headlineOf(html), description, url }));
  await page.goto(pathToFileURL(tmp).href);
  await page.evaluate(() => document.fonts.ready);
  const file = path.join(OUT, `${ogSlug(f)}.png`);
  await page.screenshot({ path: file, type: 'png' });
  const bytes = statSync(file).size;
  const ok = bytes <= MAX_BYTES;
  if (!ok) failed += 1;
  console.log(`${ok ? 'ok  ' : 'BIG '} assets/og/${ogSlug(f)}.png  ${(bytes / 1024).toFixed(0)} KB`);
}
await browser.close();
writeFileSync(path.join(OUT, 'headlines.json'), `${JSON.stringify(drawn, null, 2)}\n`);
// Leave no template behind in the published folder.
(await import('node:fs')).rmSync(tmp, { force: true });
if (failed) {
  console.error(`render-og-images: ${failed} image(s) over ${MAX_BYTES / 1024} KB`);
  process.exit(1);
}
