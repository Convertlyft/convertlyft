/**
 * GET /api/scan/stream?scanId=… — the free scan's live stream, from convertlyft.example (CVL-462 F06, owner 2026-10-26).
 *
 * /seo-audit (Home Page/site/seo-audit.js) and the /app scan notice (pending-scan.js) open this instead of the
 * crawler's own origin, so a visitor's browser never talks to the crawler for the stream. The frames are the crawler's,
 * byte for byte (apps/web/seo-crawl-stream.mjs streamScan); it is anonymous there and anonymous here, and no token
 * goes upstream. The scan START (POST /api/scan) stays on the crawler: it limits per visitor address, and from here
 * every visitor would arrive as one of Vercel's.
 *
 *   200 text/event-stream · 400 no scan id, or one the crawler could not have issued · 404/502 the crawler's refusal
 *   sentence · 405 not GET · 503 no crawler address on this deployment
 */

import { json } from '../_lib/respond.mjs';

/** The crawler's run ids are uuids; links in the wild carry 8 to 80 characters of the same alphabet. */
const SCAN_ID = /^[A-Za-z0-9_-]{1,128}$/;

let runtimeOverride = null;
/** Test seam: { relay, env } — the relay module and the environment — or null to restore. */
export function setScanStreamRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    json(res, 405, { error: 'GET only' }, { allow: 'GET' });
    return;
  }
  const scanId = new URL(req.url, 'http://x').searchParams.get('scanId') ?? '';
  if (!SCAN_ID.test(scanId)) {
    json(res, 400, { error: 'scanId required' });
    return;
  }
  const { relay, env } = runtimeOverride ?? { relay: await import('../../vendor/web/seo-crawl-stream.mjs'), env: process.env };
  await relay.streamScan(req, res, { env, scanId });
}
