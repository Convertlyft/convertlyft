/**
 * RFC 8414 AUTHORIZATION SERVER METADATA — the document that turns a URL into
 * a connection.
 *
 * `resource.ts` used to publish `authorization_servers: null` and argue, at
 * length and correctly, that naming a URL which cannot complete an OAuth dance
 * is worse than naming none. Its last line was the condition for changing that:
 * "When an authorization server exists, that key is added in the same commit as
 * the server — not before." This file is the server; that commit is this one.
 *
 * THE PATHS ARE UNDER ONE PREFIX (`/oauth/*`) rather than at the root, and that
 * is a deployment decision as much as a tidiness one. `staging/vercel.json`
 * routes `mcp.convertlyft.example` by naming each path it forwards; a single
 * `/oauth/:path*` rule forwards all three, and a fourth endpoint added later
 * needs no fifth rewrite. A root-level `/authorize` would also collide with the
 * marketing site's namespace the day the two share a host.
 *
 * WHAT IS DELIBERATELY NOT OFFERED, each because offering it would be a claim
 * this server does not keep:
 *
 *   - `plain` PKCE. `code_challenge_methods_supported` is `["S256"]` and the
 *     token endpoint refuses `plain` rather than merely not advertising it.
 *     OAuth 2.1 removes `plain`; a server that advertises S256 and accepts
 *     plain is a downgrade waiting for a client that guesses.
 *   - `client_credentials`. There is no machine-to-machine grant here: a
 *     credential is always somebody's, bound to a workspace they belong to.
 *     That is what a personal access token is for, and it still exists.
 *   - `refresh_token`. Issuing one means rotation, reuse detection and a second
 *     revocation surface. The access token this server issues is a personal
 *     access token with the same 90-day life every minted credential has, so a
 *     client re-runs the browser flow when it expires. Advertised honestly
 *     rather than emitted and never rotated — see `token.ts`.
 *   - a `client_secret`. Every registration is a PUBLIC client
 *     (`token_endpoint_auth_method: "none"`); PKCE is what binds the exchange.
 *     A desktop MCP client cannot keep a secret, so storing one would be
 *     ceremony that protects nothing and one more thing to leak.
 */
import { API_SCOPES } from '../../../../packages/db/src/api-tokens';
import { oauthGrantable } from './request';

export const OAUTH_PREFIX = '/oauth';
export const AUTHORIZE_PATH = `${OAUTH_PREFIX}/authorize`;
export const TOKEN_PATH = `${OAUTH_PREFIX}/token`;
export const REGISTER_PATH = `${OAUTH_PREFIX}/register`;

/** RFC 8414 §3: the well-known suffix. Both the bare form and the
 *  path-inserted one are served — see the note in `server.ts`. */
export const AS_METADATA_PATH = '/.well-known/oauth-authorization-server';

export interface AuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  scopes_supported: readonly string[];
  response_types_supported: readonly string[];
  grant_types_supported: readonly string[];
  code_challenge_methods_supported: readonly string[];
  token_endpoint_auth_methods_supported: readonly string[];
  /** RFC 9207. The authorization response carries `iss`, so a client with more
   *  than one server configured cannot be fed a code from the wrong one. */
  authorization_response_iss_parameter_supported: boolean;
  /** A client may use an https URL as its client_id (cimd.ts, Agent Surface
   *  S2 / P2). Registration stays as the fallback. */
  client_id_metadata_document_supported: boolean;
  service_documentation: string;
}

/**
 * The document, for the origin the request actually arrived on.
 *
 * REQUEST ORIGIN, NOT A CONFIGURED CONSTANT — the same rule
 * `protectedResourceMetadata` follows and for the same measured reason: a
 * server reached on one host that publishes another host's URLs sends the
 * client to a place where its own code will not be recognised.
 */
export function authorizationServerMetadata(origin: string): AuthorizationServerMetadata {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}${AUTHORIZE_PATH}`,
    token_endpoint: `${origin}${TOKEN_PATH}`,
    registration_endpoint: `${origin}${REGISTER_PATH}`,
    // What THIS door can grant: the reads, and crawl:run behind its checkbox
    // (request.ts, owner decision 2026-10-06). Advertising a write it will
    // never grant would be a scope a client asks for and never receives.
    scopes_supported: API_SCOPES.filter(oauthGrantable),
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
    service_documentation: `${origin}/api/public/llms`,
  };
}
