// Capture every reachable page, signed-out (marketing :5000) and signed-in
// (dashboard :3000), at desktop and phone widths. Output: docs/design/revamp/shots/<stamp>/
// Usage: node shots.mjs <outDir> [app|site|all]
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const outDir = process.argv[2];
const which = process.argv[3] ?? 'all';
if (!outDir) { console.error('usage: node shots.mjs <outDir> [app|site|all]'); process.exit(2); }

const APP = ['home','ask','insights','live','errors','health','friction','analytics','funnels','paths',
  'sessions','replays','heatmaps','seo','seo?tab=content','seo?tab=console','swaps','tasks','digests',
  'alerts','channels','destinations','install','billing','developer','settings','signup'];
const SITE = ['index','how-it-works','product','agent','pricing','try','start','funnel-audit','seo-audit',
  'cro-consultant-alternative','billing','checkout','privacy','terms','dpa','subprocessors','404'];
const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
];

const browser = await chromium.launch();
const manifest = [];
for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height },
    isMobile: vp.isMobile ?? false, hasTouch: vp.hasTouch ?? false, deviceScaleFactor: vp.deviceScaleFactor ?? 1 });
  const page = await ctx.newPage();
  const jobs = [];
  if (which !== 'site') for (const p of APP) jobs.push({ kind: 'app', key: p, url: `http://localhost:3000/#/${p}` });
  if (which !== 'app') for (const p of SITE) jobs.push({ kind: 'site', key: p, url: `http://localhost:5000/${p === 'index' ? '' : p}` });
  for (const job of jobs) {
    const dir = path.join(outDir, job.kind, vp.name);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, job.key.replace(/[?=]/g, '_') + '.png');
    try {
      await page.goto(job.url, { waitUntil: 'networkidle', timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(job.kind === 'app' ? 4000 : 800);
      await page.screenshot({ path: file, fullPage: true });
      const h = await page.evaluate(() => document.documentElement.scrollHeight);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      manifest.push({ ...job, viewport: vp.name, file, pageHeight: h, horizontalOverflow: overflow });
      console.log(`${vp.name.padEnd(8)} ${job.kind}/${job.key.padEnd(28)} h=${h}${overflow ? '  X-OVERFLOW' : ''}`);
    } catch (e) {
      manifest.push({ ...job, viewport: vp.name, file: null, error: String(e.message).split('\n')[0] });
      console.log(`${vp.name.padEnd(8)} ${job.kind}/${job.key.padEnd(28)} FAILED ${String(e.message).split('\n')[0]}`);
    }
  }
  await ctx.close();
}
await browser.close();
const { writeFile } = await import('node:fs/promises');
await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`\n${manifest.length} captures -> ${outDir}`);
