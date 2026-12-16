/**
 * MCP STREAMABLE HTTP — JSON-RPC 2.0 over POST, stateless.
 *
 * Ported from `.archive/web/lib/mcp/transport.ts` (710 lines) and split on the
 * seams the code already had. What lives where:
 *
 *   - HERE: the DOOR. Origin, audience, credential, quota, audit, and the
 *     pinned protocol revisions. Every security decision on this server.
 *   - `jsonrpc.ts`: the ENVELOPE — how a result or an error is shaped, and the
 *     two spec fields stamped into every one of them. Re-exported below, so
 *     every importer still reaches for them through this file.
 *   - `dispatch.ts`: the PROTOCOL — which method means what, and the tool-call
 *     path. It makes no security decision.
 *   - `negotiate.ts`: which revision a request is speaking, and the two
 *     spec-reserved refusals for when we cannot answer in it.
 *
 * WHAT THIS TRANSPORT IS AND IS NOT:
 *   - Streamable HTTP, POST only. GET is 405 with `Allow: POST` — a GET on a
 *     Streamable HTTP endpoint is how a client opens the optional
 *     server-to-client SSE stream, which this server does not serve, and
 *     saying so in one round trip is better than a hanging socket.
 *   - STATELESS. No `Mcp-Session-Id`, no SSE, no stdio. Every request carries
 *     its own credential and is answered on its own.
 *   - JSON-RPC BATCHING IS REFUSED. It was removed from MCP in the 2025-06-18
 *     revision; accepting it would be implementing a spec that no longer says
 *     to.
 *
 * FRAMEWORK-FREE ON PURPOSE. Everything here takes a Web `Request` and returns
 * a Web `Response`, with no Node, Next or Express types anywhere. The archive
 * was written for the Next App Router and had to be rewritten to move; this one
 * is mounted by a twelve-line `node:http` adapter in `server.ts` and would be
 * mounted by an equally small adapter anywhere else. It should not have to move
 * again.
 */
import type { PgDriver } from '../../../packages/db/src/driver';
import {
  authorizationPresented,
  refusedCredential,
  resolvePrincipal,
  NO_SCOPE_REQUIRED,
} from './principal';
import { auditOnce, digestOf, enforceQuota, rateLimited } from './audit';
import { mcpChallenge, validateResource } from './resource';
import { dispatch } from './dispatch';
import {
  INVALID_REQUEST,
  PARSE_ERROR,
  rpcError,
  SERVER_INFO,
  type JsonRpcId,
  type JsonRpcRequest,
} from './jsonrpc';
import type { QuotaState } from '../../../packages/db/src/quota';

/**
 * THE REVISIONS THAT ESTABLISH A SESSION WITH AN `initialize` HANDSHAKE.
 *
 * MCP calls these LEGACY, and the word is the spec's rather than a judgement:
 * "Legacy: protocol versions that establish a session with an `initialize`
 * handshake (2025-11-25 and earlier)"
 * — /specification/2026-07-28/basic/versioning#terminology
 *
 * This list is here so the claim below can be CHECKED rather than asserted.
 * `conformance.test.ts` reads it to prove `SPEC_REVISION` is one of them.
 */
export const LEGACY_ERA_REVISIONS: readonly string[] = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
];

/**
 * The spec revision this server implements — the NEWEST ONE IT ACTUALLY DOES.
 *
 * IT SAID `2026-07-28` AND THAT WAS FALSE, on the wire, on every response,
 * including refusals. The 2026-07-28 revision is MODERN: it requires an
 * `MCP-Protocol-Version` header on every POST, `Mcp-Method` on every request
 * and `Mcp-Name` on every `tools/call` ("These headers are REQUIRED for
 * compliance"), and `_meta` carrying both `io.modelcontextprotocol/
 * protocolVersion` and `io.modelcontextprotocol/clientCapabilities` — a request
 * missing any of which the server MUST refuse with `-32602` and a 400. It also
 * requires `-32021` for a capability the client did not declare. This server
 * validates NONE of that, and the spec settles what that makes it: "The era
 * determination is a property of the server, not of an individual request."
 *
 * So the claim moves down to what is true. `2025-11-25` is the newest revision
 * this server implements end to end: it is a handshake revision, its
 * server-facing additions over `2025-06-18` are optional or client-side, and
 * the one MUST it did add for a server on this transport — 403 on an invalid
 * `Origin` — is now enforced below.
 *
 * PINNED, and the older ones are accepted rather than merely tolerated: a
 * client that asks for a revision we support is answered in THAT revision, so
 * an older client is not forced to upgrade to keep working. One that asks for
 * a revision we do not is now REFUSED with `-32022` rather than silently
 * answered in ours — see `negotiate.ts`.
 */
export const SPEC_REVISION = '2025-11-25';
export const SUPPORTED_REVISIONS: readonly string[] = [
  SPEC_REVISION,
  '2025-06-18',
  '2025-03-26',
];

// THE ENVELOPE LIVES IN `jsonrpc.ts` and is re-exported here. Every importer
// on this server reaches for these through `transport`, and moving a file for
// a line count is not a reason to move thirty call sites — the seam is real,
// the public surface is not the thing that changed.
export {
  SERVER_INFO,
  PARSE_ERROR,
  INVALID_REQUEST,
  METHOD_NOT_FOUND,
  INVALID_PARAMS,
  INTERNAL_ERROR,
  rpcError,
  rpcResult,
  type JsonRpcId,
} from './jsonrpc';

/**
 * An HTTP-level refusal — not a JSON-RPC one.
 *
 * The door's refusals are HTTP status codes with a `WWW-Authenticate` challenge
 * because that is what an MCP client's auth layer reads. A JSON-RPC error body
 * carrying a 200 would be invisible to it.
 */
function httpRefusal(
  status: number,
  body: Record<string, unknown>,
  challenge?: string,
): Response {
  return Response.json(body, {
    status,
    headers: challenge ? { 'www-authenticate': challenge } : undefined,
  });
}

/** Every response says which revision produced it, refusals included. A client
 *  debugging a 401 needs to know it reached the server it thought it did. */
function versioned(res: Response): Response {
  res.headers.set('mcp-protocol-version', SPEC_REVISION);
  return res;
}

export interface McpDeps {
  db: PgDriver;
  /** Non-null only on the workspace-scoped endpoint. */
  scopedWorkspaceId: string | null;
}

/**
 * MCP is POST-only here. Exported so the adapter can answer a GET without
 * constructing a body of its own.
 */
export function methodNotAllowed(): Response {
  return versioned(
    Response.json(
      { error: 'the MCP endpoint accepts POST only', code: 'method_not_allowed' },
      { status: 405, headers: { allow: 'POST' } },
    ),
  );
}

/**
 * THE ONE PLACE A RESPONSE IS DRESSED, and it is one place on purpose.
 *
 * `versioned` was already here for the protocol header; the rate-limit headers
 * join it rather than being stamped at each `Response.json` site. Every refusal
 * below is a `return` from somewhere in the middle of a long function, and the
 * 202 notification path returns a bodyless `Response` — a call that spent quota
 * exactly like any other. Stamping per call site is how one of those gets
 * missed, so `handleMcpRequest` reports WHAT IT CHARGED and this wrapper turns
 * that into headers. A path that refused before a credential resolved carries
 * `null` and emits nothing, which makes "never on a 401" structural rather than
 * a rule somebody has to remember.
 */
export async function handleMcp(req: Request, deps: McpDeps): Promise<Response> {
  const { res, quota } = await handleMcpRequest(req, deps);
  return versioned(rateLimited(res, quota));
}

interface McpAnswer {
  res: Response;
  /** What this call charged, or null where no credential was ever identified. */
  quota: QuotaState[] | null;
}

async function handleMcpRequest(req: Request, deps: McpDeps): Promise<McpAnswer> {
  const url = new URL(req.url);
  const origin = url.origin;
  const { db, scopedWorkspaceId } = deps;

  // ORIGIN, BEFORE ANYTHING ELSE INCLUDING THE AUDIENCE CHECK.
  //
  //   "Servers MUST validate the `Origin` header on all incoming connections to
  //    prevent DNS rebinding attacks. If the `Origin` header is present and
  //    invalid, servers MUST respond with HTTP 403 Forbidden."
  //   — /specification/2026-07-28/basic/transports/streamable-http#security--endpoint
  //
  // HOST, NOT ORIGIN, and this is a deviation stated on the page rather than a
  // shortcut. `server.ts` builds its own URL against a hardcoded `http://`
  // scheme because a `node:http` request cannot see whether TLS terminated in
  // front of it. Comparing full origins would therefore 403 every browser MCP
  // client on a real HTTPS deployment while passing in development by luck.
  // Comparing hosts is what this server can actually do correctly, and it is
  // what stops the attack the requirement is about: a rebound page is on a
  // different host.
  //
  // ABSENT ORIGIN IS ACCEPTED — the requirement is conditioned on the header
  // being present, and every non-browser client sends none.
  const originHeader = req.headers.get('origin');
  if (originHeader !== null && originHeader !== '' && !sameHost(originHeader, url)) {
    return {
      res: httpRefusal(403, {
        error: 'that Origin is not this server',
        code: 'origin_not_allowed',
      }),
      quota: null,
    };
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { res: rpcError(null, PARSE_ERROR, 'the request body is not JSON', 400), quota: null };
  }

  if (Array.isArray(body)) {
    return {
      res: rpcError(
        null,
        INVALID_REQUEST,
        'JSON-RPC batching was removed from MCP in the 2025-06-18 revision — send one request per POST',
        400,
      ),
      quota: null,
    };
  }
  if (typeof body !== 'object' || body === null) {
    return {
      res: rpcError(null, INVALID_REQUEST, 'the request body must be a JSON-RPC object', 400),
      quota: null,
    };
  }

  const rpc = body as JsonRpcRequest;
  const method = typeof rpc.method === 'string' ? rpc.method : null;
  // JSON-RPC: an absent `id` means a NOTIFICATION, which gets no response body
  // at all. `notifications/initialized` is the one every client sends, and
  // answering it with a result is how a strict client decides we are broken.
  const isNotification = !('id' in rpc) || rpc.id === undefined;
  const id: JsonRpcId = typeof rpc.id === 'string' || typeof rpc.id === 'number' ? rpc.id : null;

  if (method === null) {
    return { res: rpcError(id, INVALID_REQUEST, 'the request names no method', 400), quota: null };
  }

  // AT MOST ONE AUDIT ROW PER REQUEST, enforced by construction rather than by
  // reading the control flow. A request is one trip through this door and one
  // decision about it, and the paths below are several — refused for audience,
  // refused at the door, refused for quota, refused at the tool for scope, or
  // allowed. `auditOnce` makes the DOUBLE row unreachable.
  //
  // "AT MOST", NOT "EXACTLY", and the difference is deliberate rather than a
  // weakening. Two paths write no row and both are correct: a caller refused
  // for `resource_mismatch` or for presenting no credential at all has no
  // identity to attribute a row TO, and `refusedCredential` deliberately
  // refuses to invent one from an unverified string (see its comment — a
  // syntactic token id is not an identity, and inventing one would hand an
  // anonymous caller an unbounded row source). Every path that HAS resolved a
  // credential writes exactly one, quota refusals included.
  const audit = auditOnce(db, {
    surface: 'mcp',
    operation:
      method === 'tools/call' &&
      typeof (rpc.params as { name?: unknown } | undefined)?.name === 'string'
        ? `tools/call ${(rpc.params as { name: string }).name}`
        : method,
    scope: null,
    // The arguments of a tool call are a customer's paths and campaigns. The
    // DIGEST, never the values, and it is the db package's own hashing so
    // neither door can be the one that stores a value.
    argsDigest: digestOf((rpc.params as { arguments?: unknown } | undefined)?.arguments),
    startedAt: Date.now(),
  });

  // AUDIENCE BEFORE CREDENTIAL. A client asserting it is talking to a different
  // resource is refused before we look at what it presented, so a valid
  // credential aimed at the wrong server never produces a 200 that looked like
  // it worked.
  const audience = validateResource(url.searchParams.get('resource'), origin, scopedWorkspaceId);
  if (!audience.ok) {
    return {
      res: httpRefusal(
        audience.status,
        { error: audience.error, code: audience.code },
        audience.challenge,
      ),
      quota: null,
    };
  }

  // NO `Authorization` HEADER, NO RESOLUTION — refused here, before a
  // credential is looked at and before any database round trip.
  //
  // A browser is the thing that turns up with cookies and no `Authorization`
  // header. Refusing first means no cookie is read on this door: not to
  // authenticate, not to decide a workspace, not to produce a distinguishable
  // status. On this server that is doubly true because `principal.ts` has no
  // cookie arm at all — but the ordering is kept because it also stops a
  // database round trip for a caller that has not spent quota and never will.
  //
  // `authorizationPresented`, NOT `headers.has`: `has()` is true for an empty
  // or whitespace-only value while the resolver treats that same value as no
  // credential, so the gate and the resolver would disagree on exactly one
  // input class and that class would fall through.
  if (!authorizationPresented(req.headers)) {
    return {
      res: httpRefusal(
        401,
        {
          error:
            'the MCP endpoint takes an api token in the Authorization header — a browser sign-in is not a credential for this door',
          code: 'credential_kind_not_accepted',
        },
        mcpChallenge(origin),
      ),
      quota: null,
    };
  }

  // AUTHENTICATE EVERY CALL INCLUDING `initialize` AND `tools/list`.
  //
  // This is what an MCP client expects, and it is the single most important
  // behaviour in this file: the 401 with its RFC 9728 pointer is HOW a client
  // that has never been configured learns where to go. A server that answers
  // `initialize` anonymously tells an unconfigured client everything is fine
  // and then refuses the first real call, with no discovery hint anywhere.
  //
  // No scope is demanded at the door. Each tool demands its own below, from the
  // principal resolved once here.
  const resolved = await resolvePrincipal(
    db,
    req.headers,
    withScopedWorkspace(url, scopedWorkspaceId),
    NO_SCOPE_REQUIRED,
  );
  if (!resolved.ok) {
    // THE REFUSED CALL IS THE INTERESTING ROW, and on this door more so than on
    // the other one: an allowed read leaves a receipt a customer can see, a
    // refused one leaves nothing anywhere else. `workspace_id` is null because
    // the refusal came before one resolved.
    await audit(refusedCredential(req.headers, resolved.code), null, resolved.status, null);
    return {
      res: httpRefusal(
        resolved.status,
        { error: resolved.error, code: resolved.code },
        mcpChallenge(origin),
      ),
      quota: null,
    };
  }

  // ONE CALL, ONE QUOTA SPEND, whatever the method. `initialize` and
  // `tools/list` cost a call because a retry loop hammering either of them is
  // exactly the traffic this counter exists to bound — a client that cannot
  // connect retries the handshake, not the query.
  const charge = await enforceQuota(db, resolved.credential, resolved.workspaceId, ipOf(req));
  const breach = charge.breach;
  if (breach) {
    // THE 429 IS AUDITED, and this line is the one that was missing.
    //
    // A refused-for-quota call is a decision this door took about a credential
    // it had already identified, so it is a row by the same rule every other
    // decision here is. Returning without it left ZERO rows for the one case
    // `api_audit` most needs to answer — a credential being hammered — which
    // is exactly when the trail matters and exactly when it was empty. The
    // HTTP door had this right (`rest.ts`); this door did not, and the two
    // disagreeing about what counts as a decision is the drift `audit.ts`
    // exists to prevent.
    await audit(resolved.credential, resolved.workspaceId, 429, null);
    return {
      res: Response.json(
        {
          error: `over the ${breach.bucket} limit of ${breach.limit} calls for this credential`,
          code: 'quota_exceeded',
          bucket: breach.bucket,
          limit: breach.limit,
        },
        { status: 429, headers: { 'retry-after': String(breach.retryAfter) } },
      ),
      // The 429 carries the gauge too. It is the response where a caller most
      // needs to know which counter tripped and when it opens again.
      quota: charge.state,
    };
  }

  // Every method that is not a tool call still made one decision. `callTool`
  // overrides this with the tool's own scopes and status; first writer wins,
  // which is what makes the tool's refusal row the one that survives.
  if (method !== 'tools/call') {
    await audit(resolved.credential, resolved.workspaceId, 200, null);
  }

  if (isNotification) {
    // 202 with no body. The client is not waiting for an answer and JSON-RPC
    // says a notification has none.
    return { res: new Response(null, { status: 202 }), quota: charge.state };
  }

  return {
    res: await dispatch({
      method,
      params: rpc.params,
      id,
      resolved,
      db,
      scopedWorkspaceId,
      audit,
      // The transport binding mirrors the body's protocol version into this
      // header. `negotiate.ts` refuses the two of them disagreeing, which it
      // cannot do unless dispatch is handed the header alongside the params.
      protocolHeader: req.headers.get('mcp-protocol-version'),
    }),
    quota: charge.state,
  };
}

/**
 * Is that `Origin` this server?
 *
 * HOST ONLY — see the long note at the call site. A malformed `Origin` is not
 * this server either, so a parse failure is a refusal rather than a pass.
 */
function sameHost(originHeader: string, url: URL): boolean {
  try {
    return new URL(originHeader).host === url.host;
  } catch {
    return false;
  }
}


/**
 * The workspace-scoped endpoint names its workspace in the PATH; the resolver
 * refuses a cross-tenant credential by reading it from the query. Rather than
 * add a SECOND cross-tenant check with a second refusal code — the exact
 * duplication that lets two doors disagree about who may read what — the path
 * segment is handed to the resolver in the vocabulary it already speaks, and
 * the existing `workspace_mismatch` 403 answers it.
 *
 * A caller that sends both and disagrees with itself is refused by the same
 * check: the path wins, the query is overwritten, and a credential matching
 * neither is still a mismatch.
 */
function withScopedWorkspace(url: URL, scopedWorkspaceId: string | null): URL {
  if (scopedWorkspaceId === null) return url;
  const scoped = new URL(url);
  scoped.searchParams.set('workspace_id', scopedWorkspaceId);
  return scoped;
}

/**
 * The forwarded-for address, for the demo quota's per-IP bucket.
 *
 * AND THAT BUCKET IS UNREACHABLE FROM THIS SERVER TODAY, which the previous
 * version of this comment implied otherwise. `bucketsFor` selects the per-IP
 * demo ceiling on a `demo:` credential prefix, and `principal.ts` builds every
 * credential here as `pat:<token_id>` — so an `is_demo` token gets the FULL
 * per-credential ceiling (120/minute) rather than the demo one (20/minute).
 *
 * Left as a documented fact rather than silently changed: demo tokens are
 * structurally write-less (migration 0091), so this is rate-limit generosity
 * and not a hole, and tightening a live published token's budget is a product
 * decision rather than a cleanup. `resolved.principal.isDemo` is already
 * carried, so the fix is one line whenever somebody takes that decision.
 */
function ipOf(req: Request): string {
  // Vercel's own x-real-ip (it overwrites what the client sent); never the forgeable X-Forwarded-For.
  return (req.headers.get('x-real-ip') ?? '').trim();
}
