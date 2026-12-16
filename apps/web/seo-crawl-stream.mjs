// THE CRAWL, LIVE ON THE TAB — the spider's event stream, proxied.
//
// The spider streams every crawl (`/api/crawl/stream`: open, page, progress,
// [removed when published: a note that named a real site or a private business detail]
// the in-app audit polled a summary every fifteen seconds instead, a spinner
// that eventually became a table. The owner asked for the crawl to "stream
// the information rather than one push". This is that wire.
//
// WHY A PROXY AND NOT THE BROWSER TALKING TO THE SPIDER. The spider takes the
// crawler token and the workspace header; a browser holds neither, and must
// hold neither — the token is the whole of the spider's authorization. So the
// session-gated wrapper (`staging/api/seo/[[...path]].mjs`) admits the owner,
// and this hands the frames through under the workspace's own tenant, byte
// for byte. Nothing here reads a frame or computes a fact about the site.
//
// The stream ends when the spider's does (`done`), when the browser leaves,
// or at a wall-clock ceiling under the serverless function's own — a crawl
// that outlives it is unaffected; the client reconnects and the spider
// replays every page frame from the start, so nothing is lost.

import { hasSpiderCredentials, spiderBase, spiderToken } from './seo-spider-client.mjs';

/** Under a serverless function's ceiling. The spider's own stream cap is 30
 *  minutes; a 100-page crawl finishes well inside this, and one that does not
 *  is picked up again by the reconnect. */
export const STREAM_MAX_MS = 240_000;

export async function streamCrawl(req, res, { env, ws, runId }) {
  if (!hasSpiderCredentials(env)) {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'The crawler is not configured on this deployment.' }));
    return;
  }
  await relay(res, `${spiderBase(env)}/api/crawl/stream?runId=${encodeURIComponent(runId)}`, {
    authorization: `Bearer ${spiderToken(env)}`, 'x-workspace-id': String(ws),
  });
}

/**
 * CVL-462 F06: the FREE SCAN's stream (/api/scan/stream on the crawler), read from our own origin so a visitor's
 * browser never talks to the crawler for it. Anonymous upstream as it is on the crawler: no token, no workspace —
 * [removed when published: a note that named a real site or a private business detail]
 */
export async function streamScan(req, res, { env, scanId }) {
  if (!spiderBase(env)) {
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'The crawler is not configured on this deployment.' }));
    return;
  }
  await relay(res, `${spiderBase(env)}/api/scan/stream?scanId=${encodeURIComponent(scanId)}`, {});
}

async function relay(res, url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STREAM_MAX_MS);
  let upstream;
  try {
    upstream = await fetch(url, { headers: { ...headers, accept: 'text/event-stream' }, signal: controller.signal });
  } catch {
    clearTimeout(timer);
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'The crawler could not be reached.' }));
    return;
  }
  if (!upstream.ok || !upstream.body) {
    clearTimeout(timer);
    // The spider answers `{ error }`. Its sentence is passed on; its body never
    // is — it can carry a crawled page's markup.
    let detail = `HTTP ${upstream.status}`;
    try {
      const j = await upstream.json();
      if (typeof j?.error === 'string') detail = j.error;
    } catch {
      /* keep the status */
    }
    res.writeHead(upstream.status === 404 ? 404 : 502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: detail }));
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  // The browser left: stop reading upstream so an abandoned tab does not pin
  // a poller on the spider.
  res.on('close', () => controller.abort());

  const reader = upstream.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!res.write(value)) await new Promise((r) => res.once('drain', r));
    }
  } catch {
    // Aborted — by the ceiling or by the browser. Either way the wire closes
    // below and the client's reconnect decides what happens next.
  } finally {
    clearTimeout(timer);
    try {
      res.end();
    } catch {
      /* already gone */
    }
  }
}
