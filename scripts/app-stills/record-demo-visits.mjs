// CVL-478 row 2 (owner Q35 = A): records ONE made-up path per listed /demo visit (fixtures/sessions.js) as a real
// /rec.js recording, so each visit's Watch replay plays its own visit and every number on its row is what the player
// counts from it. Same rules as record-demo-visit.mjs: a SYNTHETIC visit to the made-up demo-store.example, served
// from this script, recorded by the shipped apps/web/public/rec.js unchanged; nothing leaves this machine. Visits run
// in real time (about 14 minutes in all): the row's length is the recording's own clock.
//
//   flock /tmp/cvl388-browser.lock node scripts/app-stills/record-demo-visits.mjs [demo-v-1 …]   (no ids: all four)
//   node scripts/app-stills/record-demo-visits.mjs --steps-only
// writes fixtures/rec-demo-v-N.json (the decoded uploads, as GET /replay answers them) and fixtures/demo-visit-steps.json
// (each listed visit's pane steps, read from its recording, demo-v-6's from record-demo-visit.mjs's recording).
import { chromium } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { HTML, ORIGIN, REC } from './record-demo-visit.mjs';
import { timelineOf } from './rec-timeline-node.mjs';

const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url);
const recOf = (id) => (id === 'demo-v-6' ? 'rec-demo-visit.json' : `rec-${id}.json`);

// Every page: a data-go control changes (so a press on it is answered, not a dead click), then the page moves on.
const GO = `<script>document.addEventListener('click', (e) => { const a = e.target.closest('[data-go]'); if (!a) return; e.preventDefault();
  a.setAttribute('aria-busy', 'true'); a.style.opacity = '.6'; setTimeout(() => { location.href = a.dataset.go; }, 350); });</script>`;
const T0 = '<script>window.__t0 = performance.now();</script>';
const withGo = (html) => html.replace('<script src="/rec.js">', `${GO}${T0}<script src="/rec.js">`).replace('<a href="/cart">Bag (0)</a>', '<a href="/cart" data-go="/cart">Bag</a>')
  .replace('<a href="/cart">View bag</a>', '<a href="/cart" data-go="/cart">View bag</a> · <a href="/checkout" data-go="/checkout">Checkout</a>');
const css = HTML.slice(HTML.indexOf('<style>'), HTML.indexOf('</style>') + 8);
const HEADER = '<header><b>demo-store</b><nav><a href="/search" data-go="/search">Search</a><a href="/cart" data-go="/cart">Bag</a></nav></header>';
const shell = (title, body) => withGo(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · demo-store</title>${css}<style>.list{display:grid;gap:12px}.line{display:flex;justify-content:space-between;background:#fff;border:1px solid #e6e1d8;border-radius:10px;padding:14px}
label{display:block;margin:12px 0 4px;font-size:14px}.done{display:none;padding:12px;border-radius:8px;background:#e7f1ec;color:#1f4d3f;margin-top:12px}</style></head><body>
${HEADER}<main style="display:block;max-width:720px">${body}</main><footer>demo-store is a made-up shop for the Convertlyft demo.</footer>
<script src="/rec.js"></script>
<script>window.__cvlRecStart && window.__cvlRecStart({ upload: '${ORIGIN}/__rec', sample: true });</script></body></html>`);
const card = (href, name, price, sw) => `<div class="card" data-go="${href}" role="link" tabindex="0"><div class="sw" style="background:${sw}"></div>${name} · AED ${price}</div>`;
const product = (html) => withGo(html).replace('<nav>', '<nav><a href="/search" data-go="/search">Search</a>');
const PAGES = {
  '/products/linen-shirt': product(HTML),
  '/products/canvas-tote': product(HTML.replaceAll('Linen shirt', 'Canvas tote').replace('AED 240', 'AED 120').replace('Shirts · Summer linen', 'Bags · Canvas')),
  '/products/linen-trousers': product(HTML.replaceAll('Linen shirt', 'Linen trousers').replace('AED 240', 'AED 260').replace('Shirts · Summer linen', 'Trousers · Summer linen')),
  // The search button does nothing visible (the friction /search's rage and dead clicks are about); the picks below it work.
  '/search': shell('Search', `<h1>Search</h1><div class="row"><input id="q" placeholder="Search the shop" autocomplete="off"><button class="btn search__submit" id="go">Search</button></div>
<h2>Popular right now</h2><div class="grid">${card('/products/linen-shirt', 'Linen shirt', 240, '#e9e2d3')}${card('/products/canvas-tote', 'Canvas tote', 120, '#efe0d0')}${card('/products/linen-trousers', 'Linen trousers', 260, '#e3dfef')}</div>`),
  '/cart': shell('Bag', `<h1>Your bag</h1><div class="list"><div class="line"><span>Linen shirt · M</span><b>AED 240</b></div></div>
<p class="ship">Free delivery over AED 200</p><button class="btn main" data-go="/checkout">Checkout</button>`),
  // Place order answers; Continue to shipping fails with a script error on this made-up shop (demo-v-3's error).
  '/checkout': shell('Checkout', `<h1>Checkout</h1><label for="email">Email</label><input id="email" autocomplete="off"><label for="card">Card</label><input id="card" autocomplete="off">
<div class="row"><button class="btn checkout__continue" id="cont">Continue to shipping</button></div><button class="btn main" id="place">Place order</button><div class="done" id="done">Order placed. Thank you!</div>
<script>document.getElementById('place').addEventListener('click', () => { document.getElementById('done').style.display = 'block'; });
document.getElementById('cont').addEventListener('click', (e) => { e.target.textContent = 'Checking…'; const order = window.__order; e.target.dataset.total = order.total; });</script>`),
};

// The paths. Each step runs on its page; `until` is the page's own clock (ms since its recorder started) at which it
// moves on. The last page's end is set from the recording so far, so the whole visit's length is its row's.
const tapOrClick = (page, phone) => (loc) => (phone ? loc.tap() : loc.click());
const PATHS = {
  'demo-v-1': { phone: true, ms: 412_000, steps: [ // phone, from search, 6 pages, 6:52, 3 rage bursts on Search
    { path: '/search', until: 95_000, run: async (p, a) => { await p.focus('#q'); await p.keyboard.type('linen summer', { delay: 160 }); await p.waitForTimeout(1500); for (let b = 0; b < 3; b++) { await a.burst('#go'); await p.waitForTimeout(9000); } await a.scroll(3); }, next: '.card >> nth=0' },
    { path: '/products/linen-shirt', until: 80_000, run: async (p, a) => { await a.scroll(4); await a.press('.sizes button >> text=L'); await a.scroll(-4); }, next: 'header a[data-go="/search"]' },
    { path: '/search', until: 40_000, run: async (p, a) => { await a.scroll(2); }, next: '.card >> nth=1' },
    { path: '/products/canvas-tote', until: 70_000, run: async (p, a) => { await a.scroll(3); await a.scroll(-3); }, next: '.card >> text=Linen trousers' },
    { path: '/products/linen-trousers', until: 60_000, run: async (p, a) => { await a.scroll(2); await a.press('.sizes button >> text=M'); await a.press('#add'); }, next: 'header a[data-go="/cart"]' },
    { path: '/cart', until: 0, run: async (p, a) => { await a.scroll(1); }, next: null },
  ] },
  'demo-v-2': { phone: false, ms: 184_000, steps: [ // computer, from the linen shirt, 4 pages, 3:04, bought
    { path: '/products/linen-shirt', until: 60_000, run: async (p, a) => { await a.scroll(3); await a.press('.sizes button >> text=M'); await a.press('#add'); }, next: 'header a[data-go="/cart"]' },
    { path: '/cart', until: 30_000, run: async (p, a) => { await a.scroll(1); }, next: 'button[data-go="/checkout"]' },
    { path: '/checkout', until: 70_000, run: async (p, a) => { await p.focus('#email'); await p.keyboard.type('sam@example.com', { delay: 120 }); await p.focus('#card'); await p.keyboard.type('4242 4242 4242 4242', { delay: 90 }); await p.waitForTimeout(2000); await a.press('#place'); }, buy: 'Place order', next: 'header a[data-go="/cart"]' },
    { path: '/cart', until: 0, run: async (p, a) => { await a.scroll(1); }, next: null },
  ] },
  'demo-v-3': { phone: true, ms: 184_000, steps: [ // phone, from search, 4 pages, 3:04, 1 dead + 2 rage on Search, 1 script error at checkout
    { path: '/search', until: 55_000, run: async (p, a) => { await p.focus('#q'); await p.keyboard.type('linen summer', { delay: 160 }); await p.waitForTimeout(1500); await a.press('#go'); await p.waitForTimeout(5000); await a.burst('#go'); await p.waitForTimeout(6000); await a.burst('#go'); await p.waitForTimeout(4000); }, next: '.card >> nth=0' },
    { path: '/products/linen-shirt', until: 40_000, run: async (p, a) => { await a.scroll(3); await a.press('.sizes button >> text=S'); await a.press('#add'); }, next: '#bag a[data-go="/checkout"]' },
    { path: '/checkout', until: 50_000, run: async (p, a) => { await p.focus('#email'); await p.keyboard.type('sam@example.com', { delay: 120 }); await p.waitForTimeout(1500); await a.press('#cont'); }, next: 'header a[data-go="/cart"]' },
    { path: '/cart', until: 0, run: async (p, a) => { await a.scroll(1); }, next: null },
  ] },
  'demo-v-5': { phone: true, ms: 64_000, steps: [ // phone, from a free shopping listing to the linen shirt, 3 pages, 1:04
    { path: '/products/linen-shirt', until: 25_000, run: async (p, a) => { await a.scroll(4); await a.scroll(-4); }, next: '.card >> text=Linen trousers' },
    { path: '/products/linen-trousers', until: 20_000, run: async (p, a) => { await a.scroll(2); await a.press('.sizes button >> text=M'); await a.press('#add'); }, next: 'header a[data-go="/cart"]' },
    { path: '/cart', until: 0, run: async (p, a) => { await a.scroll(1); }, next: null },
  ] },
};
// On the linen pages the "You may also like" cards lead on too.
for (const k of ['/products/linen-shirt', '/products/canvas-tote', '/products/linen-trousers']) {
  PAGES[k] = PAGES[k].replace('<div class="card"><div class="sw" style="background:#e3dfef"></div>Linen trousers · AED 260</div>', card('/products/linen-trousers', 'Linen trousers', 260, '#e3dfef'));
}

async function record(id) {
  // The row's device and length (fixtures/sessions.js; demo-replay-visual.test.ts holds the two equal).
  const { phone, ms } = PATHS[id];
  const uploads = [];
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 800 } });
    await ctx.route('**/*', async (route) => {
      const req = route.request(); const u = new URL(req.url());
      if (u.origin !== ORIGIN) return route.abort(); // nothing leaves the machine
      if (u.pathname === '/rec.js') return route.fulfill({ status: 200, contentType: 'application/javascript', body: REC });
      if (u.pathname === '/__rec' && req.method() === 'POST') { uploads.push(JSON.parse(gunzipSync(req.postDataBuffer()).toString('utf8'))); return route.fulfill({ status: 200, body: '' }); }
      if (PAGES[u.pathname]) return route.fulfill({ status: 200, contentType: 'text/html', body: PAGES[u.pathname] });
      return route.fulfill({ status: 404, body: '' });
    });
    const page = await ctx.newPage();
    const press = tapOrClick(page, phone);
    const act = {
      press: async (sel) => { await press(page.locator(sel).first()); await page.waitForTimeout(1500); },
      burst: async (sel) => { for (let i = 0; i < 3; i++) { await press(page.locator(sel).first()); await page.waitForTimeout(260); } },
      scroll: async (n) => { for (let i = 0; i < Math.abs(n); i++) { await page.mouse.wheel(0, Math.sign(n) * 260); await page.waitForTimeout(900); } },
    };
    const rel = () => page.evaluate(() => performance.now() - window.__t0);
    const steps = PATHS[id].steps;
    await page.goto(`${ORIGIN}${steps[0].path}`, { waitUntil: 'load' });
    for (const [i, s] of steps.entries()) {
      if (new URL(page.url()).pathname !== s.path) throw new Error(`${id}: on ${page.url()}, expected ${s.path}`);
      await page.waitForTimeout(2000);
      await s.run(page, act);
      let until = s.until;
      if (i === steps.length - 1) {
        await page.waitForTimeout(1500); // the previous page's last upload (sent as it left)
        const done = (await timelineOf(uploads)).timeline.pages.slice(0, i).reduce((a, p) => a + p.duration, 0);
        until = ms + 450 - done;
      }
      const wait = until - (await rel());
      if (wait < 0) throw new Error(`${id} ${s.path}: its steps ran ${Math.round(-wait)} ms past ${until}`);
      // Quiet reading time, with a small scroll now and then (the player skips the quiet).
      for (let left = wait; left > 0;) { const w = Math.min(left, 12_000); await page.waitForTimeout(w); left -= w; if (left > 3000) await page.mouse.wheel(0, 40); }
      // Leaving flushes the page's last upload (stored gzip, synchronous) before the browser unloads it.
      await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
      await page.waitForTimeout(800);
      if (s.next) {
        const from = page.url();
        await press(page.locator(s.next).first());
        await page.waitForURL((u) => u.href !== from);
        await page.waitForLoadState('load');
      } else {
        await page.waitForTimeout(700);
      }
    }
    await page.close(); await new Promise((r) => setTimeout(r, 500));
  } finally { await browser.close(); }
  if (uploads.length === 0) throw new Error(`${id}: the recorder sent nothing`);
  const text = JSON.stringify(uploads);
  if (/linen summer|4242|sam@example/i.test(text)) throw new Error(`${id}: typed text reached the recording (masking broken)`);
  if (/https?:\/\/(?!demo-store\.example)[a-z0-9.-]+\.[a-z]{2,}/i.test(text.replace(/https?:\/\/www\.w3\.org\/[^"]*/g, ''))) throw new Error(`${id}: an address other than demo-store.example is in the recording`);
  writeFileSync(fixture(recOf(id)), `${text}\n`);
  console.log(`${id}: ${uploads.length} uploads, ${text.length} bytes`);
}

/** A visit's pane steps, read from its recording: the pages, the rage and dead clicks, the errors, and a sale at its button. */
async function stepsOf(id) {
  const { timeline, clicks } = await timelineOf(JSON.parse(readFileSync(fixture(recOf(id)), 'utf8')));
  const words = (t) => clicks.find((c) => c.t === t)?.text || null;
  const pageAt = (t) => new URL([...timeline.pages].reverse().find((p) => p.start <= t).url).pathname;
  const out = [];
  for (const m of timeline.markers) {
    if (m.kind === 'page') out.push({ ms: m.t, key: 'pageview', path: pageAt(m.t), detail: null });
    if (m.kind === 'rage') out.push({ ms: m.t, key: 'rageclick', path: pageAt(m.t), detail: words(m.t) });
    if (m.kind === 'dead') out.push({ ms: m.t, key: 'dead_click', path: pageAt(m.t), detail: words(m.t) });
    if (m.kind === 'error') out.push({ ms: m.t, key: 'exception', path: pageAt(m.t), detail: m.label.replace(/^Error: /, '') });
    if (m.kind === 'click' && PATHS[id]?.steps.some((s) => s.buy && s.buy === words(m.t))) out.push({ ms: m.t, key: 'purchase', path: pageAt(m.t), detail: null });
  }
  const quiet = timeline.gaps.reduce((a, g) => a + Math.max(0, g.to - g.from), 0);
  return { duration: timeline.duration, engagedMs: Math.round(timeline.duration - quiet), steps: out };
}

const args = process.argv.slice(2);
if (!args.includes('--steps-only')) for (const id of args.length ? args : Object.keys(PATHS)) await record(id);
const all = {};
for (const id of [...Object.keys(PATHS), 'demo-v-6']) all[id] = await stepsOf(id);
writeFileSync(fixture('demo-visit-steps.json'), `${JSON.stringify(all, null, 1)}\n`);
console.log(`demo-visit-steps.json: ${Object.keys(all).join(', ')}`);
