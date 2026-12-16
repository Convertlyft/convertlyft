import { timingSafeEqual } from 'node:crypto';
import { isProduction, loadSinkRuntime, readRawBody } from '../_lib/sinks.mjs';

/**
 * POST /api/internal/sink — the platform's own sinks (admin slice A6, 0258).
 *
 *   body  { type: 'error', record }   → platform_errors (upsert by fingerprint)
 *         { type: 'email', entry }    → email_log (one row per send, recipient masked)
 *   204   written
 *   400   not JSON, or not one of the two shapes
 *   404   not production, not POST, or not the bearer — an unknown caller learns nothing
 *   413   body over 16 KB
 *   503   the database could not be reached or refused the write
 *
 * WHO CALLS IT. `captureAndSend` (packages/db/src/server-errors.ts) and both
 * Resend lanes, through packages/db/src/platform-sink-client.ts — a bounded
 * fetch, so none of them imports pg. Bearer `CVL_SINK_SECRET`, set only on
 * production hosts. PRODUCTION ONLY: staging and previews point at the
 * production database.
 *
 * A failure here is written to stderr only, never sent: sending it would post
 * back to this door.
 */

const MAX_BODY = 16 * 1024;

let runtimeOverride = null;
/** Test seam: { driver, sinks } — null to restore. */
export function setSinkRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

function authorised(req) {
  const secret = process.env.CVL_SINK_SECRET ?? '';
  const given = String(req.headers?.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!secret || !given) return false;
  // BYTE lengths: timingSafeEqual throws on a byte-length mismatch.
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function answer(res, status, body) {
  res.statusCode = status;
  if (body === undefined) return res.end();
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!isProduction() || (req.method ?? '').toUpperCase() !== 'POST' || !authorised(req)) {
    return answer(res, 404, { error: 'not_found' });
  }

  const raw = await readRawBody(req, MAX_BODY);
  if (raw === null) return answer(res, 413, { error: 'body too large' });
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    return answer(res, 400, { error: 'not JSON' });
  }

  const { driver, sinks } = runtimeOverride ?? (await loadSinkRuntime());
  const body = sinks.parseSinkBody(parsed);
  if (!body) return answer(res, 400, { error: 'not a sink record' });
  if (!driver) return answer(res, 503, { error: 'database unavailable' });

  try {
    if (body.type === 'error') await sinks.recordPlatformError(driver, body.record);
    else await sinks.recordEmailSend(driver, body.entry);
  } catch (error) {
    console.error('[cvl-sink] not written:', body.type, error instanceof Error ? error.message : String(error));
    return answer(res, 503, { error: 'not written' });
  }
  return answer(res, 204);
}
