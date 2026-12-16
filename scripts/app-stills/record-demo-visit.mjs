// CVL-445: records the public demo's visit as a real /rec.js recording (format rec1), so "Watch replay" in /try and
// /demo plays a visual replay instead of an outline. The visit is SYNTHETIC: a made-up demo-store.example product
// page (RFC 2606, like every fixture here), served from this script, with no visitor of any site in it. The recorder
// is the shipped apps/web/public/rec.js, unchanged, so masking is exactly what a customer's visitors get (inputs are
// never recorded as typed). Nothing leaves this machine: the page, the script and the upload address are all answered
// by Playwright routes.
//
//   flock /tmp/cvl388-browser.lock node scripts/app-stills/record-demo-visit.mjs
// writes scripts/app-stills/fixtures/rec-demo-visit.json (the decoded uploads, as GET /replay answers them).
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

export const ORIGIN = 'https://demo-store.example';
const PAGE = `${ORIGIN}/products/linen-shirt`;
const OUT = new URL('./fixtures/rec-demo-visit.json', import.meta.url);
export const REC = readFileSync(new URL('../../apps/web/public/rec.js', import.meta.url));

export const HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Linen shirt · demo-store</title>
<style>
  *{box-sizing:border-box} body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433;background:#fbfaf7}
  header{display:flex;align-items:center;justify-content:space-between;padding:14px 20px;border-bottom:1px solid #e6e1d8;background:#fff;position:sticky;top:0}
  header b{font-size:18px;letter-spacing:.5px} header nav a{margin-left:16px;color:#1d2433;text-decoration:none;font-size:14px}
  main{max-width:960px;margin:0 auto;padding:20px;display:grid;grid-template-columns:1fr;gap:24px}
  @media(min-width:760px){main{grid-template-columns:1.1fr 1fr}}
  .photo{aspect-ratio:4/5;border-radius:10px;background:linear-gradient(160deg,#e9e2d3,#cdbfa6);display:flex;align-items:center;justify-content:center}
  .photo svg{width:62%;height:auto}
  h1{font-size:28px;margin:4px 0} .price{font-size:20px;font-weight:600} .ship{color:#5b6475;font-size:14px}
  .sizes{display:flex;gap:8px;margin:16px 0} .sizes button{min-width:48px;padding:10px;border:1px solid #b9b2a5;background:#fff;border-radius:8px;font:inherit;cursor:pointer}
  .sizes button[aria-pressed=true]{border-color:#1d2433;background:#1d2433;color:#fff}
  .row{display:flex;gap:8px;margin:12px 0} input{flex:1;padding:12px;border:1px solid #b9b2a5;border-radius:8px;font:inherit}
  .btn{padding:12px 18px;border-radius:8px;border:1px solid #1d2433;background:#fff;font:inherit;cursor:pointer}
  .btn.main{width:100%;background:#2f5d50;border-color:#2f5d50;color:#fff;font-weight:600;padding:14px}
  .note{min-height:24px;color:#a33a2b;font-size:14px} .bag{display:none;padding:12px;border-radius:8px;background:#e7f1ec;color:#1f4d3f}
  section.more{grid-column:1/-1} section.more h2{font-size:20px} .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:12px}
  .card{background:#fff;border:1px solid #e6e1d8;border-radius:10px;padding:12px} .card .sw{height:120px;border-radius:6px;margin-bottom:8px}
  footer{padding:40px 20px;color:#5b6475;font-size:13px;text-align:center}
</style></head><body>
<header><b>demo-store</b><nav><a href="/collections/shirts">Shirts</a><a href="/pages/about">About</a><a href="/cart">Bag (0)</a></nav></header>
<main>
  <div class="photo"><svg viewBox="0 0 120 140" aria-hidden="true"><path d="M38 10l22 10 22-10 28 18-12 22-12-6v86H34V44l-12 6-12-22z" fill="#f6f1e7" stroke="#8c7f69" stroke-width="2"/><path d="M60 20v104" stroke="#cdbfa6" stroke-width="2"/></svg></div>
  <div>
    <div class="ship">Shirts · Summer linen</div>
    <h1>Linen shirt</h1>
    <div class="price">AED 240</div>
    <div class="ship">Free delivery over AED 200 · Returns in 30 days</div>
    <div class="sizes" role="group" aria-label="Size"><button>S</button><button>M</button><button>L</button><button>XL</button></div>
    <div class="row"><input id="coupon" placeholder="Coupon code" autocomplete="off"><button class="btn" id="apply">Apply</button></div>
    <div class="note" id="note"></div>
    <button class="btn main" id="add">Add to bag</button>
    <div class="bag" id="bag">Added: Linen shirt, size M. <a href="/cart">View bag</a></div>
    <p class="ship">Washed linen, relaxed fit. Made in Portugal.</p>
  </div>
  <section class="more"><h2>You may also like</h2><div class="grid">
    <div class="card"><div class="sw" style="background:#d9e3ea"></div>Cotton tee · AED 90</div>
    <div class="card"><div class="sw" style="background:#efe0d0"></div>Canvas tote · AED 120</div>
    <div class="card"><div class="sw" style="background:#e3dfef"></div>Linen trousers · AED 260</div>
    <div class="card"><div class="sw" style="background:#dfeee3"></div>Straw hat · AED 150</div>
  </div></section>
</main>
<footer>demo-store is a made-up shop for the Convertlyft demo.</footer>
<script>
  document.querySelectorAll('.sizes button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.sizes button').forEach((x) => x.setAttribute('aria-pressed', 'false')); b.setAttribute('aria-pressed', 'true');
  }));
  // The coupon box does nothing visible on Apply: the friction the demo's rage clicks are about.
  document.getElementById('apply').addEventListener('click', () => { document.getElementById('note').textContent = ''; });
  document.getElementById('add').addEventListener('click', () => { document.getElementById('bag').style.display = 'block'; });
</script>
<script src="/rec.js"></script>
<script>window.__cvlRecStart && window.__cvlRecStart({ upload: '${ORIGIN}/__rec', sample: true });</script>
</body></html>`;

// CVL-478 row 2: record-demo-visits.mjs reuses the page above; the visit below runs only when this script is run.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
const uploads = [];
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await ctx.route('**/*', async (route) => {
    const req = route.request(); const u = new URL(req.url());
    if (u.origin !== ORIGIN) return route.abort(); // nothing leaves the machine
    if (u.pathname === '/rec.js') return route.fulfill({ status: 200, contentType: 'application/javascript', body: REC });
    if (u.pathname === '/__rec' && req.method() === 'POST') {
      const body = req.postDataBuffer();
      uploads.push(JSON.parse(gunzipSync(body).toString('utf8')));
      return route.fulfill({ status: 200, body: '' });
    }
    if (u.pathname === '/products/linen-shirt') return route.fulfill({ status: 200, contentType: 'text/html', body: HTML });
    return route.fulfill({ status: 404, body: '' });
  });
  const page = await ctx.newPage();
  await page.goto(PAGE, { waitUntil: 'load' });
  const pause = (ms) => page.waitForTimeout(ms);
  await pause(2500);
  for (let y = 0; y < 3; y++) { await page.mouse.wheel(0, 260); await pause(900); }
  await pause(1200);
  for (let y = 0; y < 3; y++) { await page.mouse.wheel(0, -260); await pause(700); }
  await pause(1000);
  await page.locator('.sizes button', { hasText: 'M' }).tap(); await pause(1500);
  await page.locator('#coupon').tap(); await pause(600);
  await page.locator('#coupon').pressSequentially('SUMMER10', { delay: 180 }); await pause(1200);
  // Three fast presses on Apply: nothing happens, which is the rage click the demo's to-do points at.
  for (let i = 0; i < 3; i++) { await page.locator('#apply').tap(); await pause(280); }
  await pause(2500);
  await page.locator('#add').tap(); await pause(2500);
  await page.mouse.wheel(0, 500); await pause(2000);
  // Leaving the page flushes the last upload (stored gzip, synchronous).
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await pause(1500);
  await page.close(); await new Promise((r) => setTimeout(r, 500));
} finally { await browser.close(); }

if (uploads.length === 0) throw new Error('record-demo-visit: the recorder sent nothing');
const text = JSON.stringify(uploads);
// No address but the made-up shop's, and nothing typed: the coupon is masked by the recorder itself.
if (/SUMMER10/.test(text)) throw new Error('record-demo-visit: the typed coupon reached the recording (masking broken)');
if (/https?:\/\/(?!demo-store\.example)[a-z0-9.-]+\.[a-z]{2,}/i.test(text.replace(/https?:\/\/www\.w3\.org\/[^"]*/g, ''))) {
  throw new Error('record-demo-visit: an address other than demo-store.example is in the recording');
}
writeFileSync(OUT, `${text}\n`);
console.log(`record-demo-visit: ${uploads.length} uploads, ${text.length} bytes → ${OUT.pathname}`);
}
