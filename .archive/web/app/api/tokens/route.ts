import { API_SCOPES, getDb, listApiTokens, mintApiToken } from '@convertlyft/db';
import { signedInRecently } from '../../../lib/account';
import { authErrorResponse, authorizationPresented, authorizeNamedWorkspace } from '../../../lib/auth';
import { assertSameOrigin } from '../../../lib/same-origin';

/** CVL-990 F1: the refusal for a request that presents an Authorization header (device/approve says the same). */
const TOKEN_CANNOT_MINT = {
  error: 'a token cannot create a token: sign in and send this without an Authorization header',
  code: 'token_cannot_mint',
} as const;

/**
 * /api/tokens — the dashboard's half of the credential spine (CVL-176 / S5).
 *
 * CVL-172 built mint/list/revoke in `packages/db/src/api-tokens.ts` and gave
 * them no caller a human could reach: the only way to get a PAT was the device
 * flow, which needs a headless client to start it. This is that caller.
 *
 * THE PLAINTEXT LEAVES HERE ONCE. `mintApiToken` returns it alongside the row;
 * only the row is stored, and only its sha256 at that. Nothing else in this
 * file — and no other route in the product — can produce it again. That is the
 * ticket's first acceptance criterion and it is a property of the storage, not
 * of this handler's discretion.
 *
 * WHO MAY MINT. The owner, and nobody else — changed from `member` by owner
 * decision 2026-08-27. `member` is READ ONLY, and minting a credential is a
 * write however narrow the scopes on it are: a `reports:read` PAT is a bearer
 * credential for this tenant's numbers that outlives the seat that made it,
 * survives the member being removed unless somebody notices the row, and is
 * the one thing on this surface that cannot be un-shown.
 *
 * WHAT THIS REPLACED. A per-scope clamp lived here: any member could mint, and
 * `isWriteScope` refused the write scopes with `owner_role_required`. It was
 * the right rule while `member` could write at all. With the role gate above
 * moved to `owner`, `authz.role` is `'owner'` on every request that reaches
 * this line, so the clamp could only ever have been dead — and a dead
 * privilege check is worse than none: the next reader takes it for the rule and
 * the real rule is four lines higher.
 *
 * `approveDeviceCode` keeps its own `isWriteScope` clamp (`device-codes.ts`),
 * and that is not a second copy of a rule this file no longer holds — it is
 * defence in depth on a function that takes a role as DATA and must not trust
 * its caller to have gated it.
 */

/**
 * WHICH WORKSPACE, ASKED TWO WAYS, BECAUSE TWO APPS ASK IT.
 *
 * The old dashboard picks the workspace with the signed `cvl_session` cookie.
 * The app that replaced it (`apps/web-w7`) never sets one — every room carries
 * `?ws=` — so a signed-in owner opening the Developer room got 401 on this
 * route and the credential list could not be drawn at all. Measured against the
 * running app, 2026-08-29.
 *
 * The parameter only SELECTS; it does not authorise. `authorizeWorkspace` still
 * requires a verified account cookie and an auth-bound membership row for that
 * exact workspace, which is the same gate the session cookie path ends in — so
 * naming a workspace you are not a member of is a 403, and naming one with no
 * account cookie is a 401.
 */
export async function GET(req: Request): Promise<Response> {
  const authz = await authorizeNamedWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const db = await getDb();
  // `listApiTokens` selects named columns and `secret_hash` is not among them,
  // so the digest cannot ride out of this route even if a column is added to
  // the table later.
  // QA-132: revoked rows too, marked, for the "Expired or revoked" fold.
  const tokens = await listApiTokens(db.rawDriver(), authz.workspaceId, { includeRevoked: true });
  return Response.json({ tokens, scopes: API_SCOPES });
}

export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  // CVL-990 F1: a credential never mints a credential. This route authenticates by the account cookie alone, so a
  // request that also presents an Authorization header (any scheme, as lib/principal.ts answers one) is refused before
  // the cookie is read: otherwise a token holder whose browser rides a signed-in cookie gets a 201 and cannot tell
  // which credential minted it.
  if (authorizationPresented(req)) return Response.json(TOKEN_CANNOT_MINT, { status: 403 });

  const authz = await authorizeNamedWorkspace(req, 'api_access');
  if (!authz.ok) return authErrorResponse(authz);
  // H3 (SPEED-SCALE-BUILD): a long-lived credential needs a sign-in from the
  // last 15 minutes, so a stolen cookie (or an injected script riding one)
  // cannot quietly mint itself a token that outlives the session.
  if (!signedInRecently(authz.account)) {
    return Response.json(
      { error: 'sign in again to create a token', code: 'reauth_required' },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }
  const { name, scopes, expires_in_days: expiresInDays } = (body ?? {}) as {
    name?: unknown;
    scopes?: unknown;
    expires_in_days?: unknown;
  };
  if (typeof name !== 'string') {
    return Response.json({ error: 'name is required' }, { status: 400 });
  }
  if (!Array.isArray(scopes) || scopes.some((scope) => typeof scope !== 'string')) {
    return Response.json({ error: 'scopes must be an array of scope names' }, { status: 400 });
  }
  if (expiresInDays !== undefined && typeof expiresInDays !== 'number') {
    return Response.json({ error: 'expires_in_days must be a number of days' }, { status: 400 });
  }

  const driver = (await getDb()).rawDriver();
  let minted;
  try {
    minted = await mintApiToken(driver, {
      workspaceId: authz.workspaceId,
      createdBy: authz.account.userId,
      name,
      scopes,
      ...(expiresInDays === undefined ? {} : { expiresInDays }),
    });
  } catch (error) {
    // `mintApiToken` throws for every shape refusal — no scope, unknown scope,
    // blank name, expiry outside 1..366. Its messages are written for a human
    // and are safe to show: none of them can carry a credential, because the
    // credential does not exist until after they have all passed.
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }

  // THE ONE RESPONSE THAT CARRIES THE PLAINTEXT.
  return Response.json(
    {
      token: minted.token,
      row: minted.row,
      reveal: 'This is the only time we can show you this token. Copy it now.',
    },
    { status: 201 },
  );
}
