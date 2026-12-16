/**
 * RFC 7591 DYNAMIC CLIENT REGISTRATION — how a client the owner has never
 * heard of introduces itself.
 *
 * THIS ENDPOINT IS UNAUTHENTICATED AND THAT IS THE REQUIREMENT, not an
 * oversight. The target experience is "paste the server URL into Claude and
 * press connect"; a registration step behind a credential would put a token
 * paste back in front of the thing whose whole purpose is removing it.
 *
 * WHAT BOUNDS IT INSTEAD OF A CREDENTIAL. An anonymous writer to a table is the
 * failure `audit.ts` argues against at length — "an unbounded, unbudgeted,
 * unprunable row source". Three bounds, none of them a rate limiter:
 *
 *   1. THE CLIENT ID IS DERIVED, not random. `sha256(canonical registration)`
 *      means a client that re-registers — which desktop MCP clients do on every
 *      reinstall and every settings edit — writes the SAME row. The table grows
 *      with distinct client shapes, of which there are as many as there are
 *      products, rather than with requests, of which there are as many as
 *      somebody wants.
 *   2. EVERY FIELD IS BOUNDED before it reaches SQL. The columns are unbounded
 *      `text`; the input is anonymous. Same argument, and the same numbers'
 *      order of magnitude, as `MAX_TOKEN_NAME` and `FLAG_REASON_MAX`.
 *   3. THE METADATA MUST BE ONE THIS SERVER CAN HONOUR. A registration naming
 *      `implicit`, or `client_secret_basic`, or a redirect this server would
 *      refuse to send a code to, is refused at registration rather than
 *      accepted and then failed at `/oauth/authorize` — which is the same rule
 *      the rest of this server follows about not publishing claims it cannot
 *      keep.
 *
 * REDIRECT URI POLICY, which is the security-relevant half of this file:
 *
 *   https://…             accepted. The ordinary web client.
 *   http://127.0.0.1…     accepted — RFC 8252 §7.3, the native-app loopback
 *   http://[::1]…         redirect. This is how every desktop MCP client works.
 *   http://localhost…     accepted, same clause. (RFC 8252 prefers the literal
 *                         IP because `localhost` can be re-pointed by a hosts
 *                         file; it is accepted anyway because every client in
 *                         the field emits it, and refusing them would enforce a
 *                         preference against people who cannot fix it.)
 *   http://anywhere-else  REFUSED. A cleartext redirect off the loopback is a
 *                         code on the wire.
 *   myapp://…             accepted — the private-use scheme RFC 8252 §7.1
 *                         defines for native apps. Cursor and Claude use these.
 *   anything with #…      REFUSED. RFC 6749 §3.1.2 forbids a fragment, and the
 *                         authorization response appends its own query.
 *
 * Note what is NOT policy: no wildcard, no prefix match, no "same host is close
 * enough". `authorize.ts` compares the requested redirect_uri to the registered
 * ones by EXACT STRING, which is OAuth 2.1's rule, and this file is what makes
 * that comparison meaningful.
 */
import { createHash } from 'node:crypto';
import type { PgDriver } from '../../../../packages/db/src/driver';
import { KNOWN_NATIVE_SCHEMES, knownReturnProduct } from './client-identity';

/** Long enough for "Claude Desktop (macOS 15.4)"; short enough that the column
 *  stays a label. Same argument as `MAX_TOKEN_NAME`, about the same unbounded
 *  `text` column and the same untrusted, un-credentialed input. */
export const MAX_CLIENT_NAME = 120;
export const MAX_URI = 512;
/** A client with one redirect per platform is normal. A client with fifty is
 *  not a client. */
export const MAX_REDIRECT_URIS = 8;

export interface OauthClient {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: string;
  scope: string | null;
  client_uri: string | null;
  software_id: string | null;
  software_version: string | null;
  created_at: string;
}

export type RegistrationError =
  /** RFC 7591 §3.2.2 names exactly these two. Nothing else is invented. */
  | 'invalid_redirect_uri'
  | 'invalid_client_metadata';

export type RegistrationResult =
  | { ok: true; client: OauthClient; registeredAt: string }
  | { ok: false; error: RegistrationError; description: string };

/**
 * Is this a redirect this server will send an authorization code to?
 *
 * Written as a predicate over a PARSED URL rather than a regex over the string:
 * a regex that decides `http://127.0.0.1.evil.example/` is loopback is the
 * classic version of this bug, and `new URL(...).hostname` cannot make it.
 */
export function redirectUriAllowed(raw: string): boolean {
  if (raw.length === 0 || raw.length > MAX_URI) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  // RFC 6749 §3.1.2: "The redirection endpoint URI MUST NOT include a
  // fragment component." We append a query to it; a fragment would swallow it.
  if (url.hash !== '') return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') {
    // WHATWG `hostname` KEEPS the brackets an IPv6 literal wears ('[::1]'), so
    // the bare '::1' never matched and [::1] redirects were refused (S2 / P2).
    const host = url.hostname.toLowerCase();
    return host === '127.0.0.1' || host === '[::1]' || host === 'localhost';
  }
  // A private-use scheme (RFC 8252 §7.1). It must actually BE a scheme with
  // something after it — `foo:` alone is not a redirect anybody can be sent to.
  // Excluded explicitly: `javascript:`, `data:` and `file:`, which are not
  // application redirects and are how a "redirect" becomes an execution.
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (scheme === 'javascript' || scheme === 'data' || scheme === 'file' || scheme === 'blob') {
    return false;
  }
  return /^[a-z][a-z0-9+.\-]*$/.test(scheme) && raw.length > scheme.length + 1;
}

/**
 * May an AUTOMATIC registration (no metadata document) name this return
 * address? Loopback and private-use schemes yes — the code stays on the
 * person's own machine. https only on an exact address in KNOWN_RETURN_URIS; a
 * private-use scheme only when it is in KNOWN_NATIVE_SCHEMES (a browser's
 * scheme would open the code as a web page).
 *
 * Any other https host would be an "unverified app" whose code goes to a server
 * nobody checked: the consent-phishing path reported 2026-10-10 (register a
 * client pointing at attacker.example, send a victim the authorize link). A
 * web client that is not on the list identifies itself by a client metadata
 * document instead (cimd.ts), which names it on the screen by its real host.
 */
export function anonymousRedirectAllowed(raw: string): boolean {
  if (!redirectUriAllowed(raw)) return false;
  const url = new URL(raw);
  if (url.protocol === 'http:') return true; // loopback, checked by redirectUriAllowed
  if (url.protocol === 'https:') return knownReturnProduct(url) !== undefined; // the whole address (CVL-462 NV-17)
  return KNOWN_NATIVE_SCHEMES.has(url.protocol.slice(0, -1).toLowerCase());
}

function stringsOf(value: unknown, cap: number): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length === 0 || value.length > cap) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > MAX_URI) return null;
    out.push(item);
  }
  return out;
}

function optionalString(value: unknown, cap: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > cap) return undefined;
  return value;
}

/**
 * Validate a registration request into the row it would become, or say which
 * of RFC 7591's two errors it is.
 *
 * PURE — no database. The store below writes what this returns, so a test can
 * check the policy without a Postgres, and the policy cannot differ between
 * "what we accept" and "what we store".
 */
export function validateRegistration(body: unknown): RegistrationResult {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, error: 'invalid_client_metadata', description: 'the registration body must be a JSON object' };
  }
  const raw = body as Record<string, unknown>;

  const redirectUris = stringsOf(raw.redirect_uris, MAX_REDIRECT_URIS);
  if (redirectUris === null) {
    return {
      ok: false,
      error: 'invalid_redirect_uri',
      description: `redirect_uris must be a list of 1..${MAX_REDIRECT_URIS} absolute URIs`,
    };
  }
  for (const uri of redirectUris) {
    if (!redirectUriAllowed(uri)) {
      return {
        ok: false,
        error: 'invalid_redirect_uri',
        // Names the offending value: it is the client's own string, it is not a
        // secret, and a refusal that does not say which one is a refusal a
        // developer has to bisect.
        description: `this server will not send a code to ${uri} — use https, http on loopback, or a private-use scheme, and no fragment`,
      };
    }
  }

  // Real clients ask for more than this server runs: `refresh_token` (Claude
  // Code, Gemini CLI, mcp-remote, Cline, Goose, Zed) and VS Code's device_code
  // too. No refresh tokens are issued (D15). RFC 7591 §2 lets a server register
  // less than was asked and say so in the response, so only authorization_code
  // is kept, and a client is refused only when nothing usable is left (S0, P1).
  const askedGrants = raw.grant_types === undefined ? ['authorization_code'] : stringsOf(raw.grant_types, 4);
  const grantTypes = askedGrants?.filter((g) => g === 'authorization_code') ?? null;
  if (grantTypes === null || grantTypes.length === 0) {
    return {
      ok: false,
      error: 'invalid_client_metadata',
      description: 'this server runs the authorization_code grant and no other — see /.well-known/oauth-authorization-server',
    };
  }
  const responseTypes = raw.response_types === undefined ? ['code'] : stringsOf(raw.response_types, 4);
  if (responseTypes === null || responseTypes.some((r) => r !== 'code')) {
    return {
      ok: false,
      error: 'invalid_client_metadata',
      description: 'this server issues an authorization code and nothing else — response_types must be ["code"]',
    };
  }

  const authMethod = raw.token_endpoint_auth_method === undefined ? 'none' : raw.token_endpoint_auth_method;
  if (authMethod !== 'none') {
    return {
      ok: false,
      error: 'invalid_client_metadata',
      description: 'every client here is a public client: token_endpoint_auth_method must be "none", and PKCE is what proves the exchange',
    };
  }

  const name = raw.client_name;
  const clientName =
    typeof name === 'string' && name.trim().length > 0 ? name.trim() : 'An unnamed MCP client';
  if (clientName.length > MAX_CLIENT_NAME) {
    return {
      ok: false,
      error: 'invalid_client_metadata',
      description: `client_name is at most ${MAX_CLIENT_NAME} characters`,
    };
  }

  const scope = optionalString(raw.scope, 512);
  const clientUri = optionalString(raw.client_uri, MAX_URI);
  const softwareId = optionalString(raw.software_id, 120);
  const softwareVersion = optionalString(raw.software_version, 60);
  if (scope === undefined || clientUri === undefined || softwareId === undefined || softwareVersion === undefined) {
    return { ok: false, error: 'invalid_client_metadata', description: 'one of scope, client_uri, software_id or software_version is not a string of an acceptable length' };
  }

  return {
    ok: true,
    registeredAt: new Date().toISOString(),
    client: {
      client_id: deriveClientId(clientName, redirectUris, softwareId),
      client_name: clientName,
      // SORTED, so that the same client listing its redirects in a different
      // order is the same client rather than a second row.
      redirect_uris: [...redirectUris].sort(),
      grant_types: grantTypes,
      response_types: responseTypes,
      token_endpoint_auth_method: 'none',
      scope,
      client_uri: clientUri,
      software_id: softwareId,
      software_version: softwareVersion,
      created_at: new Date().toISOString(),
    },
  };
}

/**
 * The client id: a digest of what makes this client this client.
 *
 * `software_version` is deliberately NOT in the digest — a client that updates
 * itself is the same client, and including it would grow the table by one row
 * per release. `client_uri` is out for the same reason.
 */
function deriveClientId(name: string, redirectUris: readonly string[], softwareId: string | null): string {
  const canonical = JSON.stringify([name, [...redirectUris].sort(), softwareId]);
  return `cvl_oc_${createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 32)}`;
}

/** Write the registration, or refresh the one already there. */
export async function upsertClient(db: PgDriver, client: OauthClient, registeredAt: string): Promise<void> {
  await db.exec(
    `insert into oauth_clients
       (client_id, client_name, redirect_uris, grant_types, response_types,
        token_endpoint_auth_method, scope, client_uri, software_id, software_version,
        created_at, last_registered_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
     on conflict (client_id) do update set last_registered_at = excluded.last_registered_at,
                                           software_version   = excluded.software_version,
                                           client_uri         = excluded.client_uri`,
    [
      client.client_id,
      client.client_name,
      client.redirect_uris,
      client.grant_types,
      client.response_types,
      client.token_endpoint_auth_method,
      client.scope,
      client.client_uri,
      client.software_id,
      client.software_version,
      registeredAt,
    ],
  );
}

export async function findClient(db: PgDriver, clientId: string): Promise<OauthClient | null> {
  const rows = await db.query<OauthClient>(
    `select client_id, client_name, redirect_uris, grant_types, response_types,
            token_endpoint_auth_method, scope, client_uri, software_id, software_version, created_at
       from oauth_clients where client_id = $1`,
    [clientId],
  );
  return rows[0] ?? null;
}
