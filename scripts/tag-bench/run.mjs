// T5 (SPEED-SCALE-BUILD, tracking tag) — the tag's main-thread benchmark. MANUAL: never in CI (a shared
// runner swings TBT by ±100 ms; only interleaved comparisons on one machine mean anything).
//
//   npm run build -w packages/tracker && node scripts/tag-bench/run.mjs [rounds=15]
//
// Serves the BUILT artifacts in apps/web/public on a fake https origin (the recorder refuses a non-https
// upload address), answers every send locally (nothing reaches ingest), throttles the CPU 4x and runs
// each variant once per round in a shuffled order, then prints median and middle-half spread.
//
// Traps this harness already handles (each one invalidated a past baseline — tag-optimization §1.1):
// - the tag drops automated browsers as bots: AutomationControlled is off and the UA brands are Chrome's;
// - Playwright routing disables the HTTP cache, so this measures a COLD view only;
// - the snippet's data-cvl-replay-rate, not the server's rate, decides sampling (rate 0 = a lean visit).
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUB = join(ROOT, 'apps', 'web', 'public');
const ORIGIN = 'https://shop.tagbench.test';
const ROUNDS = Number(process.argv[2] || 15);

const bake = (file, cfg) => {
  const s = readFileSync(join(PUB, file), 'utf8');
  const lit = s.includes("'__CVL_CONFIG__'") ? "'__CVL_CONFIG__'" : '"__CVL_CONFIG__"';
  return s.replace(lit, () => JSON.stringify(JSON.stringify(cfg)));
};
const SWAP = { v: 1, items: [{ id: 'b1', name: 'bench', on: { kind: 'any' }, el: '#hero', do: { kind: 'text', value: 'Swapped' }, who: { kind: 'rule', all: [] } }], watch: [] };
const TAG = (attrs = '') => `<script src="/tracker.js" data-workspace-key="pk_bench"${attrs}></script>`;
const VARIANTS = {
  'blank page': { head: '' },
  'lite, replay off': { head: TAG(' data-cvl-replay="false"'), boot: bake('tracker.js', {}) },
  'lite, lean recorder': { head: TAG(' data-cvl-replay-rate="0"'), boot: bake('tracker.js', {}), replay: true },
  'lite, recording': { head: TAG(), boot: bake('tracker.js', {}), replay: true },
  'full, live swap': { head: TAG(' data-cvl-replay="false"'), boot: bake('tracker-swaps.js', { swaps: SWAP }) },
  // CVL-388 (every visit recorded): a first-time visitor whose config answer takes 2 s, without and with the `rec`
  // hint the serve route bakes for a recording site. "first upload" is when the recorder's first send left.
  'lite, rec hint': { head: TAG(), boot: bake('tracker.js', { rec: true }), replay: true },
  'lite, recording, 2s cfg': { head: TAG(), boot: bake('tracker.js', {}), replay: true, cfgMs: 2000 },
  'lite, rec hint, 2s cfg': { head: TAG(), boot: bake('tracker.js', { rec: true }), replay: true, cfgMs: 2000 },
};

const page = (head) => {
  let cards = '';
  for (let i = 0; i < 80; i++) cards += `<div class="card" id="p${i}"><h3>Product ${i}</h3><p>A longer description for item ${i}.</p><span>AED ${100 + i}</span><button class="buy">Add to cart</button></div>`;
  return `<!doctype html><html><head><meta charset="utf-8">${head}</head><body><h1 id="hero">Shop</h1><div>${cards}</div>
<form><input name="email" type="email"><button type="button">Send</button></form>
<script>let n=0;setInterval(()=>{document.getElementById('hero').dataset.n=++n},250);
// [removed when published: a note that named a real site or a private business detail]
document.addEventListener('click',(e)=>{if(e.target.classList.contains('buy'))e.target.textContent='Added'})</script></body></html>`;
};

const pct = (a, p) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * (b.length - 1) + 0.5))]; };
const br = await chromium.launch({ args: ['--disable-blink-features=AutomationControlled'] });
const out = Object.fromEntries(Object.keys(VARIANTS).map((k) => [k, []]));
for (let r = 0; r < ROUNDS; r++) {
  for (const name of Object.keys(VARIANTS).sort(() => Math.random() - 0.5)) {
    const v = VARIANTS[name];
    const ctx = await br.newContext({ viewport: { width: 1280, height: 800 } });
    const pg = await ctx.newPage();
    let posts = 0, recPosts = 0, firstRec = null;
    const t0 = Date.now();
    await ctx.route('**/*', async (rt) => {
      const q = rt.request(), u = new URL(q.url());
      if (q.method() !== 'GET') {
        posts++;
        if (u.pathname.startsWith('/api/replay/rec')) { recPosts++; firstRec ??= Date.now() - t0; }
        return rt.fulfill({ status: 204, body: '' });
      }
      if (u.origin !== ORIGIN) return rt.fulfill({ status: 204, body: '' });
      if (u.pathname === '/') return rt.fulfill({ contentType: 'text/html; charset=utf-8', body: page(v.head) });
      if (u.pathname === '/tracker.js') return rt.fulfill({ contentType: 'application/javascript; charset=utf-8', body: v.boot });
      if (u.pathname.startsWith('/api/public/tracker-config') && v.cfgMs) await new Promise((r) => setTimeout(r, v.cfgMs));
      if (u.pathname.startsWith('/api/public/tracker-config')) return rt.fulfill({ contentType: 'application/json', body: JSON.stringify({ replay: { on: !!v.replay, recorder: 'rec', state: 'on', rate: 1 } }) });
      if (u.pathname.endsWith('.js')) return rt.fulfill({ contentType: 'application/javascript; charset=utf-8', body: readFileSync(join(PUB, u.pathname.slice(1))) });
      return rt.fulfill({ status: 204, body: '' });
    });
    const cdp = await ctx.newCDPSession(pg);
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', userAgentMetadata: { brands: [{ brand: 'Google Chrome', version: '141' }, { brand: 'Chromium', version: '141' }], fullVersion: '141.0.0.0', platform: 'Windows', platformVersion: '10.0.0', architecture: 'x86', model: '', mobile: false } });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await cdp.send('Performance.enable');
    await pg.addInitScript(() => { window.__lt = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__lt.push(e.duration))).observe({ type: 'longtask', buffered: true }); });
    await pg.goto(ORIGIN + '/', { waitUntil: 'load' });
    await pg.waitForTimeout(1500);
    // 500 ms apart: faster clicks on nearby buttons are (correctly) a rage click, which keeps a lean visit.
    for (let i = 0; i < 6; i++) { await pg.click(`#p${i * 9} .buy`); await pg.waitForTimeout(500); }
    await pg.mouse.wheel(0, 1200);
    await pg.waitForTimeout(2000);
    const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((x) => [x.name, x.value]));
    const lt = await pg.evaluate(() => window.__lt);
    out[name].push({ scriptMs: m.ScriptDuration * 1000, tbt: lt.reduce((a, d) => a + Math.max(0, d - 50), 0), heapMB: m.JSHeapUsedSize / 1048576, posts, recPosts, firstRec: firstRec ?? -1 });
    await ctx.close();
  }
}
await br.close();
console.log(`${ROUNDS} rounds, 4x CPU, cold view — median [p25..p75]`);
for (const [name, rows] of Object.entries(out)) {
  const col = (k, d = 0) => `${pct(rows.map((x) => x[k]), 0.5).toFixed(d)} [${pct(rows.map((x) => x[k]), 0.25).toFixed(d)}..${pct(rows.map((x) => x[k]), 0.75).toFixed(d)}]`;
  console.log(`${name.padEnd(22)} script ms ${col('scriptMs')}  TBT ${col('tbt')}  heap MB ${col('heapMB', 1)}  sends ${col('posts')} (recorder ${col('recPosts')})  first upload ms ${col('firstRec')}`);
}
