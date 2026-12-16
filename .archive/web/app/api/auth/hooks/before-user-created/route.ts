import { beforeUserCreatedVerdict, verifyHookSignature } from '../../../../../lib/gotrue-hook';

/**
 * POST /api/auth/hooks/before-user-created — GoTrue's Before User Created
 * hook (CVL-229).
 *
 * CVL-257 — CALLED FROM OUTSIDE THIS REPOSITORY. GoTrue invokes it from its
 * own servers, as `middleware.ts` already records at length. Nothing here
 * calls it and nothing here should.
 *
 * Enabled in the project's auth config, it runs inside the
 * transaction that would create the row, and an `error` in the body aborts it
 * (`internal/hooks/hookserrors/hookserrors.go`, read by the invoker at
 * `hookshttp.go:171-188` on a 200/202 with a JSON content-type; v2.195.0).
 *
 * THIS ROUTE IS IN THE SIGNUP PATH. While the hook is enabled, GoTrue cannot
 * create a user without a verdict from here, so an outage here stops account
 * creation — including OAuth. That is the accepted cost of closing the anon
 * key's write to `auth.users`: every account today is invite-only and
 * low-volume, and failing closed beats failing open on the auth table.
 */
export async function POST(req: Request): Promise<Response> {
  // No same-origin guard: the caller is GoTrue's server, not a browser, so it
  // sends no Origin. The signature is the whole of the authentication here.
  const secret = process.env.GOTRUE_HOOK_SECRET;
  if (!secret) {
    // 401 becomes "Hook requires authorization token" upstream and the signup
    // fails, and it is NOT retried (hookshttp.go:213-214, v2.195.0). A hook
    // must not be issuing allow verdicts.
    console.error('before-user-created hook refused: GOTRUE_HOOK_SECRET is not set');
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  // The signature covers the bytes, so the body is read once as text and only
  // then parsed — re-serialising it would sign something GoTrue never sent.
  const body = await req.text();
  if (!verifyHookSignature(secret, req.headers, body, Math.floor(Date.now() / 1000))) {
    return Response.json({ error: 'unauthorized' }, { status: 401 });
  }

  let payload: unknown = null;
  try {
    payload = JSON.parse(body);
  } catch {
    // Unparseable from a caller that just proved it holds the secret: refuse
    // the creation rather than guess what it meant.
  }

  const verdict = beforeUserCreatedVerdict(payload);
  if (verdict.allow) return Response.json({});
  return Response.json({ error: { http_code: verdict.httpCode, message: verdict.message } });
}
