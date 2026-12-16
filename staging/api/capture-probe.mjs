import { timingSafeEqual } from 'node:crypto';

/**
 * THE SENTRY WIRING PROBE (MVP launch S9). Hand-written and committed.
 *
 * "Does a server error on THIS deployment reach Sentry" cannot be answered by
 * a unit test or by posting from a laptop: the questions are whether the
 * vendored bundle shipped and whether `SENTRY_DSN` is set where the functions
 * run. This sends one labelled event through the same `captureAndSend` the
 * 500 boundary uses and says whether a DSN was there to send it to.
 *
 * Bearer `CRON_SECRET`, like the refill. Anything else is a 404 — an
 * unauthenticated caller must not be able to fill the owner's inbox.
 */
function authorised(req) {
  const secret = process.env.CRON_SECRET ?? '';
  const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!secret) return false;
  // BYTE lengths: timingSafeEqual throws on a byte-length mismatch.
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'POST' || !authorised(req)) {
    res.statusCode = 404;
    return res.end('{"error":"not_found"}');
  }
  const { captureAndSend } = await import('../vendor/db/server-errors.mjs');
  const record = await captureAndSend('web', new Error('Sentry wiring probe — not a fault'), { probe: true });
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ captured: record !== null, dsn_set: Boolean(process.env.SENTRY_DSN) }));
}
