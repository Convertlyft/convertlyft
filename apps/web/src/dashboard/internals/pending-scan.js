// THE FREE SCAN, CARRIED THROUGH SIGN-UP (fix batch 2026-10-10).
//
// /seo-audit keeps the run id in localStorage `cvl_scan_id`, and /start hands it
// on as `?scan=` — to the provider doors and, since this batch, to the email
// door (/app/?email=…&scan=…#/signup). The OAuth callback claims a scan
// server-side (staging/api/_lib/gate.mjs stitchAtSignIn). The email door has no
// such moment, so the gate keeps the id under the SAME key and, after an email
// sign-in, opens the SEO room's crawl findings — whose existing claim
// (seo/room/screens/audit/CrawlKeep.jsx ScanClaim → `claim-scan`) takes it.
// One claim endpoint, not a second.
//
// Pure apart from the one hook at the bottom, pinned by tests/pending-scan.test.ts.

import * as React from 'react';

export const SCAN_KEY = 'cvl_scan_id';

/** Where a sign-in carrying a scan lands: the crawl findings, where it is claimed and shown. */
export const SCAN_LANDING = '#/seo?area=site&view=findings';

// The run id the crawler hands out — the same shape staging/api/_lib/oauth.mjs
// isScanId and /start accept. Anything else in a URL is somebody else's text.
const RUN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRunId = (v) => typeof v === 'string' && RUN_RE.test(v);

/** The id this browser kept, or null. Never throws (a private window can). */
export function readPendingScan(store) {
  try {
    const v = store ? store.getItem(SCAN_KEY) : null;
    return isRunId(v) ? v : null;
  } catch {
    return null;
  }
}

/** The scan this sign-in carries: `?scan=` (kept for later), else the kept copy, else null. */
export function pendingScan(search, store) {
  let fromUrl = null;
  try {
    fromUrl = new URLSearchParams(search ?? '').get('scan');
  } catch {
    fromUrl = null;
  }
  if (isRunId(fromUrl)) {
    try {
      store?.setItem(SCAN_KEY, fromUrl);
    } catch {
      // Not kept: the doors on this screen still carry it.
    }
    return fromUrl;
  }
  return readPendingScan(store);
}

/**
 * The provider doors' query: the invite token, the scan and (admin A3) a promo code, each only when there is one.
 * @param {{ inviteToken: string | null, scan: string | null, promo?: string | null }} q
 */
export function doorQuery({ inviteToken, scan, promo = null }) {
  const q = [];
  if (inviteToken) q.push(`invite=${encodeURIComponent(inviteToken)}`);
  if (scan) q.push(`scan=${encodeURIComponent(scan)}`);
  if (promo) q.push(`promo=${encodeURIComponent(promo)}`);
  return q.length ? `?${q.join('&')}` : '';
}

/** The host the crawler said it scanned, or null — never a guess. */
export function scanHost(startUrl) {
  if (typeof startUrl !== 'string' || startUrl.trim() === '') return null;
  try {
    return new URL(startUrl).host || null;
  } catch {
    return null;
  }
}

/** The notice above the doors when a scan is waiting; `strong` is the host to set in bold. */
export function scanWaitingLine(host) {
  const tail = 'It opens in your workspace as soon as you are in.';
  return host
    ? { text: `Your scan of ${host} is waiting. ${tail}`, strong: host }
    : { text: `Your free scan is waiting. ${tail}`, strong: null };
}

/**
 * The host of a scan, read from the crawler's own first frame and the stream
 * closed at once. Null until (and unless) it answers — the notice then says
 * "your free scan" rather than naming a site it was not told. The stream is
 * read from our own origin, as /seo-audit reads it (/api/scan/stream,
 * staging/api/scan/stream.mjs, CVL-462 F06).
 */
export function useScanHost(scan) {
  const [host, setHost] = React.useState(null);
  React.useEffect(() => {
    setHost(null);
    if (!scan || typeof EventSource === 'undefined') return undefined;
    let es;
    try {
      es = new EventSource(`/api/scan/stream?scanId=${encodeURIComponent(scan)}`);
    } catch {
      return undefined;
    }
    const close = () => es.close();
    es.addEventListener('open', (e) => {
      // The browser's own `open` (the connection) carries no data; the
      // crawler's `open` frame is the one with the address.
      if (typeof e.data !== 'string') return;
      try {
        setHost(scanHost(JSON.parse(e.data)?.startUrl));
      } catch {
        // A frame we cannot read names nothing.
      }
      close();
    });
    es.onerror = close;
    return close;
  }, [scan]);
  return host;
}
