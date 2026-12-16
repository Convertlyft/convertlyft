#!/usr/bin/env node
/**
 * MARKETING SEO GATE — docs/DESIGN.md §13:
 *   "npx @lhci/cli autorun with categories:seo >= 0.95, route list read from the sitemap"
 *
 * THE ROUTE LIST IS READ FROM THE SITEMAP, NOT TYPED. That is the point of the
 * phrasing: a hardcoded list stops covering the page somebody publishes next
 * week, and a page missing FROM the sitemap is itself an SEO defect this gate
 * would then never notice. Reading the sitemap makes the gate and the crawler
 * agree by construction.
 *
 * WHY ONE LIGHTHOUSE PROCESS PER URL, RATHER THAN `lhci autorun`.
 * `autorun` batches every URL into one process, and on Windows chrome-launcher
 * fails cleaning up its own temp directory:
 *
 *     Runtime error encountered: EPERM, Permission denied:
 *     \?\C:\Users\...\AppData\Local\Temp\lighthouse.98468528
 *       at Launcher.destroyTmp (chrome-launcher.js:367)
 *
 * That is thrown AFTER "Generating results…" — the audit completed and the
 * score exists. Batched, it takes the whole run down and the gate reports a
 * failure it never measured, which is the worst kind of red: indistinguishable
 * from a real one. Per URL, a cleanup error can only affect the report it
 * follows, and we decide on whether the REPORT was produced rather than on the
 * launcher's exit code.
 *
 * Usage:  node scripts/seo-gate.mjs [baseUrl]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.argv[2] ?? process.env.W7_BASE_URL ?? 'http://127.0.0.1:3100';
const FLOOR = 0.95;
const OUT = '.lighthouseci';

const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)]
  // The sitemap carries production URLs; only the PATH transfers to a local run.
  .map((m) => `${BASE}${new URL(m[1]).pathname}`);

if (urls.length === 0) {
  console.error('seo-gate: the sitemap listed no URL. That is itself the failure.');
  process.exit(2);
}
console.log(`seo-gate: ${urls.length} routes read from ${BASE}/sitemap.xml`);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const rows = [];
const unmeasured = [];

for (const [i, url] of urls.entries()) {
  const path = new URL(url).pathname;
  const report = join(OUT, `seo-${i}.json`);
  spawnSync(
    'npx',
    [
      'lighthouse', url,
      '--only-categories=seo',
      '--output=json',
      `--output-path=${report}`,
      '--quiet',
      '--chrome-flags=--headless=new --no-sandbox --disable-gpu',
    ],
    { stdio: ['ignore', 'ignore', 'ignore'], shell: true },
  );

  // The exit code is deliberately NOT the verdict — see the header. A report on
  // disk means the audit ran; no report means we did not measure this route,
  // and a gate that did not measure must never report success.
  if (!existsSync(report)) {
    unmeasured.push(path);
    continue;
  }
  const lhr = JSON.parse(readFileSync(report, 'utf8'));
  rows.push({ path, score: lhr.categories?.seo?.score ?? 0 });
}

rows.sort((a, b) => a.score - b.score);
for (const r of rows) {
  console.log(`  ${r.score >= FLOOR ? 'PASS' : 'FAIL'}  seo ${r.score.toFixed(2)}  ${r.path}`);
}

if (unmeasured.length > 0) {
  console.error(`seo-gate: ${unmeasured.length} route(s) produced no report: ${unmeasured.join(', ')}`);
  console.error('seo-gate: refusing to pass on a partial sweep.');
  process.exit(2);
}

const worst = rows.reduce((m, r) => Math.min(m, r.score), 1);
console.log(`seo-gate: ${rows.length} routes measured, worst ${worst.toFixed(2)}, floor ${FLOOR}`);
process.exit(worst >= FLOOR ? 0 : 1);
