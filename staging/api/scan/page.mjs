/**
 * GET|HEAD /seo-audit?scan=<id> (staging/middleware.js rewrites it here, on our own hosts). One page function for two
 * stories, both about a FINISHED free scan's result link; anything else is the static page as it is served today, so
 * the stream, an expired link's reopen and a bad link all behave as before.
 *
 *   CVL-607 (S7)   its share tags (title, og:, twitter:) name the site and the crawler's score, and og:image is
 *                  /api/scan/og's card (staging/api/_lib/scan-share.mjs) — a finished and SCORED scan;
 *   CVL-602 R2     its report is rendered on the server into the page's slot and hydrated by /seo-audit-report.js
 *                  (apps/web/free-scan-page.mjs injectReport), so it paints with its findings — a finished scan whose
 *                  report reads.
 *
 * The page is the built seo-audit.html from the deployment (vendor/web/seo-audit-page.mjs, written by
 * scripts/build-staging.mjs): never fetched over HTTP. A finished scan's page is cached at the CDN only when its one
 * crawler read (CVL-822) gave a definite answer (review of #1797): a read that failed, timed out or came back empty for a moment answers the
 * best page it has, no-store, so one crawler blip never strips a link's preview or its report for a day. A running,
 * gone, bad or throttled scan: the static page, no-store. Every answer is noindex.
 */

import { clientIp, rateLimit } from '../_lib/rate-limit.mjs';
import { SCAN_ID, shareOf, withShareTags } from '../_lib/scan-share.mjs';

/** Server renders per sender per minute (CDN hits never reach this); past it, the static page. */
export const PAGE_RATE_PER_MIN = 60;
/** The crawler's read before the static page is served instead. */
export const PAGE_TIMEOUT_MS = 4000;
const FINISHED = 'public, max-age=300, s-maxage=86400, stale-while-revalidate=604800';
const NO_STORE = 'no-store';

let runtimeOverride = null;
/** Test seam: { html, core?: { readFinishedScan, injectReport, renderFreeScanReport }, env?, fetchImpl?, origin?,
 *  timeoutMs? } — null to restore. Without `core` nothing is read: the static page. */
export function setScanPageRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

async function runtime() {
  if (runtimeOverride) return runtimeOverride;
  const [page, core] = await Promise.all([import('../../vendor/web/seo-audit-page.mjs'), import('../../vendor/web/free-scan-page.mjs')]);
  return { html: page.default, core, env: process.env };
}

function send(req, res, html, cache) {
  res.statusCode = 200;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', cache);
  res.setHeader('x-robots-tag', 'noindex');
  res.end(req.method === 'HEAD' ? undefined : html);
}

const within = (p, ms) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), ms))]);

/** A definite "no report" from the crawler: the id is bad, the scan is gone or not finished. Anything else is a moment. */
const SURE_NO_REPORT = new Set([400, 404, 409]);

/**
 * CVL-822 (owner, 7 Nov): ONE crawler read per render. The crawler holds its process for each status read, so reads
 * asked together queue: the share's status and score beside the report's status ended at 10.7 s on 386cc554 (7 Nov),
 * past the budget. The report carries the share's inputs (native-1: run, documents, the crawler's score, scoreOf).
 *
 * { page, share, sure }: the report's page (or null), the share (or null), and whether that answer is definite. A
 * definite "no report" or a page with no slot is definite; a crawler failure or timeout, or a render that throws
 * (logged), is not.
 */
async function scanPage(rt, html, scanId, ms) {
  const read = await rt.core.readFinishedScan(rt.env, scanId, { timeoutMs: ms, ...(rt.fetchImpl ? { fetchImpl: rt.fetchImpl } : {}) });
  if (!read?.ok) return { page: null, share: null, sure: SURE_NO_REPORT.has(read?.status) };
  const native1 = read.report?.native1;
  const share = shareOf(native1, native1?.score);
  try {
    return { page: rt.core.injectReport(html, { report: read.report, markup: rt.core.renderFreeScanReport(native1) }), share, sure: true };
  } catch (error) {
    console.error('[cvl-scan-page] the report did not render; the page without it:', error?.message ?? error);
    return { page: null, share, sure: false };
  }
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.setHeader('allow', 'GET, HEAD');
    return res.end();
  }
  const rt = await runtime();
  const url = new URL(req.url ?? '/', 'http://x');
  const scanId = url.searchParams.get('scan') ?? '';
  if (!SCAN_ID.test(scanId)) return send(req, res, rt.html, NO_STORE);
  // NO redirect to a canonical query here (review of #1911 r2): after the middleware's rewrite this may see the
  // visitor's own query (archive-router.mjs), and a 301 would strip their utm_* and fbclid, or loop on ?scan=x&scan=x.
  // The middleware already rewrites to exactly ?scan=<id>; og.mjs, only ever fetched directly, keeps its 301.
  if (!rateLimit(`scan-page:${clientIp(req)}`, PAGE_RATE_PER_MIN).ok) return send(req, res, rt.html, NO_STORE);
  if (!rt.core) return send(req, res, rt.html, NO_STORE);
  let read;
  try {
    read = await within(scanPage(rt, rt.html, scanId, rt.timeoutMs ?? PAGE_TIMEOUT_MS), rt.timeoutMs ?? PAGE_TIMEOUT_MS);
  } catch (error) {
    console.error('[cvl-scan-page] the read failed:', error?.message ?? error);
    return send(req, res, rt.html, NO_STORE);
  }
  const { page, share, sure } = read;
  if (!share && !page) return send(req, res, rt.html, NO_STORE);
  const tagged = share ? withShareTags(page ?? rt.html, share, { origin: rt.origin ?? 'https://convertlyft.example', scanId }) : page;
  return send(req, res, tagged, sure ? FINISHED : NO_STORE);
}
