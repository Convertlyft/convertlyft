/**
 * THE TOKEN ENDPOINT — where a code becomes a credential.
 *
 * WHAT COMES OUT IS A PERSONAL ACCESS TOKEN. Not a token that resembles one:
 * the same `api_tokens` row, minted by the same `mintApiToken`, verified on
 * every later call by the same `verifyApiToken` with its timing-safe compare,
 * bound to one workspace by the same column, expiring by the same clock,
 * revocable by the same `revokeApiToken`, spending the same quota buckets and
 * leaving the same audit rows. `principal.ts` needed no new arm to accept it.
 *
 * That is the reuse the brief asked for, and it is worth stating what it buys
 * beyond not writing code: every property that was ever argued for or tested
 * about a PAT is now true of an OAuth credential for free, including the ones
 * nobody would think to re-derive — `creator_not_member`, the `sk_` refusal by
 * shape, the URL-credential refusal, the demo-token write ban. A second
 * credential table would have had to answer all of those again, and the day one
 * of the answers differed would be the day two doors disagreed about who may
 * read what.
 *
 * WHY THERE IS NO REFRESH TOKEN. Issuing one means rotation, reuse detection
 * and a second revocation surface — and the thing it would refresh already
 * lives 90 days, which is the life every minted credential in this product has.
 * A client whose token expires runs the browser flow again, which is three
 * clicks and is the flow this whole lane exists to make painless. The metadata
 * advertises `["authorization_code"]` and nothing else, so no conforming client
 * asks for one and then finds it missing.
 *
 * ERROR VOCABULARY IS RFC 6749 §5.2 AND NOTHING ELSE. `invalid_grant` covers a
 * code that is unknown, expired, already used, for another client, for another
 * redirect, or presented with the wrong verifier — deliberately one answer,
 * because telling a caller WHICH of those it was is telling an attacker which
 * half of their guess was right.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { mintApiToken, revokeApiToken, CONNECTED_APP_SUFFIX, MAX_TOKEN_NAME, type ApiScope } from '../../../../packages/db/src/api-tokens';
import type { PgDriver } from '../../../../packages/db/src/driver';
import { claimAuthorizationCode, findAuthorizationCode, hashCode, linkIssuedToken } from './codes';
import { findClient } from './clients';
import { isUrlClientId } from './cimd';
import { clientIdentity } from './client-identity';
import { oauthJson } from './routes';

/** RFC 7636 §4.1: 43..128 characters from the unreserved set. Checked rather
 *  than assumed, because a verifier shorter than that has less entropy than the
 *  challenge implies and the check costs one regex. */
const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

function deny(error: string, description: string): Response {
  // 400 with `error`/`error_description`, RFC 6749 §5.2. Not 401: there is no
  // client authentication here to have failed — every client is public.
  return oauthJson(400, { error, error_description: description });
}

/** One answer for six different wrongnesses. See the header. */
const BAD_GRANT = 'that code is not usable — it may be unknown, expired, already exchanged, or presented by a different client or with the wrong verifier. Start the connection again.';

/**
 * Does this verifier produce that challenge?
 *
 * TIMING-SAFE, and the length guard is not optional decoration:
 * `timingSafeEqual` THROWS on unequal lengths, so a forged challenge of the
 * wrong length would be a 500 rather than a refusal. Both values here are
 * base64url of a sha256 so they are always 43 characters — which is exactly the
 * kind of "always" that stops being true the day somebody stores a value from
 * elsewhere.
 */
export function verifierMatches(verifier: string, challenge: string): boolean {
  if (!VERIFIER_RE.test(verifier)) return false;
  const computed = Buffer.from(createHash('sha256').update(verifier, 'utf8').digest('base64url'), 'utf8');
  const stored = Buffer.from(challenge, 'utf8');
  return computed.length === stored.length && timingSafeEqual(computed, stored);
}

export async function tokenPost(req: Request, db: PgDriver): Promise<Response> {
  const form = new URLSearchParams(await req.text());

  const grantType = form.get('grant_type');
  if (grantType !== 'authorization_code') {
    return deny(
      'unsupported_grant_type',
      'this server runs the authorization_code grant and no other — there is no refresh_token grant and no client_credentials grant',
    );
  }

  const code = form.get('code');
  if (code === null || code === '') return deny('invalid_request', 'code is required');
  const clientId = form.get('client_id');
  if (clientId === null || clientId === '') return deny('invalid_request', 'client_id is required');

  const row = await findAuthorizationCode(db, code);
  if (row === null) return deny('invalid_grant', BAD_GRANT);

  // REPLAY FIRST, BEFORE ANYTHING ELSE ABOUT THIS REQUEST IS JUDGED.
  //
  // A second presentation of a code means the code reached somewhere it should
  // not have, whoever is presenting it. OAuth 2.1 requires denying it; it also
  // requires treating what the FIRST presentation bought as compromised, which
  // is why `oauth_authorization_codes.issued_token_id` exists. Without that
  // link the correct response is unimplementable, and a leaked code would cost
  // the owner a live credential they never learned about.
  if (row.redeemed_at !== null) {
    if (row.issued_token_id !== null) {
      await revokeApiToken(db, row.workspace_id, row.issued_token_id);
    }
    return deny('invalid_grant', BAD_GRANT);
  }

  if (row.client_id !== clientId) return deny('invalid_grant', BAD_GRANT);
  // RFC 6749 §4.1.3: the redirect_uri must be identical to the one the code was
  // issued against. Exact string, the same rule the authorization endpoint
  // applies against the registration. It must be PRESENT: every code row carries
  // one (the column is NOT NULL), so an omitted one is a mismatch, not a pass
  // (SEC-05 — `?? row.redirect_uri` used to wave an absent value through).
  if (row.redirect_uri !== form.get('redirect_uri')) {
    return deny('invalid_grant', BAD_GRANT);
  }
  if (!(Date.parse(row.expires_at) > Date.now())) return deny('invalid_grant', BAD_GRANT);

  // PKCE. The code is worth nothing without the verifier that produced its
  // challenge, and this line is the only thing that makes that true.
  //
  // A FAILED VERIFIER DOES NOT BURN THE CODE. That is deliberate: burning it
  // would let anyone holding a stolen code deny the legitimate client its
  // exchange, and the code dies on its own in 120 seconds anyway. A REDEEMED
  // one is a different fact and is handled above.
  const verifier = form.get('code_verifier');
  if (verifier === null || !verifierMatches(verifier, row.code_challenge)) {
    return deny('invalid_grant', BAD_GRANT);
  }

  // CLAIM IT, and let the database decide the race. Two exchanges arriving
  // together is the case single-use exists for, and only one conditional
  // UPDATE can settle it.
  if (!(await claimAuthorizationCode(db, hashCode(code)))) {
    return deny('invalid_grant', BAD_GRANT);
  }

  const client = await findClient(db, row.client_id);
  const minted = await mintApiToken(db, {
    workspaceId: row.workspace_id,
    // THE CREDENTIAL IS THE CONSENTING PERSON'S. `created_by` is what
    // `principal.ts` reads to check that its creator is still a member and
    // what role they hold — so a connection made by someone who later leaves
    // the workspace stops working, exactly as their personal access token
    // would.
    createdBy: row.user_id,
    // Named as the consent screen named it (F8): by the host of a metadata
    // document, by a known return host's product, else by its own claim.
    name: connectionName(
      clientIdentity({
        clientName: client?.client_name ?? row.client_id,
        clientHost: isUrlClientId(row.client_id) ? new URL(row.client_id).host : null,
        redirectUri: row.redirect_uri,
      }).name,
    ),
    scopes: row.scopes as ApiScope[],
    // 0258: the client, kept on the token and copied onto every api_audit row,
    // so MCP calls group by client after a rename or a revoke.
    clientId: row.client_id,
  });
  await linkIssuedToken(db, hashCode(code), minted.row.id);

  return oauthJson(200, {
    access_token: minted.token,
    token_type: 'Bearer',
    expires_in: Math.max(0, Math.floor((Date.parse(minted.row.expires_at) - Date.now()) / 1000)),
    // ECHOED, because RFC 6749 §5.1 requires it whenever the granted scope
    // differs from the requested one — which it does every time a member
    // consents and the write scopes are dropped. Always emitting it means the
    // client never has to work out whether this was one of those times.
    scope: minted.row.scopes.join(' '),
  });
}

/**
 * What this credential is called in the owner's token list.
 *
 * "(connected app)" rather than "(OAuth)": the Developer page is read by
 * somebody deciding whether to revoke something, and "Claude (connected app)"
 * answers that question where a protocol name does not. Bounded because
 * `client_name` arrives from an unauthenticated registration and
 * `mintApiToken` refuses a name over `MAX_TOKEN_NAME`.
 */
function connectionName(clientName: string): string {
  const suffix = CONNECTED_APP_SUFFIX;
  const room = MAX_TOKEN_NAME - suffix.length;
  return `${clientName.length > room ? clientName.slice(0, room - 1) + '…' : clientName}${suffix}`;
}
