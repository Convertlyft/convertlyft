import { isProduction, loadSinkRuntime, readRawBody } from '../_lib/sinks.mjs';

/**
 * POST /api/webhooks/resend — Resend delivery events into email_log (admin
 * slice A6, 0258; decisions §9, R22).
 *
 *   200 { outcome }  applied | duplicate (same svix-id again) | stale (would move
 *                    the status backwards) | unknown (not one of our sends: other
 *                    senders share the Resend account) | ignored (opened, clicked …)
 *   400              svix headers missing, or a signed body that is not an event
 *   401              signature wrong, or timestamp more than 5 minutes off
 *   404              not production (previews hold the production database)
 *   405              not POST
 *   413              body over 64 KB
 *   503              RESEND_WEBHOOK_SECRET unset (fail closed), or no database —
 *                    both make Resend retry, so nothing is lost while it is fixed
 *
 * Svix verification by hand (node:crypto, no SDK) over the RAW bytes, in
 * packages/db/src/platform-sinks.ts (`verifySvix`). The owner registers this
 * URL in Resend and sets the endpoint's signing secret as RESEND_WEBHOOK_SECRET.
 */

const MAX_BODY = 64 * 1024;

let runtimeOverride = null;
/** Test seam: { driver, sinks } — null to restore. */
export function setResendWebhookRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

function answer(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

const header = (req, name) => {
  const v = req.headers?.[name];
  return Array.isArray(v) ? v[0] : v ?? null;
};

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!isProduction()) return answer(res, 404, { error: 'not_found' });
  if ((req.method ?? '').toUpperCase() !== 'POST') return answer(res, 405, { error: 'this endpoint answers POST' });
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return answer(res, 503, { error: 'webhook not configured' });

  const raw = await readRawBody(req, MAX_BODY);
  if (raw === null) return answer(res, 413, { error: 'body too large' });

  const { driver, sinks } = runtimeOverride ?? (await loadSinkRuntime());
  const svix = { id: header(req, 'svix-id'), timestamp: header(req, 'svix-timestamp'), signature: header(req, 'svix-signature') };
  const verdict = sinks.verifySvix(svix, raw, secret);
  if (verdict === 'malformed') return answer(res, 400, { error: 'svix headers missing' });
  if (verdict !== 'ok') return answer(res, 401, { error: 'signature refused' });

  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    return answer(res, 400, { error: 'not JSON' });
  }
  const type = event?.type;
  const resendId = event?.data?.email_id;
  if (typeof type !== 'string' || typeof resendId !== 'string' || resendId.length === 0 || resendId.length > 100) {
    return answer(res, 400, { error: 'not a Resend email event' });
  }
  if (!driver) return answer(res, 503, { error: 'database unavailable' });

  const created = Date.parse(event.created_at);
  try {
    const outcome = await sinks.applyResendEvent(driver, {
      svixId: svix.id,
      resendId,
      eventType: type,
      at: Number.isFinite(created) ? new Date(created) : new Date(),
    });
    return answer(res, 200, { outcome });
  } catch (error) {
    console.error('[cvl-resend-webhook] not applied:', error instanceof Error ? error.message : String(error));
    return answer(res, 503, { error: 'not applied' });
  }
}
