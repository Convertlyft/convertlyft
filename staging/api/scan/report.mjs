/**
 * GET /api/scan/report?scan=… — a finished free scan's report data, for the free result (CVL-602, owner 2026-10-30:
 * the free result shows ALL its findings). The native-1 the claim copies into a new account, read server-side for the
 * public scan tenant only (apps/web/free-scan-report.mjs); the visitor's browser never talks to the crawler.
 *
 *   200 { native1, target, scannedAt } cached (a finished scan never changes) · 400 an id the page could not open ·
 *   404 a run the public tenant does not have (briefly cached) · 405 not GET/HEAD · 409 not finished · 429 too many
 *   reads from one sender · 502 the crawler failing, slow, or too large · 503 no crawler on this deployment.
 *   Never indexed; nothing the request sends is echoed.
 */

import { json } from '../_lib/respond.mjs';
import { clientIp, rateLimit } from '../_lib/rate-limit.mjs';

/** Reads per sender per minute (CDN hits never reach this). */
export const REPORT_RATE_PER_MIN = 60;
const CACHED = 'public, max-age=300, s-maxage=86400, stale-while-revalidate=604800';
const CACHE_BY_STATUS = { 200: CACHED, 404: 'public, s-maxage=60' };
const NOINDEX = { 'x-robots-tag': 'noindex' };

let runtimeOverride = null;
/** Test seam: { core, env, fetchImpl?, timeoutMs?, maxBytes? }, or null to restore. */
export function setScanReportRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    json(res, 405, { error: 'GET only' }, { allow: 'GET, HEAD', 'cache-control': 'no-store', ...NOINDEX });
    return;
  }
  const rt = runtimeOverride ?? { core: await import('../../vendor/web/free-scan-report.mjs'), env: process.env };
  const scan = new URL(req.url, 'http://x').searchParams.get('scan') ?? '';
  if (!rt.core.FREE_SCAN_ID.test(scan)) {
    json(res, 400, { error: 'scan id required' }, { 'cache-control': 'no-store', ...NOINDEX });
    return;
  }
  const limit = rateLimit(`scan-report:${clientIp(req)}`, REPORT_RATE_PER_MIN);
  if (!limit.ok) {
    json(res, 429, { error: 'too many requests' }, { 'retry-after': String(limit.retryAfter), 'cache-control': 'no-store', ...NOINDEX });
    return;
  }
  const read = await rt.core.readFinishedScan(rt.env, scan, {
    timeoutMs: rt.timeoutMs ?? rt.core.REPORT_TIMEOUT_MS,
    ...(rt.maxBytes ? { maxBytes: rt.maxBytes } : {}),
    ...(rt.fetchImpl ? { fetchImpl: rt.fetchImpl } : {}),
  });
  const headers = { 'cache-control': CACHE_BY_STATUS[read.ok ? 200 : read.status] ?? 'no-store', ...NOINDEX };
  if (!read.ok) {
    json(res, read.status, { error: read.reason }, headers);
    return;
  }
  if (req.method === 'HEAD') {
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.end();
    return;
  }
  json(res, 200, read.report, headers);
}
