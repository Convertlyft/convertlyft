/**
 * GET|HEAD /api/scan/og?scan=<id> — CVL-607 (epic CVL-599 S7): the 1200×630 card a shared result link shows, for a
 * FINISHED and scored free scan: its site, its score and the pages it read (staging/api/_lib/scan-share.mjs ogSvg),
 * drawn by @resvg/resvg-wasm (pinned in staging/package.json; this function only) in Schibsted Grotesk, the site's own
 * face (SIL OFL 1.1, staging/api/_lib/og-font/OFL.txt). Anything else, a bad id, too many reads or a failure, is a
 * redirect to the page's static card, so a link always has an image.
 *
 * A finished scan never changes, so its card is cached long, per scan id.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { clientIp, rateLimit } from '../_lib/rate-limit.mjs';
import { SCAN_ID, ogSvg, shareOf } from '../_lib/scan-share.mjs';

export const OG_RATE_PER_MIN = 60;
export const OG_TIMEOUT_MS = 4000;
const STATIC_CARD = '/assets/og/seo-audit.png';
const CARD_CACHE = 'public, max-age=86400, s-maxage=2592000, stale-while-revalidate=604800';

let runtimeOverride = null;
/** Test seam: { read(scanId) -> { status, score }, render(svg) -> Uint8Array } — null to restore. */
export function setScanOgRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

/** The real renderer: the wasm and the font from the deployment (vercel.json includeFiles). Each render frees what it
 *  made, so nothing waits on the wasm-bindgen finalizer. */
async function loadResvg() {
  const resvg = await import('@resvg/resvg-wasm');
  const require = createRequire(import.meta.url);
  // Once per process: a start that failed after this (the font, say) is retried without initialising twice.
  await resvg.initWasm(readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm'))).catch((error) => {
    if (!/Already initialized/.test(String(error?.message))) throw error;
  });
  const font = readFileSync(new URL('../_lib/og-font/SchibstedGrotesk.ttf', import.meta.url));
  return (svg) => {
    const r = new resvg.Resvg(svg, {
      fitTo: { mode: 'width', value: 1200 },
      font: { fontBuffers: [font], defaultFontFamily: 'Schibsted Grotesk', loadSystemFonts: false },
    });
    const image = r.render();
    const png = image.asPng();
    image.free();
    r.free();
    return png;
  };
}

let rendererP = null;
/**
 * The renderer, started ONCE per instance however many requests arrive together (review of #1911: two cold requests
 * each ran initWasm, two wasm instances existed, and the finalizer's "recursive use of an object" took Node down).
 * A start that fails is forgotten, so the next request tries again. `load` is the test's seam.
 */
export function realRender(load = loadResvg) {
  rendererP ??= load().catch((error) => { rendererP = null; throw error; });
  return rendererP;
}
export function resetRendererForTesting() { rendererP = null; }

/**
 * CVL-822: ONE crawler read, the run's status. It carries the run's stored score (spider route.ts: the same score
 * /api/crawl/score answers), checked by scoreOf. Two reads queued behind each other on the crawler and missed the budget.
 */
export function spiderRead(spider, env = process.env) {
  const ws = spider.PUBLIC_SCAN_TENANT;
  return async (runId) => {
    const status = await spider.spiderStatus(env, { ws, runId });
    return { status, score: spider.scoreOf(status) };
  };
}

async function runtime() {
  if (runtimeOverride) return runtimeOverride;
  const spider = await import('../../vendor/web/seo-spider-client.mjs');
  return { read: spiderRead(spider), render: async (svg) => (await realRender())(svg) };
}

function canonical(res, location) {
  res.statusCode = 301;
  res.setHeader('location', location);
  res.setHeader('cache-control', 'public, max-age=86400, s-maxage=2592000');
  return res.end();
}

function fallback(res) {
  res.statusCode = 302;
  res.setHeader('location', STATIC_CARD);
  res.setHeader('cache-control', 'no-store');
  return res.end();
}

const within = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), ms))]);

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, HEAD');
    return res.end();
  }
  const url = new URL(req.url ?? '/', 'http://x');
  const scanId = url.searchParams.get('scan') ?? '';
  if (!SCAN_ID.test(scanId)) return fallback(res);
  // One URL per card: any other query would miss the CDN's copy every time (review of #1911).
  if (url.search !== `?scan=${scanId}`) return canonical(res, `/api/scan/og?scan=${scanId}`);
  if (!rateLimit(`scan-og:${clientIp(req)}`, OG_RATE_PER_MIN).ok) return fallback(res);
  try {
    const rt = await runtime();
    const { status, score } = await within(rt.read(scanId), rt.timeoutMs ?? OG_TIMEOUT_MS);
    const share = shareOf(status, score);
    if (!share) return fallback(res);
    const png = await rt.render(ogSvg(share));
    res.statusCode = 200;
    res.setHeader('content-type', 'image/png');
    res.setHeader('cache-control', CARD_CACHE);
    res.setHeader('x-robots-tag', 'noindex');
    return res.end(req.method === 'HEAD' ? undefined : Buffer.from(png));
  } catch (error) {
    console.error('[cvl-scan-og] the static card instead:', error?.message ?? error);
    return fallback(res);
  }
}
