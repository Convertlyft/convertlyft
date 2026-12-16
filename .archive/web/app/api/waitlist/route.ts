import { EMAIL_ERROR, getDb, isEmail } from '@convertlyft/db';
import { clientIp, sharedRateLimit } from '../../../lib/rate-limit';
import { assertSameOrigin } from '../../../lib/same-origin';

/** Per-sender ceiling for an open write. Generous for a human, tight for a script. */
const MAX_PER_MINUTE = 20;

/**
 * POST /api/waitlist — the landing page's email capture (CVL-72 / S9).
 * Body: { email }.
 *
 * Open and unauthenticated by design (the page is public and signup is
 * invite-gated), so everything it can defend is defended at the boundary:
 * format + length validated here, per-IP rate limit, and nothing from the
 * request is stored beyond the normalized address.
 *
 * WHAT THE LIMIT IS WORTH, honestly: lib/rate-limit's Map lives in ONE
 * process, so N instances mean N times this ceiling and a restart resets every
 * window. It raises the cost of a flood; it does not cap one. It matters most
 * here — this is the only fully unauthenticated write in the product — so if
 * the ceiling ever has to actually hold, this is the first route to move onto
 * Redis or Postgres.
 *
 * The response is the SAME for a new address and one already on the list
 * (PRD "Waitlist contract"): a resubmit reads as success to the visitor, and
 * the endpoint can't be used to probe who signed up.
 */
export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  // CVL-25 / M3(a). This keyed on the LEFTMOST X-Forwarded-For entry, which is
  // the value the CLIENT sent: rotating one header gave 25 of 25 accepted
  // where a fixed address gave 20 accepted and 5 refused. A budget the caller
  // can reset by editing a header is not a budget. `clientIp` reads the
  // proxy's own header instead.
  const limit = await sharedRateLimit(`waitlist:${clientIp(req)}`, MAX_PER_MINUTE);
  if (!limit.ok) {
    return Response.json(
      { error: 'too many requests' },
      { status: 429, headers: { 'retry-after': String(limit.retryAfter) } },
    );
  }

  let body: { email?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  // The one shared validator (CVL-25 / M4). The old `[^\s@]+@[^\s@]+\.[^\s@]+`
  // admitted every C0 control character — `\s` does not match NUL — so a NUL
  // byte reached Postgres through the most exposed endpoint in the product and
  // 500'd unhandled, unauthenticated.
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!isEmail(email)) {
    return Response.json(
      { errors: [{ field: 'email', message: EMAIL_ERROR }] },
      { status: 400 },
    );
  }

  await (await getDb()).addWaitlistEmail(email);
  return Response.json({ ok: true }, { status: 200 });
}
