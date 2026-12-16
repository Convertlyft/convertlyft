#!/usr/bin/env node
/**
 * SLICE 7 — THE SPEED BUDGET, ENFORCED.
 *
 * Speed is what Convertlyft sells, so the marketing site has to prove it. This
 * serves the BUILT staging/public on a local port (it builds nothing itself —
 * run `node scripts/build-staging.mjs` first), runs Lighthouse on every page in
 * sitemap.xml plus /pricing and /app, prints one table, and fails when a page
 * breaks the budget:
 *
 *   performance >= 95 · CLS <= 0.02 · transferred <= 250 KiB · LCP <= 2.5 s
 *
 * Lighthouse's defaults measure the score, CLS and bytes: mobile form factor,
 * simulated throttling (slow 4G, 4x CPU), so the local server's zero latency
 * does not flatter the numbers. CVL-808: LCP is NOT Lighthouse's simulated
 * figure. scripts/perf-real.mjs loads each page in real Chromium under
 * Lighthouse's own profile, applied for real, and that LCP is the one judged.
 * It also records FCP and, on the scan pages, form-ready (limits: the owner's). Text is brotli-compressed as Vercel serves it, otherwise
 * "transferred" would read the raw size. /pricing is answered by the real
 * staging/api/pricing.mjs handler with no database (its seed lineup), never a
 * stand-in page.
 *
 * WARN_ONLY lists pages owned by another lane that are over budget today: they
 * are printed and do not fail the run. Each entry carries the date and the
 * measured reason; remove it the day that lane's fix lands.
 *
 * Chrome: CHROME_PATH if set, otherwise Playwright's bundled chromium (the CI
 * runners have no system Chrome; the workflow runs `npx playwright install
 * chromium` first). One Lighthouse process per page, for the Windows cleanup
 * reason in scripts/seo-gate.mjs.
 *
 * Usage: node scripts/perf-budget.mjs [--runs=3] [--only=/webmcp,/developers] [--reports=dir]
 *   exit 0 within budget · 1 a page over budget · 2 a page not measured
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { formSelectorFor, launch, measureReal, REAL_PROFILE } from './perf-real.mjs';

// CVL-808 (owner, 8 Nov, "Guard both"): LCP and FCP are real Chromium's, 2.5 s each; form-ready 5 s. FCP can never come
// after LCP, so its limit only adds anything on the scan pages' own guard; form-ready exists on the three scan pages only.
export const BUDGET = { minScore: 0.95, maxCls: 0.02, maxBytes: 250 * 1024, maxLcpMs: 2500, maxFcpMs: 2500, maxFormReadyMs: 5000 };

/** Over budget today, owned elsewhere: reported, not failed. 'YYYY-MM-DD: why'. */
// 2026-10-14 (lane G): the 13 font-swap entries are gone, cleared by the shared metric-matched fallbacks
// in fonts.css + site.css, em (not ch) text measures and a preload of Schibsted Grotesk (/app's CLS 0.150
// went with #666's padded shell placeholder, apps/web/index.html). Every marketing page and
// [removed when published: a note that named a real site or a private business detail]
// is left, and its cause is the app bundle, not this site.
// 2026-11-08 (CVL-808, owner): the three scan pages are judged again: their LCP is now real Chromium's (1.98-2.06 s over
// three CI runs), not the simulated figure that flipped (CVL-796). An entry may end on a date: 'YYYY-MM-DD until
// YYYY-MM-DD: why' warns through that last day and fails the page from the next (warnOnly).
// 2026-11-16 (CVL-842): /research/platform-seo-benchmark is judged again, as the owner set on 8 Nov. Its TBT long task
// (438-450 ms on cvl-arm-2, 8 Nov) did not recur: score 100 and TBT 0 in all 23 CI budget runs 12-16 Nov.
export const WARN_ONLY = {
  '/app': '2026-10-14: CLS 0.000 now; performance 91-97 (Total Blocking Time 130-340 ms, LCP up to 2.55 s) on Windows and 81-84 on the Linux runner (TBT 530-790 ms): the sign-in h1 waits on the app bundle (apps/web/src main + modulepreloads, 220 KiB). Fix is code-splitting the sign-in route, app code.',
};

/** Every sitemap path, then /pricing and /app (served by a function and the app, so not in the sitemap). */
export function budgetPages(sitemapXml) {
  const paths = [...sitemapXml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => new URL(m[1]).pathname);
  return [...new Set([...paths, '/pricing', '/app'])];
}

export function summarise(lhr) {
  const audit = (id) => lhr.audits?.[id]?.numericValue ?? null;
  return {
    score: lhr.categories?.performance?.score ?? null,
    lcpMs: audit('largest-contentful-paint'),
    cls: audit('cumulative-layout-shift'),
    bytes: audit('total-byte-weight'),
  };
}

/** Each way a page misses the budget, in words. A number the report lacks is a miss. */
export function breaches(s, budget = BUDGET) {
  const out = [];
  const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
  if (s.score === null) out.push('performance not measured');
  else if (s.score < budget.minScore) out.push(`performance ${Math.round(s.score * 100)} < ${budget.minScore * 100}`);
  if (s.lcpMs === null) out.push('LCP not measured');
  else if (s.lcpMs > budget.maxLcpMs) out.push(`LCP ${secs(s.lcpMs)} > ${budget.maxLcpMs / 1000} s`);
  if (s.cls === null) out.push('CLS not measured');
  else if (s.cls > budget.maxCls) out.push(`CLS ${s.cls.toFixed(3)} > ${budget.maxCls}`);
  if (s.bytes === null) out.push('transfer not measured');
  else if (s.bytes > budget.maxBytes) out.push(`transfer ${Math.round(s.bytes / 1024)} KiB > ${budget.maxBytes / 1024} KiB`);
  // CVL-808: judged on a run that carries the real figures (withReal sets fcpMs, null when real Chromium gave none) and
  // a limit the owner set. A page with no form has no form-ready figure, and that is no miss.
  if (budget.maxFcpMs != null && 'fcpMs' in s) {
    if (s.fcpMs == null) out.push('FCP not measured');
    else if (s.fcpMs > budget.maxFcpMs) out.push(`FCP ${secs(s.fcpMs)} > ${budget.maxFcpMs / 1000} s`);
  }
  if (budget.maxFormReadyMs != null && s.formReadyMs != null && s.formReadyMs > budget.maxFormReadyMs) {
    out.push(`form ready ${secs(s.formReadyMs)} > ${budget.maxFormReadyMs / 1000} s`);
  }
  return out;
}

/**
 * CVL-808: one run's summary. Score, CLS and bytes are Lighthouse's; LCP is real Chromium's, and Lighthouse's simulated
 * LCP stays as simLcpMs for reading only. No Lighthouse report is no run; no real measurement is an LCP not measured.
 */
export function withReal(lh, real) {
  if (!lh) return null;
  return { ...lh, lcpMs: real?.lcpMs ?? null, simLcpMs: lh.lcpMs, fcpMs: real?.fcpMs ?? null, formReadyMs: real?.formReadyMs ?? null };
}

/**
 * CVL-802: each number's median over the runs, each judged on its own, so a page fails a number only when most runs
 * miss it (the median run by score can carry another run's flip). A missing number counts as the worst; with an even
 * count the worse of the two middle runs, so a run Chrome lost never helps a page pass.
 */
export function medianOf(runs) {
  const pick = (key, better) => runs.map((r) => r[key] ?? null)
    .sort((x, y) => (x === null) - (y === null) || (x === null ? 0 : better(x, y)))[Math.floor(runs.length / 2)];
  const out = {
    score: pick('score', (x, y) => y - x),
    lcpMs: pick('lcpMs', (x, y) => x - y),
    cls: pick('cls', (x, y) => x - y),
    bytes: pick('bytes', (x, y) => x - y),
  };
  // CVL-808: the real-Chromium figures, each on its own (lower is better), when the runs carry them.
  for (const k of ['simLcpMs', 'fcpMs', 'formReadyMs']) if (runs.some((r) => k in r)) out[k] = pick(k, (x, y) => x - y);
  return out;
}

export const NOT_MEASURED = Object.freeze({ score: null, lcpMs: null, cls: null, bytes: null });

/**
 * CVL-802 (owner grill Q4, option 1): one page's measurement. `runs` runs (1 in CI); a page those put over the budget
 * is measured until it has 3, and medianOf the 3 decides. A clean first run costs one run, as before. `measure(n)` is
 * one Lighthouse run, null when Chrome gave no report; no report at all is NOT_MEASURED, never a pass. `remeasure: false`
 * for a page whose verdict cannot change (WARN_ONLY never fails), so its flips cost no extra runs (#2351 review).
 */
export async function measurePage(measure, runs = 1, { remeasure = true } = {}) {
  const results = [];
  for (let n = 0; n < runs; n += 1) {
    const s = await measure(n);
    if (s) results.push(s);
  }
  if (!results.length) return { summary: NOT_MEASURED, runs: results, remeasured: false };
  const first = medianOf(results); // CVL-835: a local --runs=N is judged as CI judges the same runs
  if (!remeasure || runs >= 3 || breaches(first).length === 0) return { summary: first, runs: results, remeasured: false };
  for (let n = runs; n < 3; n += 1) {
    const s = await measure(n);
    if (s) results.push(s);
  }
  return { summary: medianOf(results), runs: results, remeasured: true };
}

/** Listed in WARN_ONLY and, for a dated entry ('… until YYYY-MM-DD: …'), not past its last day (UTC). */
export function warnOnly(path, now = new Date(), table = WARN_ONLY) {
  const why = Object.hasOwn(table, path) ? table[path] : null;
  if (!why) return false;
  const until = /^\d{4}-\d\d-\d\d until (\d{4}-\d\d-\d\d):/.exec(why)?.[1];
  return !until || now.getTime() < Date.parse(`${until}T00:00:00Z`) + 86_400_000;
}

export function verdict(rows, now = new Date(), table = WARN_ONLY) {
  const over = rows.filter((r) => breaches(r.summary).length > 0);
  return {
    failed: over.filter((r) => !warnOnly(r.path, now, table)),
    warned: over.filter((r) => warnOnly(r.path, now, table)),
  };
}

/** staging/vercel.json's routing, as far as these pages need it: cleanUrls, the /app shell, /pricing. */
export function route(pathname) {
  if (pathname === '/pricing') return { kind: 'pricing' };
  if (!pathname.startsWith('/') || pathname.includes('..')) return null;
  const p = path.posix.normalize(pathname);
  if (p === '/') return { kind: 'file', file: 'index.html' };
  if (p === '/app' || (p.startsWith('/app/') && !p.startsWith('/app/assets/') && !path.posix.extname(p))) {
    return { kind: 'file', file: 'app/index.html' };
  }
  const rel = p.slice(1);
  return { kind: 'file', file: path.posix.extname(rel) ? rel : `${rel}.html` };
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.mp4': 'video/mp4',
};
const BROTLI = new Map(); // body -> compressed, so a repeat request is not re-compressed
const COMPRESSIBLE =/^(text\/|application\/(json|xml|manifest\+json)|image\/svg)/;

function send(req, res, status, type, body) {
  res.statusCode = status;
  res.setHeader('content-type', type);
  if (COMPRESSIBLE.test(type) && /\bbr\b/.test(req.headers['accept-encoding'] ?? '')) {
    const raw = body.toString('latin1');
    if (!BROTLI.has(raw)) BROTLI.set(raw, brotliCompressSync(body));
    body = BROTLI.get(raw);
    res.setHeader('content-encoding', 'br');
  }
  res.setHeader('content-length', body.length);
  res.end(body);
}

export function serve(root, pricing) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const r = route(decodeURIComponent(url.pathname));
    if (r?.kind === 'pricing') {
      // Collect the handler's body so it goes out compressed like every other page.
      const chunks = [];
      const shim = {
        statusCode: 200, headers: {},
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
        end(b) { if (b) chunks.push(Buffer.from(b)); },
      };
      try {
        await pricing(req, shim);
      } catch (error) {
        console.error('perf-budget: the /pricing handler threw:', error);
        shim.statusCode = 500;
      }
      if (shim.headers.location) { res.writeHead(shim.statusCode, { location: shim.headers.location }); res.end(); return; }
      send(req, res, shim.statusCode, shim.headers['content-type'] ?? 'text/html', Buffer.concat(chunks));
      return;
    }
    try {
      if (!r) throw new Error('outside root');
      const body = await readFile(path.join(root, r.file));
      send(req, res, 200, TYPES[path.extname(r.file)] ?? 'application/octet-stream', body);
    } catch {
      send(req, res, 404, 'text/plain; charset=utf-8', Buffer.from('not found'));
    }
  });
}

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const exe = createRequire(import.meta.url)('playwright').chromium.executablePath();
  return existsSync(exe) ? exe : undefined;
}

function lighthouse(cli, url, report, chrome) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [
      cli, url, '--only-categories=performance', '--output=json', `--output-path=${report}`, '--quiet',
      '--chrome-flags=--headless=new --no-sandbox --disable-gpu',
    ], { stdio: ['ignore', 'ignore', 'pipe'], env: chrome ? { ...process.env, CHROME_PATH: chrome } : process.env });
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('exit', () => {
      try {
        resolve(summarise(JSON.parse(readFileSync(report, 'utf8'))));
      } catch {
        // Not measured: say why (Lighthouse's own last words), and let the caller count it as a miss.
        console.error(`perf-budget: Lighthouse gave no report for ${url}\n${err.trim()}`);
        resolve(null);
      }
    });
  });
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const repo = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
  const pub = path.join(repo, 'staging', 'public');
  if (!existsSync(path.join(pub, 'index.html')) || !existsSync(path.join(pub, 'app', 'index.html'))) {
    console.error('perf-budget: staging/public is not built — run `node scripts/build-staging.mjs` first.');
    process.exit(2);
  }
  const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
  const runs = Math.max(1, Number(arg('runs') ?? 1));
  const only = arg('only')?.split(',');
  let pages = budgetPages(readFileSync(path.join(pub, 'sitemap.xml'), 'utf8'));
  if (only) pages = pages.filter((p) => only.includes(p));

  // The seed lineup, never production's price book: no database credential reaches the handler.
  delete process.env.CONVERTLYFT_DB_PASSWORD;
  const pricing = (await import(pathToFileURL(path.join(repo, 'staging', 'api', 'pricing.mjs')).href)).default;
  const server = serve(pub, pricing);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;

  const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('lighthouse/package.json')), 'cli', 'index.js');
  const chrome = chromePath();
  // --reports=<dir> keeps each Lighthouse JSON for reading why a page failed.
  const keep = arg('reports');
  if (keep) mkdirSync(keep, { recursive: true });
  const out = keep ? path.resolve(keep) : mkdtempSync(path.join(tmpdir(), 'cvl-perf-budget-'));

  // CVL-808: one real Chromium for every page's real-throttle load (perf-real.mjs), next to Lighthouse's own.
  const browser = await launch(chrome);
  const real = async (url, p) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try { return await measureReal(browser, url, { formSelector: formSelectorFor(p) }); } catch (error) {
        console.error(`perf-budget: real Chromium gave no measurement for ${url} (${String(error).slice(0, 200)})`);
      }
    }
    return null;
  };
  const rows = [];
  for (const [i, p] of pages.entries()) {
    const measure = async (n) => {
      const report = path.join(out, `page-${i}-run-${n}.json`);
      // One retry: a Chrome that fails to launch or exit cleanly is not a measurement either way.
      const lh = (await lighthouse(cli, `${base}${p}`, report, chrome)) ?? (await lighthouse(cli, `${base}${p}`, report, chrome));
      const r = await real(`${base}${p}`, p);
      if (keep) writeFileSync(path.join(out, `page-${i}-run-${n}.real.json`), JSON.stringify({ path: p, profile: REAL_PROFILE, ...r }, null, 1));
      return withReal(lh, r);
    };
    rows.push({ path: p, ...(await measurePage(measure, runs, { remeasure: !warnOnly(p) })) });
  }
  await browser.close();
  server.close();
  if (keep) writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ budget: BUDGET, profile: REAL_PROFILE, rows }, null, 1));
  else rmSync(out, { recursive: true, force: true });

  const v = verdict(rows);
  const cell = (x, w) => String(x).padEnd(w);
  const sec = (ms) => (ms == null ? 'n/a' : `${(ms / 1000).toFixed(2)}s`);
  const p = REAL_PROFILE;
  console.log(`\nspeed budget — perf, CLS and KiB: Lighthouse mobile (simulated throttling); LCP, FCP and form ready: real Chromium, ${p.latencyMs} ms latency, ${Math.round(p.downloadKbps)}/${p.uploadKbps} kbps, ${p.cpuSlowdown}x CPU (Lighthouse's slow 4G, applied). ${runs} run(s) per page (a page over budget: 3, by the median), ${base}`);
  console.log(`${cell('page', 28)}${cell('perf', 6)}${cell('LCP', 8)}${cell('FCP', 8)}${cell('form', 8)}${cell('simLCP', 8)}${cell('CLS', 8)}${cell('KiB', 7)}verdict`);
  for (const r of rows) {
    const s = r.summary;
    const b = breaches(s);
    const status = b.length === 0 ? 'ok' : `${warnOnly(r.path) ? 'WARN' : 'FAIL'} ${b.join('; ')}`;
    console.log(cell(r.path, 28)
      + cell(s.score === null ? 'n/a' : Math.round(s.score * 100), 6)
      + cell(sec(s.lcpMs), 8) + cell(sec(s.fcpMs), 8) + cell(s.formReadyMs == null ? '-' : sec(s.formReadyMs), 8) + cell(sec(s.simLcpMs), 8)
      + cell(s.cls === null ? 'n/a' : s.cls.toFixed(3), 8)
      + cell(s.bytes === null ? 'n/a' : Math.round(s.bytes / 1024), 7)
      + status);
  }
  // CVL-802: every run of a page that was measured again, so a flip and a real regression read differently in the log.
  const one = (s) => `perf ${s.score === null ? 'n/a' : Math.round(s.score * 100)} LCP ${sec(s.lcpMs)} (sim ${sec(s.simLcpMs)}) CLS ${s.cls === null ? 'n/a' : s.cls.toFixed(3)} ${s.bytes === null ? 'n/a' : Math.round(s.bytes / 1024)} KiB`;
  for (const r of rows.filter((x) => x.remeasured)) {
    console.log(`re-measured ${r.path} (over budget on its first run; the median of each number decides): ${r.runs.map(one).join(' | ')} -> ${one(r.summary)}`);
  }
  for (const r of v.warned) console.log(`warn-only ${r.path}: ${WARN_ONLY[r.path]}`);
  for (const p of Object.keys(WARN_ONLY).filter((x) => !warnOnly(x))) console.log(`warn-only EXPIRED, judged like any page: ${p}: ${WARN_ONLY[p]}`);
  const unmeasured = rows.filter((r) => r.summary.score === null);
  if (unmeasured.length) {
    console.error(`perf-budget: no report for ${unmeasured.map((r) => r.path).join(', ')} — not measured, so not passed.`);
    process.exit(2);
  }
  if (v.failed.length) {
    console.error(`perf-budget: ${v.failed.length} page(s) over budget: ${v.failed.map((r) => r.path).join(', ')}`);
    process.exit(1);
  }
  console.log(v.warned.length ? `perf-budget: no failing page; ${v.warned.length} warn-only page(s) still over budget.` : 'perf-budget: every page within budget.');
}
