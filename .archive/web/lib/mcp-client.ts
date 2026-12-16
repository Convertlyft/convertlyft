import { createHash, randomBytes } from 'node:crypto';
import { MCP_CREDENTIAL_REFUSAL } from './vendor-endpoints';

/**
 * CVL-195 seam 1 — the MCP-client seam: a third custody class beside the
 * Pipedream vault and native GitHub App custody, for a credential held at a
 * VENDOR-HOSTED MCP server.
 *
 * Built as a seam and not as a Meta special case, because CVL-196 (Bing, via
 * Microsoft Advertising's MCP) rides it next and nothing below names a vendor.
 * Every endpoint it talks to is discovered from the server itself.
 *
 * WHAT IS MEASURED, NOT ASSUMED (probed against `https://mcp.facebook.com/ads`,
 * 2026-08-18, recorded on CVL-195):
 *
 *   - `GET` answers 405: MCP is POST JSON-RPC only.
 *   - An unauthenticated `initialize` answers 401 with an RFC 9728 challenge
 *     naming a `resource_metadata` document and the scopes it wants.
 *   - That document names its authorization server, whose RFC 8414 metadata
 *     lives at the PATH-INSERTION form (`/.well-known/oauth-authorization-server/ads`)
 *     and 404s at the suffix form. A client that only tries one of the two
 *     concludes there is no metadata at all — so this tries both, in the order
 *     RFC 8414 §3.1 gives.
 *   - It wants a PUBLIC client: `token_endpoint_auth_methods_supported: ["none"]`
 *     with PKCE S256. No client secret anywhere in this file, and none needed.
 *
 * THE FAILURE VOCABULARY IS THE VAULT'S, deliberately: `needs_reauth`,
 * `rate_limited`, `unavailable`. The channel cards already know those words, so
 * a third custody class adds no state to any surface. And the same rule holds
 * as in `connect-vault`: `needs_reauth` is a POSITIVE identification, never the
 * default bucket — a vendor outage must not read as fifteen customers needing
 * to reconsent.
 *
 * NO TOKEN IS LOGGED AND NO TOKEN IS RETURNED TO A BROWSER by anything here.
 * Nothing in this module persists anything either: where a refresh token lives
 * is an open question on CVL-195 (G-META-2) and inventing an answer against a
 * table whose own comment says "NO TOKENS anywhere in this module" is not a
 * decision this seam makes.
 */

export interface McpAuthMetadata {
  /** The MCP endpoint itself — what a tool call POSTs to. */
  resource: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  scopesSupported: string[];
  /** Advertised or not; ADVERTISED IS NOT AVAILABLE — Meta's answers 400
   *  "Dynamic registration is not available for this client". Carried so a
   *  caller can try and report, never so it can assume. */
  registrationEndpoint: string | null;
  /** True when the server lists S256. Every server this seam targets does, and
   *  a server that does not is one we refuse rather than downgrade for. */
  supportsPkceS256: boolean;
}

export type McpFailure = 'needs_reauth' | 'rate_limited' | 'unavailable';

export type McpResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      reason: McpFailure;
      retryAfter?: number;
      /**
       * The server's own refusal, when there was one — the `isError` result
       * body, verbatim. `reason` is this client's three-way verdict and is what
       * callers branch on; `detail` is what the far side actually said, and
       * dropping it is not free. A tool refusal on a well-built server carries
       * the recovery (`{code:'invalid_argument', argument:'fields',
       * available:[...]}`), and a caller handed only the word `unavailable`
       * cannot act on advice it never received. Absent for transport failures,
       * where there is no server sentence to carry.
       */
      detail?: unknown;
    };

export interface McpFetchOptions {
  fetchImpl?: typeof fetch;
}

const JSON_RPC_HEADERS = {
  'content-type': 'application/json',
  // Both, because an MCP server may answer either — the spec allows a single
  // JSON body or an SSE stream, and asking for only one gets a 406 from the
  // servers that prefer the other.
  accept: 'application/json, text/event-stream',
} as const;

/** RFC 6750 §3: the challenge is `Bearer k="v", k="v"`. Returns the value of
 *  `resource_metadata`, or null when the header is absent or names none. */
export function resourceMetadataUrl(wwwAuthenticate: string | null): string | null {
  if (!wwwAuthenticate) return null;
  return /resource_metadata="([^"]+)"/.exec(wwwAuthenticate)?.[1] ?? null;
}

/**
 * Where an authorization server's metadata may live, in the order the MCP
 * authorization spec gives: the two RFC 8414 forms first, then OpenID Connect
 * Discovery — which RFC 8414 §5 names as the compatibility case for an
 * authorization server that is also an OpenID Provider.
 *
 * MEASURED (CVL-250, 2026-08-18, against Entra ID at
 * [removed when published: a note that named a real site or a private business detail]
 * Microsoft's live Advertising MCP server):
 *
 *   /.well-known/oauth-authorization-server/organizations/v2.0   404
 *   /organizations/v2.0/.well-known/oauth-authorization-server   404
 *   /organizations/v2.0/.well-known/openid-configuration         200
 *
 * With only the first two, `discoverMcpAuth` fell out of its loop and returned
 * `unavailable` — the same word it returns for a server that is down. Entra is
 * the authorization server behind a large share of enterprise vendors, so this
 * was not one vendor's quirk.
 *
 * Deduplicated because a pathless issuer produces the same URL twice, and a
 * second identical request can only return what the first one did.
 */
export function metadataCandidates(issuer: string): string[] {
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/$/, '');
  return [
    ...new Set([
      `${url.origin}/.well-known/oauth-authorization-server${path}`,
      `${url.origin}${path}/.well-known/oauth-authorization-server`,
      `${url.origin}/.well-known/openid-configuration${path}`,
      `${url.origin}${path}/.well-known/openid-configuration`,
    ]),
  ];
}

/**
 * Everything needed to start an authorization, discovered from the server.
 *
 * Nothing is hardcoded and nothing is guessed: an unauthenticated `initialize`
 * is sent, its challenge read, its metadata followed. A server that answers
 * anything but a 401-with-challenge is one we cannot connect to, and saying so
 * beats proceeding against an endpoint we have not confirmed is an MCP server.
 */
export async function discoverMcpAuth(
  resourceUrl: string,
  opts: McpFetchOptions = {},
): Promise<McpResult<McpAuthMetadata>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  let challenge: string | null;
  try {
    const probe = await fetchImpl(resourceUrl, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000), // CVL-400: a customer's MCP server that hangs
      headers: JSON_RPC_HEADERS,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'convertlyft', version: '1' } },
      }),
    });
    if (probe.status !== 401) return { ok: false, reason: 'unavailable' };
    challenge = probe.headers.get('www-authenticate');
  } catch {
    return { ok: false, reason: 'unavailable' };
  }

  const metadataUrl = resourceMetadataUrl(challenge);
  if (!metadataUrl) return { ok: false, reason: 'unavailable' };

  let issuer: string;
  let resourceScopes: string[];
  try {
    const res = await fetchImpl(metadataUrl, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return { ok: false, reason: 'unavailable' };
    const doc = (await res.json()) as { authorization_servers?: string[]; scopes_supported?: string[] };
    const first = doc.authorization_servers?.[0];
    if (!first) return { ok: false, reason: 'unavailable' };
    issuer = first;
    resourceScopes = doc.scopes_supported ?? [];
  } catch {
    return { ok: false, reason: 'unavailable' };
  }

  for (const candidate of metadataCandidates(issuer)) {
    try {
      const res = await fetchImpl(candidate, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) continue;
      const doc = (await res.json()) as {
        authorization_endpoint?: string;
        token_endpoint?: string;
        scopes_supported?: string[];
        registration_endpoint?: string;
        code_challenge_methods_supported?: string[];
      };
      if (!doc.authorization_endpoint || !doc.token_endpoint) continue;
      return {
        ok: true,
        value: {
          resource: resourceUrl,
          authorizationEndpoint: doc.authorization_endpoint,
          tokenEndpoint: doc.token_endpoint,
          // The resource's own list wins when it has one: it is the narrower
          // statement, being what THIS resource wants rather than everything
          // the authorization server can issue.
          scopesSupported: resourceScopes.length > 0 ? resourceScopes : (doc.scopes_supported ?? []),
          registrationEndpoint: doc.registration_endpoint ?? null,
          supportsPkceS256: (doc.code_challenge_methods_supported ?? []).includes('S256'),
        },
      };
    } catch {
      // Try the other form before giving up — one 404 is not an answer.
    }
  }
  return { ok: false, reason: 'unavailable' };
}

export interface Pkce {
  verifier: string;
  challenge: string;
  method: 'S256';
}

/** RFC 7636. 32 random bytes base64url is 43 characters, inside the 43..128
 *  the spec allows, and `S256` because `plain` is a PKCE that protects nothing. */
export function createPkce(): Pkce {
  const verifier = randomBytes(32).toString('base64url');
  return {
    verifier,
    challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'),
    method: 'S256',
  };
}

export interface AuthorizationRequest {
  metadata: McpAuthMetadata;
  clientId: string;
  redirectUri: string;
  scopes: readonly string[];
  /** Opaque, signed and workspace-bound by the caller — the same shape and the
   *  same reason as CVL-15's install state. */
  state: string;
  pkce: Pkce;
}

/**
 * The ONE URL a tenant is handed. The ticket's "agent-guided auth" is exactly
 * this: no support call, no second consent UX, and — because the token
 * endpoint takes no client authentication — no secret to leak into it.
 */
export function authorizationUrl(req: AuthorizationRequest): string {
  const url = new URL(req.metadata.authorizationEndpoint);
  url.searchParams.set('client_id', req.clientId);
  url.searchParams.set('redirect_uri', req.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', req.scopes.join(' '));
  url.searchParams.set('state', req.state);
  url.searchParams.set('code_challenge', req.pkce.challenge);
  url.searchParams.set('code_challenge_method', req.pkce.method);
  return url.toString();
}

export interface McpTokens {
  accessToken: string;
  refreshToken: string | null;
  /** Epoch ms, or null when the server did not say. */
  expiresAtMs: number | null;
  scopes: string[];
}

function readTokenBody(body: unknown, nowMs: number): McpTokens | null {
  const doc = body as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    scope?: unknown;
  };
  if (typeof doc.access_token !== 'string' || doc.access_token === '') return null;
  return {
    accessToken: doc.access_token,
    refreshToken: typeof doc.refresh_token === 'string' ? doc.refresh_token : null,
    expiresAtMs: typeof doc.expires_in === 'number' ? nowMs + doc.expires_in * 1000 : null,
    scopes: typeof doc.scope === 'string' ? doc.scope.split(' ').filter(Boolean) : [],
  };
}

/**
 * A token response, classified.
 *
 * `invalid_grant` is the one OAuth error that positively means the person must
 * consent again — a spent code, a revoked refresh token. Every other failure,
 * including a 200 carrying an `error` body (which is how several providers
 * answer a bad code), is `unavailable`. Same discipline as
 * `connect-vault.isAuthClassError`: an outage must never be reported as a
 * revocation.
 */
async function classifyTokenResponse(res: Response, nowMs: number): Promise<McpResult<McpTokens>> {
  const retryAfter = Number(res.headers.get('retry-after'));
  if (res.status === 429) {
    return { ok: false, reason: 'rate_limited', ...(Number.isFinite(retryAfter) ? { retryAfter } : {}) };
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
  const error = (body as { error?: unknown }).error;
  if (typeof error === 'string') {
    return { ok: false, reason: error === 'invalid_grant' ? 'needs_reauth' : 'unavailable' };
  }
  if (!res.ok) return { ok: false, reason: 'unavailable' };
  const tokens = readTokenBody(body, nowMs);
  return tokens ? { ok: true, value: tokens } : { ok: false, reason: 'unavailable' };
}

export interface ExchangeInput {
  metadata: McpAuthMetadata;
  clientId: string;
  redirectUri: string;
  code: string;
  pkce: Pkce;
  nowMs?: number;
}

export async function exchangeCode(
  input: ExchangeInput,
  opts: McpFetchOptions = {},
): Promise<McpResult<McpTokens>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    code: input.code,
    code_verifier: input.pkce.verifier,
  });
  try {
    const res = await fetchImpl(input.metadata.tokenEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(),
    });
    return classifyTokenResponse(res, input.nowMs ?? Date.now());
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

export async function refreshAccessToken(
  metadata: McpAuthMetadata,
  clientId: string,
  refreshToken: string,
  opts: McpFetchOptions & { nowMs?: number } = {},
): Promise<McpResult<McpTokens>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
  });
  try {
    const res = await fetchImpl(metadata.tokenEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(),
    });
    return classifyTokenResponse(res, opts.nowMs ?? Date.now());
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

/**
 * An MCP server may answer a JSON-RPC call with a single JSON body OR with an
 * SSE stream carrying one `data:` frame. Both are legal and both are seen in
 * the wild, so the body is read once as text and parsed by shape rather than
 * by trusting `content-type` — a server that mislabels its own response should
 * cost us a parse, not a connection.
 */
export function parseRpcBody(text: string): unknown {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  // Last `data:` frame wins: a stream may carry progress notifications before
  // the result, and the result is the one that answers the call.
  let last: unknown = null;
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue;
    try {
      last = JSON.parse(line.slice(5).trim());
    } catch {
      // A frame we cannot read is not the result; keep going.
    }
  }
  return last;
}

/**
 * CVL-254 — does this JSON-RPC error message mean the CREDENTIAL was refused?
 *
 * `needs_reauth` stays a POSITIVE identification here, the same discipline the
 * header of this file inherits from `connect-vault`. Three things make it one
 * rather than a substring match on prose, which is the shape `connect-vault`
 * refuses outright:
 *
 *   - it is per HOST, from `MCP_CREDENTIAL_REFUSAL`. A server we have not
 *     measured does not get its error strings trusted because they resemble a
 *     server we have.
 *   - the message must PARSE as a document. Prose is not evidence of anything.
 *   - the value read is the vendor's own typed code, under a key literally
 *     named `ErrorCode`. That is the same shape `classifyTokenResponse` above
 *     already uses on OAuth's `error === 'invalid_grant'`.
 *
 * Anything else is `unavailable`, by design. An unrecognised failure is an
 * outage; guessing the other way puts a Reconnect button in front of an owner
 * whose credential is fine.
 *
 * The walk is recursive because the code sits inside the vendor's own error
 * ARRAY, and a nested envelope is a shape choice we do not control. It reads
 * only `ErrorCode` keys — never a free-text field.
 */
function credentialRefused(endpoint: string, message: unknown): boolean {
  if (typeof message !== 'string') return false;
  let host: string;
  try {
    host = new URL(endpoint).host;
  } catch {
    return false;
  }
  const entry = MCP_CREDENTIAL_REFUSAL.find((e) => e.host === host);
  if (!entry) return false;

  let doc: unknown;
  try {
    doc = JSON.parse(message);
  } catch {
    return false;
  }

  const codes = new Set(entry.codes);
  // BOUNDED, because the document came from the far side. `JSON.parse` has its
  // own depth ceiling and throws inside the guard above, but the stack left
  // after it returns is smaller than the stack it had, so a document that
  // parses can still overflow a walk of the same depth — and this function is
  // called from `rpc` OUTSIDE its try, so the throw would leave `mcpRpc` as an
  // exception rather than as an `McpResult`. Every real envelope is two or
  // three levels; 32 is far past any of them and far short of a stack.
  const walk = (node: unknown, depth: number): boolean => {
    if (depth > 32 || node === null || typeof node !== 'object') return false;
    if (Array.isArray(node)) return node.some((child) => walk(child, depth + 1));
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'ErrorCode' && typeof value === 'string' && codes.has(value)) return true;
      if (walk(value, depth + 1)) return true;
    }
    return false;
  };
  return walk(doc, 0);
}

async function rpc(
  endpoint: string,
  accessToken: string,
  method: string,
  params: unknown,
  fetchImpl: typeof fetch,
): Promise<McpResult<unknown>> {
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(30_000), // a tool call may take a while; never forever
      headers: { ...JSON_RPC_HEADERS, authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  } catch {
    return { ok: false, reason: 'unavailable' };
  }

  if (res.status === 401 || res.status === 403) return { ok: false, reason: 'needs_reauth' };
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get('retry-after'));
    return { ok: false, reason: 'rate_limited', ...(Number.isFinite(retryAfter) ? { retryAfter } : {}) };
  }
  if (!res.ok) return { ok: false, reason: 'unavailable' };

  const body = parseRpcBody(await res.text()) as
    | { result?: unknown; error?: { code?: number; message?: unknown } }
    | null;
  if (!body) return { ok: false, reason: 'unavailable' };
  // A JSON-RPC error rides a 200. Refusing to look inside it is how a vendor
  // failure becomes a silent empty result — and, CVL-254, how a REFUSED
  // CREDENTIAL becomes an outage: not every server puts that on a 401.
  if (body.error) {
    return credentialRefused(endpoint, body.error.message)
      ? { ok: false, reason: 'needs_reauth' }
      : { ok: false, reason: 'unavailable' };
  }
  if (body.result === undefined) return { ok: false, reason: 'unavailable' };
  return { ok: true, value: body.result };
}

export interface McpTool {
  name: string;
  description: string | null;
}

export async function listMcpTools(
  endpoint: string,
  accessToken: string,
  opts: McpFetchOptions = {},
): Promise<McpResult<McpTool[]>> {
  const answered = await rpc(endpoint, accessToken, 'tools/list', {}, opts.fetchImpl ?? fetch);
  if (!answered.ok) return answered;
  const tools = (answered.value as { tools?: Array<{ name?: unknown; description?: unknown }> }).tools;
  if (!Array.isArray(tools)) return { ok: false, reason: 'unavailable' };
  return {
    ok: true,
    value: tools
      .filter((tool): tool is { name: string; description?: unknown } => typeof tool?.name === 'string')
      .map((tool) => ({
        name: tool.name,
        description: typeof tool.description === 'string' ? tool.description : null,
      })),
  };
}

export async function callMcpTool(
  endpoint: string,
  accessToken: string,
  name: string,
  args: Record<string, unknown>,
  opts: McpFetchOptions = {},
): Promise<McpResult<unknown>> {
  const answered = await rpc(
    endpoint,
    accessToken,
    'tools/call',
    { name, arguments: args },
    opts.fetchImpl ?? fetch,
  );
  if (!answered.ok) return answered;
  const result = answered.value as { isError?: unknown };
  // MCP puts a TOOL failure inside a successful envelope. Reading the envelope
  // and not the flag is how "your ad account is not accessible" becomes an
  // empty report with no error anywhere.
  if (result?.isError === true) return { ok: false, reason: 'unavailable', detail: answered.value };
  return { ok: true, value: answered.value };
}
