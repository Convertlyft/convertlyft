/**
 * RFC 9728 PROTECTED RESOURCE METADATA — how a client that has never been
 * configured learns where to go.
 *
 * Ported from `.archive/web/lib/mcp/resource.ts`, whose header carried the
 * decision this file has now REVERSED, and the reversal is the point of the
 * OAuth work rather than an incidental edit. That header said:
 *
 *   THIS DOCUMENT DELIBERATELY HAS NO `authorization_servers` KEY [...] there
 *   is no RFC 8414 authorization-server metadata document to point at, because
 *   there is no authorization server; there is no RFC 7591 dynamic client
 *   registration endpoint [...] A client that reads `authorization_servers`
 *   starts an OAuth dance. Naming a URL that cannot complete one sends every
 *   unconfigured client into a loop that ends in a support ticket. [...] When
 *   an authorization server exists, that key is added in the same commit as
 *   the server — not before.
 *
 * That condition is now met: `lib/oauth/` is the authorization server, it
 * publishes RFC 8414 metadata at `/.well-known/oauth-authorization-server`, it
 * registers clients under RFC 7591, and the dance completes. So the key is
 * filled in — by the same rule that kept it null, not against it.
 *
 * The `?resource=` handling below is UNCHANGED and still earns its place. RFC
 * 8707 resource indicators reach this server from the authorization request's
 * own `resource` parameter, which `authorize.ts` validates through
 * `validateResource` here rather than through a second implementation, so the
 * audience a code was minted for and the audience a call asserts are decided by
 * one function. The access token is a personal access token and carries no
 * `aud` claim of its own — it is opaque, and its audience is this server by
 * construction because this server is the only thing that can verify it.
 */
import { API_SCOPES, type ApiScope } from '../../../packages/db/src/api-tokens';
import { PAT_ROUTES, PAT_WRITE_ROUTES } from './pat-routes';
import { TOOLS } from './catalogue';
import { advertisedScopesFrom } from './scopes';

export const MCP_PATH = '/mcp';

/**
 * EVERY scope something on this server actually requires, in catalogue order.
 *
 * DERIVED, never hand-written, and the derivation reads the live tables: the
 * route allowlist and the tool catalogue. A scope that no route and no tool
 * demands cannot appear here, and one that a tool starts demanding appears
 * without anybody remembering to add it. This string goes on the wire in every
 * 401 challenge and in the mint form, so a hand-maintained copy is a copy that
 * disagrees with the server within a week.
 */
export const ADVERTISED_SCOPES: readonly ApiScope[] = advertisedScopesFrom(
  API_SCOPES,
  PAT_ROUTES.map((r) => r.scopes as readonly ApiScope[]).concat(
    PAT_WRITE_ROUTES.map((r) => r.scopes),
  ),
  TOOLS.map((t) => t.scopes),
);

export interface ProtectedResourceMetadata {
  resource: string;
  /** RFC 9728 §3.1. ONE entry, and it is this same origin: the resource and
   *  its authorization server are one deployment. A client that reads this
   *  goes on to fetch that origin's RFC 8414 document, which is the next step
   *  in `tests/oauth.test.ts`'s ordered walk. */
  authorization_servers: readonly string[];
  scopes_supported: readonly string[];
  bearer_methods_supported: readonly string[];
  resource_name: string;
  resource_documentation: string;
}

/**
 * The document, for the resource identifier `origin` names.
 *
 * The origin is the REQUEST's own rather than a configured constant, so a
 * server reached on a different host publishes a document about the host it was
 * actually reached on. The archive found the alternative the hard way: an
 * audience refusal quoting the configured host while every credential refusal
 * quoted the request's host — one server, two discovery URLs, and a client that
 * could not tell which one it had failed against.
 */
export function protectedResourceMetadata(origin: string): ProtectedResourceMetadata {
  return {
    resource: `${origin}${MCP_PATH}`,
    authorization_servers: [origin],
    scopes_supported: ADVERTISED_SCOPES,
    // `header` ONLY, and `principal.ts` refuses a URL credential by value shape
    // so that this line is a fact about the server rather than a claim about it.
    bearer_methods_supported: ['header'],
    resource_name: 'Convertlyft',
    resource_documentation: `${origin}/api/public/llms`,
  };
}

/**
 * The `WWW-Authenticate` challenge every refusal on this server carries.
 *
 * One builder, so the audience refusal and the credential refusals on the same
 * request emit the SAME `resource_metadata` string. Two builders is how they
 * came to disagree in the archive.
 */
export function mcpChallenge(origin: string, scope?: string): string {
  const parts = [
    'Bearer',
    `resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
  ];
  if (scope) parts.push(`scope="${scope}"`);
  return parts.join(' ');
}

export type ResourceErrorCode = 'resource_mismatch';

export type ResourceVerdict =
  | { ok: true }
  | {
      ok: false;
      status: 401;
      error: string;
      code: ResourceErrorCode;
      challenge: string;
    };

/** The resource identifiers this server answers to. */
export function acceptedResources(origin: string, workspaceId: string | null): string[] {
  const canonical = `${origin}${MCP_PATH}`;
  return workspaceId === null ? [canonical] : [canonical, `${origin}${MCP_PATH}/w/${workspaceId}`];
}

/**
 * AUDIENCE, CHECKED BEFORE CREDENTIAL.
 *
 * A client asserting it is talking to a different resource is refused before we
 * look at what it presented, so a valid credential aimed at the wrong server
 * never produces a 200 that looked like it worked. `?resource=` is where an RFC
 * 8707-aware client carries the URI it minted for; today it is the only place
 * an audience can come from, because there is no issuer to put one in an `aud`
 * claim. When one exists, its claim lands on this same check.
 *
 * An ABSENT `resource` is accepted. Every client in the field today omits it,
 * and refusing them would be enforcing a spec nobody implements against users
 * who cannot fix it.
 */
export function validateResource(
  requested: string | null | undefined,
  origin: string,
  workspaceId: string | null,
): ResourceVerdict {
  if (requested === null || requested === undefined || requested === '') return { ok: true };
  if (acceptedResources(origin, workspaceId).includes(requested)) return { ok: true };
  return {
    ok: false,
    status: 401,
    error: 'this credential is not for this resource',
    code: 'resource_mismatch',
    challenge: mcpChallenge(origin),
  };
}
