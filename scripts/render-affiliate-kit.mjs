// The affiliate kit's files (CVL-593, CVL-585 S5 part A): banners, logo files and screenshots of the demo, at
// Home Page/site/assets/affiliates/, which /affiliates/kit links for download.
//
//   node scripts/render-affiliate-kit.mjs                  banners and logo files
//   node scripts/render-affiliate-kit.mjs --shots [base] [path]   screenshots of the demo, from base (default the live
//     site) at path (default /demo; a local build of scripts/app-stills with --base=/demo/ serves /demo/)
//
// Dev-time, like scripts/render-og-images.mjs, whose card this follows: the site's fonts and tokens and the C mark
// from favicon.svg. The banners say only the two lines the owner chose (2026-10-30), each the site's own words, and
// a button the site already has. Screenshots come from the live /demo, whose dates follow today's (CVL-593 C1).
// Needs Chromium for Playwright (npx playwright install chromium).
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SITE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../Home Page/site');
const DIR = 'assets/affiliates';

/** The two banner lines (owner 2026-10-30): the home page's h1, and the free audit's title in sentence case. */
export const BANNER_LINES = {
  why: "Find out why visitors don't buy, and what to change.",
  audit: 'Free SEO audit: watch a real crawl of your site, no signup',
};
/** Each line's button, as the site labels it: /start's "Start free", the audit's "Audit my site" ("Crawl my site" until CVL-920). */
const BUTTON = { why: 'Start free', audit: 'Audit my site' };
const SIZES = [[728, 90], [300, 250], [1200, 628]];
export const BANNERS = Object.keys(BANNER_LINES).flatMap((line) =>
  SIZES.map(([width, height]) => ({ line, width, height, file: `${DIR}/banner-${line}-${width}x${height}.png` })),
);

const INK = 'hsl(220,30%,10%)';
const ON_DARK = 'hsl(220,15%,92%)';
const GREEN = '#0B7A55';
const mark = (arc) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M17.75 16.82 A7.5 7.5 0 1 1 17.75 7.18" fill="none" stroke="${arc}" stroke-width="4" stroke-linecap="round"/><path d="M19.34 3.29 L21.64 3.29 L21.64 5.59" fill="none" stroke="${GREEN}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

/** The mark for light backgrounds and for dark ones, and the wordmark (mark and name) as one PNG each. */
export const LOGOS = [
  ...['', '-on-dark'].map((t) => ({ theme: t, file: `${DIR}/convertlyft-mark${t}.svg` })),
  ...['', '-on-dark'].flatMap((t) => [512, 1024].map((px) => ({ theme: t, kind: 'mark', width: px, height: px, file: `${DIR}/convertlyft-mark${t}-${px}.png` }))),
  ...['', '-on-dark'].map((t) => ({ theme: t, kind: 'wordmark', width: 1200, height: 300, file: `${DIR}/convertlyft-logo${t}-1200x300.png` })),
];

/** The demo's rooms (the hash route after #/, as scripts/app-stills/shoot.mjs opens them), on a computer and a phone. */
const ROOMS = { home: '', funnels: 'funnels?range=7d', replay: 'replays', heatmap: 'heatmaps?path=%2Fproducts%2Flinen-shirt', seo: 'seo', errors: 'errors' };
const DEVICES = { computer: { width: 1440, height: 900, scale: 1 }, phone: { width: 390, height: 844, scale: 2 } };
export const SHOTS = Object.entries(ROOMS).flatMap(([room, hash]) =>
  Object.entries(DEVICES).map(([device, d]) => ({ room, hash, device, ...d, file: `${DIR}/demo-${room}-${device}.png` })),
);

function page(body, { width, height, css = '' }) {
  const fonts = pathToFileURL(path.join(SITE_DIR, 'fonts')).href;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
@font-face{font-family:'Schibsted Grotesk';font-weight:400 700;src:url('${fonts}/SchibstedGrotesk-400.woff2') format('woff2')}
*{box-sizing:border-box;margin:0}
html,body{width:${width}px;height:${height}px;overflow:hidden}
body{font-family:'Schibsted Grotesk',sans-serif;color:${INK}}
.brand{display:flex;align-items:center;font-weight:600;letter-spacing:-.01em}
.btn{display:inline-block;background:hsl(210,98%,42%);color:#fff;font-weight:600;border-radius:6px;white-space:nowrap}
${css}</style></head><body>${body}</body></html>`;
}

function banner({ line, width, height }) {
  const brand = (px) => `<div class="brand" style="font-size:${px}px;gap:${px * 0.3}px">${mark(INK).replace('<svg', `<svg width="${px * 1.3}" height="${px * 1.3}"`)}convertlyft</div>`;
  const btn = (px) => `<span class="btn" style="font-size:${px}px;padding:${px * 0.55}px ${px * 1.1}px">${BUTTON[line]}</span>`;
  const words = BANNER_LINES[line];
  const base = `body{background:hsl(210,20%,99%);border:1px solid hsl(220,15%,86%);border-top:${width > 700 && height > 300 ? 10 : 4}px solid ${GREEN}}`;
  if (height === 90) {
    return page(`${brand(20)}<p>${words}</p>${btn(15)}`, { width, height, css: `${base} body{display:flex;align-items:center;gap:18px;padding:0 18px} p{flex:1;font-size:${line === 'why' ? 18 : 17}px;font-weight:700;line-height:1.2;letter-spacing:-.01em}` });
  }
  if (width === 300) {
    return page(`${brand(18)}<p>${words}</p>${btn(15)}`, { width, height, css: `${base} body{display:flex;flex-direction:column;align-items:flex-start;padding:20px 22px} p{margin:auto 0;font-size:25px;font-weight:700;line-height:1.15;letter-spacing:-.02em}` });
  }
  return page(`${brand(34)}<p>${words}</p><div class="foot">${btn(26)}<span class="url">convertlyft.example</span></div>`, {
    width,
    height,
    css: `${base} body{display:flex;flex-direction:column;padding:60px 72px} p{margin:auto 0;font-size:66px;font-weight:700;line-height:1.08;letter-spacing:-.02em;max-width:1000px}
.foot{display:flex;align-items:center;justify-content:space-between} .foot .url{font-size:24px;color:hsl(220,10%,46%)}`,
  });
}

function logo({ theme, kind, width, height }) {
  const arc = theme ? ON_DARK : INK;
  if (kind === 'mark') return page(mark(arc).replace('<svg', `<svg width="${width}" height="${height}"`), { width, height, css: 'body{background:transparent}' });
  return page(`<div class="brand" style="font-size:150px;gap:40px;color:${arc}">${mark(arc).replace('<svg', '<svg width="200" height="200"')}convertlyft</div>`, {
    width,
    height,
    css: 'body{background:transparent;display:flex;align-items:center;justify-content:center}',
  });
}

async function render() {
  const { chromium } = await import('playwright');
  const { shrinkPng } = await import('./app-stills/png.mjs');
  const { readFileSync } = await import('node:fs');
  mkdirSync(path.join(SITE_DIR, DIR), { recursive: true });
  const browser = await chromium.launch();
  const tmp = path.join(SITE_DIR, DIR, '.card.html');
  const shoot = async (html, { width, height }, file, transparent = false) => {
    const p = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    writeFileSync(tmp, html);
    await p.goto(pathToFileURL(tmp).href);
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: path.join(SITE_DIR, file), type: 'png', omitBackground: transparent });
    await p.close();
    if (!transparent) writeFileSync(path.join(SITE_DIR, file), shrinkPng(readFileSync(path.join(SITE_DIR, file))));
    console.log(`ok  ${file}`);
  };
  try {
    for (const b of BANNERS) await shoot(banner(b), b, b.file);
    for (const l of LOGOS) {
      if (l.file.endsWith('.svg')) writeFileSync(path.join(SITE_DIR, l.file), `${mark(l.theme ? ON_DARK : INK)}\n`);
      else await shoot(logo(l), l, l.file, true);
    }
  } finally {
    rmSync(tmp, { force: true });
    await browser.close();
  }
}

async function shots(base, demoPath = '/demo') {
  const { chromium } = await import('playwright');
  const { shrinkPng } = await import('./app-stills/png.mjs');
  const { readFileSync } = await import('node:fs');
  const browser = await chromium.launch();
  try {
    for (const s of SHOTS) {
      const mobile = s.device === 'phone';
      const ctx = await browser.newContext({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: s.scale, isMobile: mobile, hasTouch: mobile, colorScheme: 'light', reducedMotion: 'reduce' });
      const p = await ctx.newPage();
      await p.goto(`${base}${demoPath}?scheme=light#/${s.hash}`, { waitUntil: 'networkidle' });
      // Settled = no loading skeleton left, as the stills shooter waits.
      await p.waitForFunction(() => document.querySelector('main') && !document.querySelector('.MuiSkeleton-root'), null, { timeout: 20000 }).catch(() => console.error(`  [${s.room}] still loading after 20s`));
      // The demo's own "Back to site" link (scripts/demo-head.mjs) belongs to /demo, not to the picture.
      await p.addStyleTag({ content: '.demo-back{display:none!important}' });
      await p.waitForTimeout(1200);
      const file = path.join(SITE_DIR, s.file);
      await p.screenshot({ path: file, type: 'png' });
      writeFileSync(file, shrinkPng(readFileSync(file)));
      await ctx.close();
      console.log(`ok  ${s.file}`);
    }
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const i = process.argv.indexOf('--shots');
  await (i > -1 ? shots(process.argv[i + 1] ?? 'https://convertlyft.example', process.argv[i + 2] ?? '/demo') : render());
}
