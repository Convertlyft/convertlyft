#!/usr/bin/env node
/**
 * C6 (docs/design/SPEED-SCALE-BUILD.md) — LIGHTHOUSE ON /app AND THE HOMEPAGE.
 *
 * Runs Lighthouse's performance category on the two pages people land on and
 * prints the score, Total Blocking Time, Largest Contentful Paint and bytes
 * transferred. It REPORTS rather than fails on the score: a lab score moves a
 * few points run to run, so the hard gate is the bundle budget
 * (scripts/ci/bundle-budget.mjs), which is exact. It does fail when a page
 * produced no report — a check that did not measure must never read as a pass.
 *
 * One Lighthouse process per URL, for the Windows cleanup reason in
 * scripts/seo-gate.mjs. Run after every production deploy by
 * .github/workflows/lighthouse.yml.
 *
 * Usage: node scripts/perf-gate.mjs [baseUrl]   (default https://convertlyft.example)
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export const PAGES = ['/', '/app'];

/** The numbers worth reading out of one Lighthouse report. */
export function summarise(lhr) {
  const audit = (id) => lhr.audits?.[id]?.numericValue ?? null;
  return {
    score: lhr.categories?.performance?.score ?? null,
    tbtMs: audit('total-blocking-time'),
    lcpMs: audit('largest-contentful-paint'),
    bytes: audit('total-byte-weight'),
  };
}

const isMain = process.argv[1] && process.argv[1].endsWith('perf-gate.mjs');
if (isMain) {
  const base = (process.argv[2] ?? 'https://convertlyft.example').replace(/\/$/, '');
  const out = '.lighthouseci-perf';
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const unmeasured = [];
  for (const [i, path] of PAGES.entries()) {
    const report = join(out, `perf-${i}.json`);
    spawnSync(
      'npx',
      ['lighthouse', `${base}${path}`, '--only-categories=performance', '--output=json', `--output-path=${report}`, '--quiet',
        '--chrome-flags="--headless=new --no-sandbox --disable-gpu"'],
      { stdio: ['ignore', 'ignore', 'ignore'], shell: true },
    );
    if (!existsSync(report)) {
      unmeasured.push(path);
      continue;
    }
    const s = summarise(JSON.parse(readFileSync(report, 'utf8')));
    const fmt = (v, unit) => (v === null ? 'n/a' : `${Math.round(v)}${unit}`);
    console.log(`  ${path.padEnd(5)} score ${s.score === null ? 'n/a' : s.score.toFixed(2)}  TBT ${fmt(s.tbtMs, ' ms')}  LCP ${fmt(s.lcpMs, ' ms')}  transferred ${fmt(s.bytes, ' B')}`);
  }
  if (unmeasured.length > 0) {
    console.error(`perf-gate: no report for ${unmeasured.join(', ')} — not measured, so not passed.`);
    process.exit(2);
  }
}
