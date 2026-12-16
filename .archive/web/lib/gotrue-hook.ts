import { createHmac, timingSafeEqual } from 'node:crypto';
import { OAUTH_PROVIDERS } from './oauth-providers';

/**
 * CVL-229 — the Before User Created hook, which is the only knob that closes
 * public GoTrue signup without closing OAuth with it.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * and no captcha. That mints auto-confirmed `auth.users` rows around the
 * invite gate. It is auth-table abuse, not app access — those accounts carry
 * no `cvl_invited` receipt and `app/api/auth/login/route.ts:99` refuses them a
 * cookie — but it is the wrong posture to launch on.
 *
 * EVERY LINE NUMBER BELOW IS supabase/auth **v2.195.0** — the tag recorded in
 * `supabase/.temp/gotrue-version`, which is what production runs. A review
 * caught the first version of this comment citing `master`, where the same
 * facts sit on different lines; a citation that does not resolve against the
 * running version is not evidence, however true the claim is.
 *
 * `disable_signup=true` is NOT the fix, and this is measured rather than
 * assumed. GoTrue reads that flag in exactly two places: `internal/api/
 * signup.go:104`, the public endpoint, and `internal/api/external.go:317`,
 * inside the `models.CreateAccount` branch — which is a first-time OAuth
 * identity. `internal/api/admin.go` reads it in neither. So the flag would
 * leave our own signup working (it admin-creates) and break the first-time
 * Google/GitHub sign-in that `gateOAuthAccount` exists to serve: an invited
 * teammate who clicks "continue with Google" is created by that branch and
 * only then meets our invite gate.
 *
 * The hook fires in exactly the same two places — `signup.go:156` and
 * `external.go:234` — and nowhere in `admin.go`. So a hook that refuses
 * `provider === "email"` is precisely "disable_signup for the public email
 * endpoint only": the anon-key path dies, OAuth onboarding lives, and our own
 * admin-created accounts never reach this code at all.
 *
 * The anon key cannot talk its way past this. `SignupParams.Provider` carries
 * `json:"-"`, so the request body cannot set it; `app_metadata` is built
 * server-side at `signup.go:139` from `params.Provider`, which only
 * `ConfigureDefaults()` assigns. A caller controls `data`, which becomes
 * `user_metadata`, and nothing this function reads. The other anon-key doors
 * land here too: `/auth/v1/otp` delegates to `a.Signup(...)` at
 * `signup.go:156`, and `anonymous.go` calls `triggerBeforeUserCreated`
 * directly — which is why `"anonymous"` is pinned as refused in the tests.
 */

/** Standard-webhooks' own window. Older than this and the signature is spent. */
const MAX_SKEW_SECONDS = 300;

export type HookVerdict =
  | { allow: true }
  | { allow: false; httpCode: number; message: string };

/**
 * Who GoTrue says is knocking. `app_metadata.provider` is set for every path
 * that reaches this hook (`signup.go:99` — `"email"` for the public endpoint,
 * the provider name for an external one).
 */
type BeforeUserCreatedPayload = {
  user?: { app_metadata?: { provider?: unknown } | null } | null;
};

/**
 * ABSENT PROVIDER READS AS REFUSED. If GoTrue ever stops sending the field,
 * this blocks every signup including OAuth — loudly, on the first attempt —
 * rather than quietly reopening the hole it was installed to close. Same
 * choice `sessionResult` makes for `cvl_invited`.
 */
export function beforeUserCreatedVerdict(payload: unknown): HookVerdict {
  const provider = (payload as BeforeUserCreatedPayload | null)?.user?.app_metadata?.provider;
  if (typeof provider === 'string' && OAUTH_PROVIDERS.has(provider)) {
    return { allow: true };
  }
  // One sentence for every refusal: an unknown provider and an uninvited
  // address must not be tellable apart from out here, same rule as signup's.
  return { allow: false, httpCode: 403, message: 'signups are invite-only' };
}

/**
 * Standard-webhooks over the raw body: `<id>.<timestamp>.<body>`, HMAC-SHA256,
 * base64. GoTrue signs with the secret trimmed of its `v1,` prefix and sends
 * one or more `v1,<sig>` entries (`internal/hooks/hookshttp/hookshttp.go:149-150`,
 * v2.195.0) — more than one during a secret rotation, so any match passes.
 */
export function verifyHookSignature(
  secret: string,
  headers: Headers,
  body: string,
  nowSeconds: number,
): boolean {
  const id = headers.get('webhook-id');
  const timestamp = headers.get('webhook-timestamp');
  const signature = headers.get('webhook-signature');
  if (!id || !timestamp || !signature) return false;

  const sent = Number(timestamp);
  if (!Number.isFinite(sent) || Math.abs(nowSeconds - sent) > MAX_SKEW_SECONDS) return false;

  const keyBase64 = secret.replace(/^v1,/, '').replace(/^whsec_/, '');
  const expected = createHmac('sha256', Buffer.from(keyBase64, 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest();

  // Each entry is itself `v1,<sig>`, so the list cannot be split on commas.
  for (const match of signature.matchAll(/v1,([A-Za-z0-9+/=]+)/g)) {
    const given = Buffer.from(match[1] ?? '', 'base64');
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
  }
  return false;
}
