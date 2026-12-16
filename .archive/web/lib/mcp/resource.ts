import { API_SCOPES, type ApiScope } from '@convertlyft/db';
import { PAT_ROUTES } from '../pat-routes';
import { publishedTools } from './registry';
import { advertisedScopesFrom } from './scopes';
import { DEFAULT_SCOPES } from '../../../../apps/mcp-server/lib/oauth/request';

/**
 * CVL-180 — the MCP door: which URIs this server answers to, and the RFC 9728
 * document that tells an uncredentialed client so.
 *
 * WHAT THE CAPABILITY PROBE RETURNED, because it decided this file's shape
 * (live Supabase project `xxxxxxxxxxxxxxxxxxxx`, 2026-08-18, recorded on
 * CVL-180 with the exact statuses):
 *
 *   RFC 8414 authorization-server metadata -> ABSENT. Every candidate path
 *       answers 404 `feature_disabled` / "OAuth server is disabled".
 *   RFC 7591 dynamic client registration    -> ABSENT, same 404.
 *   RFC 8707 `resource`                     -> NOT HONOURED. `/auth/v1/authorize`
 *       302s to Google carrying `resource=` forward as an opaque query param.
 *       Forwarding is not binding.
 *
 * The one document that IS served, OIDC discovery, advertises an
 * `authorization_endpoint` and a `token_endpoint` that both 404
 * `feature_disabled` when called. So we took the fallback the ticket names in
 * its own words — PAT + device-code auth ship, OAuth becomes its own ticket,
 * the transport is never blocked on the authorization server — and this
 * document deliberately carried NO `authorization_servers` key. Naming a
 * disabled server would have reproduced the defect the probe caught.
 *
 * 2026-10-06: there is one now — `apps/mcp-server/lib/oauth`, served on the
 * app origin (`/oauth/*`, `/.well-known/oauth-authorization-server`) — so the
 * key is named, in the same commit as the server.
 */

/** The advertised path. `/api/mcp` is the implementation target and stays
 *  unadvertised; the host-scoped rewrites in `next.config.ts` join the two. */
export const MCP_PATH = '/mcp';

export function mcpHost(): string {
  return process.env.CONVERTLYFT_MCP_HOST ?? 'mcp.convertlyft.example';
}

/**
 * THE AUDIENCE IS A PROPERTY OF THE CREDENTIAL, NOT OF THE CONNECTION.
 *
 * Every other host-derived value in this codebase reads the request — the
 * RFC 6750 challenge in `principal.ts` does, correctly, so one build serves
 * localhost and both production hosts. An audience must not. A resource URI
 * computed from the caller's own `Host` header matches whatever the caller
 * sent, which is a comparison that cannot fail: the same shape as a test
 * asserting a value equals the constant it was read from. So this comes from
 * the environment and the request gets no vote.
 */
/** Where OAuth runs: the app's own origin, where the account cookie lives. */
export function authorizationServerOrigin(): string {
  return (process.env.CONVERTLYFT_APP_ORIGIN ?? 'https://convertlyft.example').replace(/\/$/, '');
}

export function canonicalResource(): string {
  return `https://${mcpHost()}${MCP_PATH}`;
}

export function workspaceResource(workspaceId: string): string {
  return `${canonicalResource()}/w/${workspaceId}`;
}

/**
 * RFC 9728 §3.1: the document for a resource with a path lives at the
 * path-INSERTED well-known URL. `lib/mcp-client.ts` measured that split
 * against Meta's live server, where the suffix form 404s — a server that
 * serves only one of the two forms is invisible to every client that tries
 * the other, so we serve both and point here.
 *
 * `origin` exists so `principal.ts` can build the pointer it puts in a 401
 * from the REQUEST, which is what makes one build serve localhost, preview
 * deployments and production. That is the opposite rule from the audience
 * above and deliberately so: a pointer says "here is where to look", which the
 * caller can verify by looking; an audience says "this token is for me", which
 * nobody can verify if the caller supplied it.
 */
export function resourceMetadataUrl(origin?: string, workspaceId?: string | null): string {
  return `${origin ?? `https://${mcpHost()}`}/.well-known/oauth-protected-resource${MCP_PATH}${workspaceId ? `/w/${workspaceId}` : ''}`;
}

/**
 * S2 / P4 — WHAT A CLIENT IS TOLD TO ASK FOR: the read scopes the sign-in
 * server grants by default, from the sign-in server's own list, so the 401,
 * this document and the consent screen cannot drift apart. Writes are asked
 * for later, by the 403 a write tool answers with (P3).
 */
export const SIGN_IN_SCOPES: readonly ApiScope[] = DEFAULT_SCOPES;

/** S2 / P5 — one audience, stated where a client reads it. */
export const RESOURCE_NAME = 'Convertlyft — one token works for MCP and the REST API';

const PINNED_PATH = /^\/(?:api\/)?mcp\/w\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;
/** The workspace a pinned URL names (`/mcp/w/<uuid>`), or null. */
export function pinnedWorkspaceOf(url: URL): string | null {
  return PINNED_PATH.exec(url.pathname)?.[1]?.toLowerCase() ?? null;
}

/**
 * CVL-285 — what this resource tells a client it supports, derived from what
 * the resource actually requires.
 *
 * WHY THIS IS NOT `API_SCOPES.filter(s => !isWriteScope(s))` ANY MORE. That
 * filter was right when it was written: every scope any tool or route needed
 * was a read scope, and advertising `operator:run` would have been claiming a
 * capability that did not exist. CVL-191 adds three tools requiring
 * `changes:write`, and the filter would have gone on publishing a set that
 * omits a scope three tools demand — so a client reading `scopes_supported`
 * and asking its authorization server for exactly those could never obtain a
 * credential that reaches them.
 *
 * The shape of a scope is not the question. **What requires it is.** So the set
 * is the union of what `PAT_ROUTES` demands and what `TOOLS` demands, and
 * `operator:run` and `proposals:write` stay out for the same reason they always
 * did — nothing requires them yet. The day something does, this moves with no
 * edit, which is the whole point.
 *
 * IT ALSO DROPS ONE THAT WAS ALREADY BEING ADVERTISED FALSELY. `proposals:read`
 * is a read scope, so the old filter published it; **no route and no tool has
 * ever required it.** A client that asked its authorization server for it, or a
 * human who ticked it at `/app/settings/api` because the 401 named it, got a
 * credential that opens nothing. That is the same defect as advertising
 * `operator:run`, hidden by the fact that the scope reads harmless — and the
 * reason this derivation is a correction and not only a preparation.
 *
 * So the advertised string CHANGES with this commit, deliberately:
 * `proposals:read` leaves it. CVL-192 is what puts it back, by building the
 * tools that need it, and it will do so with no edit to this file.
 *
 * NO CYCLE, CHECKED RATHER THAN ASSUMED. `registry.ts` reaches `principal.ts`
 * — which imports this file — only through `import type`, and so does
 * `report-scope.ts`. Type-only imports are erased, so at runtime nothing
 * `registry.ts` pulls leads back here.
 *
 * `API_SCOPES.filter` rather than the union directly, deliberately: the
 * published ORDER is then the vocabulary's, stable and independent of the
 * order routes and tools happen to be declared in. That string is on the wire
 * in every 401 challenge.
 */
export function advertisedScopes(
  routeScopes: readonly (readonly ApiScope[])[],
  toolScopes: readonly (readonly ApiScope[])[],
): readonly ApiScope[] {
  // CVL-308 — the rule moved to `./scopes`, which imports nothing, so the mint
  // form can apply the SAME derivation without pulling the registry (and the
  // composers behind it) into the client bundle. This is the server binding of
  // it: our catalogue is `API_SCOPES`; the browser's is whatever the
  // deployment's own capability manifest publishes.
  return advertisedScopesFrom(API_SCOPES, routeScopes, toolScopes);
}

export const ADVERTISED_SCOPES: readonly ApiScope[] = advertisedScopes(
  PAT_ROUTES.map((route) => route.scopes),
  publishedTools().map((tool) => tool.scopes),
);

export interface ProtectedResourceMetadata {
  resource: string;
  /** RFC 9728. The authorization server is the APP origin, not this host: the
   *  consent screen has to read the account cookie, which is host-only on
   *  convertlyft.example (2026-10-06). */
  authorization_servers: readonly string[];
  scopes_supported: readonly ApiScope[];
  bearer_methods_supported: readonly ['header'];
  resource_documentation: string;
  resource_name: string;
}

export function protectedResourceMetadata(workspaceId?: string | null): ProtectedResourceMetadata {
  return {
    resource: workspaceId ? workspaceResource(workspaceId) : canonicalResource(),
    resource_name: RESOURCE_NAME,
    authorization_servers: [authorizationServerOrigin()],
    scopes_supported: SIGN_IN_SCOPES,
    // A credential travels in the Authorization header and nowhere else.
    // `principal.ts` already refuses a PAT presented in a URL with a 400 that
    // names the header; this is the same rule stated where a client reads it
    // before it makes the mistake.
    bearer_methods_supported: ['header'],
    resource_documentation: 'https://convertlyft.example/developers', // S1: the page that says how to connect
  };
}

/**
 * THE RFC 6750 CHALLENGE. One builder, and it never points off-host.
 *
 * Two shapes, decided by which host was addressed — the rule `principal.ts`
 * had first and this function now owns for everyone:
 *
 *   MCP host  — carries the RFC 9728 `resource_metadata` pointer built from
 *               the REQUEST's own origin, which is what makes one build serve
 *               localhost, preview deployments and production.
 *   any other — scope only. Two reasons, and either alone is enough. The
 *               `/.well-known/oauth-protected-resource*` rewrites are
 *               host-scoped (`next.config.ts`, pinned by `351`), so on the
 *               apex that path does not route and a pointer there names a
 *               guaranteed 404. And `url.host` comes from the `Host` header,
 *               which a caller controls: a build that echoed it would hand an
 *               MCP client a discovery pointer on a host we do not own.
 *
 * The first cut of this function took an `origin` string and had neither gate;
 * a critic found both, one round before merge. Passing the URL rather than a
 * string is what makes the gate possible at all.
 *
 * With no URL — a refusal decided without a request in hand — the pointer is
 * the CONFIGURED host. That is a constant, not caller input, so it is safe;
 * it is the audience unit-test path, and every request path passes the URL.
 */
export function mcpChallenge(url: URL, scope?: string): string {
  const scopes = scope ?? SIGN_IN_SCOPES.join(' ');
  if (!onMcpHost(url)) return `Bearer scope="${scopes}"`;
  return `Bearer resource_metadata="${resourceMetadataUrl(url.origin, pinnedWorkspaceOf(url))}", scope="${scopes}"`;
}

/** S2 / P3 — RFC 6750 §3.1: the token is good but lacks what this call needs. */
export function insufficientScopeChallenge(url: URL, scopes: readonly string[]): string {
  return mcpChallenge(url, scopes.join(' ')).replace(/^Bearer /, 'Bearer error="insufficient_scope", ');
}

/**
 * Is this request addressed to the host the rewrites serve?
 *
 * `hostname`, not `host`: Next's `has: [{type:'host'}]` matcher strips the port
 * before comparing (`prepare-destination.js`: `host?.split(':', 1)[0]`). A gate
 * comparing the port-BEARING `url.host` disagreed with the rewrite table on
 * `next dev -p 3000` — the document was served at `/.well-known/...` and the
 * challenge withheld the pointer to it, which is discovery suppressed in
 * exactly the place discovery works. Found by a critic reading Next's own
 * matcher rather than assuming it.
 *
 * The comparison stays a string equality on our side even though Next's is a
 * regex. Diverging in the SAFE direction: `mcp.convertlyft.example` as a regex also
 * matches `mcpXconvertlyftYcom`, and this gate decides whether to hand out a
 * discovery pointer. Refusing a host the rewrite would have accepted costs a
 * pointer; accepting one it would not is the finding this gate exists for.
 */
function onMcpHost(url: URL): boolean {
  return url.hostname === mcpHost().split(':', 1)[0]!.toLowerCase();
}

export type ResourceErrorCode = 'resource_mismatch';

export type ResourceVerdict =
  | { ok: true }
  | { ok: false; status: 401; error: string; code: ResourceErrorCode; challenge: string };

/**
 * The two URIs a client may legitimately name for this server, per RFC 8707
 * and the MCP spec's "send the most specific resource URI you can": the
 * canonical one, and — when the caller reached a workspace-scoped endpoint —
 * that workspace's. Both, or a scoped client that names the specific URI it
 * was told to name gets refused for obeying the spec.
 */
export function acceptedResources(workspaceId: string | null): string[] {
  const canonical = canonicalResource();
  return workspaceId ? [canonical, workspaceResource(workspaceId)] : [canonical];
}

/**
 * Validate a client-asserted `resource` against this endpoint's audience.
 *
 * Absent is not wrong. RFC 8707 `resource` is a SHOULD for MCP clients and no
 * PAT holder sends one, so refusing its absence would refuse every caller this
 * slice ships for. What is refused is an assertion that names a DIFFERENT
 * audience — and it is refused outright, with the RFC 9728 pointer attached so
 * the refused client can still discover what it should have said. It never
 * falls through to another principal path, which is the same load-bearing rule
 * `principal.ts` states for a presented bearer.
 *
 * Comparison is exact string equality against a closed list. No prefix match,
 * no normalisation, no `URL` round-trip: `https://mcp.convertlyft.example/mcp/w/ws-1x`
 * starts with an accepted URI and is not one, and a parser that helpfully
 * resolves `/mcp/../mcp` is a parser that accepts what it was asked to refuse.
 */
export function validateResource(
  requested: string | null | undefined,
  workspaceId: string | null,
  // The request's URL, so this refusal's challenge is the SAME string every
  // other refusal on the same request emits. Without it the audience refusal
  // pointed at the configured host while the credential refusals pointed at
  // the request's — one server, two discovery URLs, which is exactly what the
  // "one builder" above exists to prevent.
  //
  // REQUIRED, not optional, and that is the second round of this. Making it
  // optional left the defect expressible: a caller that forgets it silently
  // gets the configured-host form back, which is precisely how the two URLs
  // diverged in the first place. The type now refuses the mistake instead of
  // a reviewer having to catch it.
  url: URL,
): ResourceVerdict {
  if (requested === null || requested === undefined || requested === '') return { ok: true };
  if (acceptedResources(workspaceId).includes(requested)) return { ok: true };
  return {
    ok: false,
    status: 401,
    error: 'this credential is not for this resource',
    code: 'resource_mismatch',
    challenge: mcpChallenge(url),
  };
}
