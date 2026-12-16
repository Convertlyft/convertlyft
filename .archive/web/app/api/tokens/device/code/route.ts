import {
  DeviceCodeMintExhausted,
  InvalidDeviceCodeRequest,
  getDb,
  requestDeviceCode,
} from '@convertlyft/db';
import { clientIp, sharedRateLimit } from '../../../../../lib/rate-limit';

/**
 * POST /api/tokens/device/code — RFC 8628 step 1 (CVL-175).
 *
 * Unauthenticated on purpose: this is the FIRST call a headless agent makes,
 * before it has any credential at all. `client_id` is freeform — there is no
 * client registry — and exists to be shown on the approval screen, not to
 * authenticate anything.
 */

/**
 * CVL-239. Unauthenticated and unlimited is what made this an unbounded write:
 * every call INSERTs a `device_codes` row, and the only validation an attacker
 * has to pass is "a non-empty string and a non-empty array of strings".
 *
 * Keyed on the address the PROXY reports, never on `client_id` — that field is
 * chosen by the caller and has no registry behind it, so keying on it would be
 * handing the flood its own budget dial. Ten a minute is the ceiling the two
 * other anonymous account-shaped routes use (`signup`, `reset`); a real agent
 * calls this once and retries at most a handful of times.
 *
 * What this buys is documented at the top of lib/rate-limit.ts and is a COST,
 * not a cap: the Map is per-process, so N instances mean N times this number.
 * The write it bounds is cheap to make and permanent, which is why it is worth
 * raising the price even when the ceiling cannot be exact.
 */
const MAX_DEVICE_CODES_PER_IP = 10;

export async function POST(req: Request): Promise<Response> {
  // Before the body is even read. A malformed request costs the same budget as
  // a well-formed one — otherwise the cheapest flood is the invalid one, and
  // the parse it skips is not where the cost is anyway.
  const limit = await sharedRateLimit(`device-code:${clientIp(req)}`, MAX_DEVICE_CODES_PER_IP);
  if (!limit.ok) {
    // The same answer the three account-shaped siblings give, deliberately —
    // `auth/login`, `auth/reset` and `auth/signup` all answer exactly this; the
    // two ingest routes say `rate limited` instead, and following the pair a
    // headless CLIENT meets rather than the pair a browser tag meets is the
    // reason for the choice. A JSON body and a `retry-after`, never a bare 500.
    // NOT RFC 8628's `slow_down`, which is defined for the TOKEN endpoint's
    // polling loop — returning it here would tell a client to widen a poll
    // interval it does not yet have.
    return Response.json(
      { error: 'too many requests' },
      { status: 429, headers: { 'retry-after': String(limit.retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }
  const { client_id, scopes } = (body ?? {}) as { client_id?: unknown; scopes?: unknown };
  if (typeof client_id !== 'string' || client_id.trim() === '') {
    return Response.json({ error: 'client_id is required' }, { status: 400 });
  }
  if (!Array.isArray(scopes) || scopes.length === 0 || !scopes.every((s) => typeof s === 'string')) {
    return Response.json({ error: 'scopes must be a non-empty array of strings' }, { status: 400 });
  }

  const db = await getDb();
  let result;
  try {
    result = await requestDeviceCode(db.rawDriver(), { clientId: client_id, scopes });
  } catch (error) {
    // CVL-244. Two different failures wore one answer. Ours-on-purpose keeps
    // its exact sentence, because that sentence IS the API contract for an
    // unauthenticated endpoint with no other documentation of what it rejects.
    if (error instanceof InvalidDeviceCodeRequest) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    // The detail goes to the server log, never to the caller — and as a bounded
    // STRING, not the error object. CVL-239's rate limit is now above this on
    // the same route, so the log line is bounded too — but the bound is
    // per-process and this route is unauthenticated, so a full object with a
    // stack would still turn an outage into a second incident. Same shape
    // `replay-sweep.ts` already uses. (This comment said "also unlimited"
    // until #82 merged; the ceiling above is what changed, not the reasoning.)
    console.error(`device code request failed: ${String(error).slice(0, 200)}`);
    if (error instanceof DeviceCodeMintExhausted) {
      // Transient by definition: the code space was crowded this second. The
      // caller is a polling CLI, so it is told to come back rather than left to
      // read a 500 as permanent.
      return Response.json(
        { error: 'could not issue a device code' },
        { status: 503, headers: { 'retry-after': '1' } },
      );
    }
    // Anything else is ours-by-accident — the driver, a bug. One sentence and a
    // 500, because a 400 here would blame a request that was valid.
    return Response.json({ error: 'could not issue a device code' }, { status: 500 });
  }

  const url = new URL(req.url);
  const verificationUri = `${url.protocol}//${url.host}/app/device`;
  return Response.json(
    {
      device_code: result.deviceCode,
      user_code: result.userCode,
      verification_uri: verificationUri,
      verification_uri_complete: `${verificationUri}?user_code=${encodeURIComponent(result.userCode)}`,
      expires_in: result.expiresIn,
      interval: result.interval,
    },
    { status: 200 },
  );
}
