/**
 * WHAT THIS SERVER DOES AND DOES NOT DO, MEASURED AGAINST THE SPECIFICATION.
 *
 * A developer hitting an undocumented deviation is the failure mode this table
 * exists to prevent. It is not a badge: half these rows say we do not do
 * something, and those are the valuable half.
 *
 * READ, NOT REMEMBERED. Every `citation_url` was fetched from
 * modelcontextprotocol.io on 2026-08-25 and the sentence quoted in `reason` is
 * the one that page carries. Fetch it again before you change a row.
 *
 * PAIRED BY SET. `tests/conformance.test.ts` iterates this array and generates
 * one test per row, and asserts that the set of row ids equals the set of
 * assertion ids. A row published with nothing checking it fails the build; an
 * assertion for a row nobody published fails too. The same trick `registry.ts`
 * uses for `mirrors`, done by set rather than by count — a count is satisfied
 * by five copies of one test.
 *
 * THE MANIFEST RENDERS THIS ARRAY. `capabilities()` publishes it, the Developer
 * page displays what the manifest published, and the tests below prove it. One
 * table, three readers, no second copy to drift.
 */

export type ConformanceStatus = 'meets' | 'deviates';

export interface ConformanceRow {
  /** The id the paired test is keyed on. Stable — it is a contract with the suite. */
  readonly id: string;
  /** What the standard asks for, in the words an integrator would use. */
  readonly requirement: string;
  /** Where it says so. Fetched, not recalled. */
  readonly citation_url: string;
  readonly status: ConformanceStatus;
  /** For `deviates`, why — and what it costs the caller. For `meets`, how. */
  readonly reason: string;
}

const SPEC = 'https://modelcontextprotocol.io/specification/2026-07-28';

export const CONFORMANCE: readonly ConformanceRow[] = [
  {
    id: 'era-legacy',
    requirement:
      'A server is either modern — it takes version, identity and capabilities as per-request metadata — or legacy, which opens a connection with an initialize handshake.',
    citation_url: `${SPEC}/basic/versioning#terminology`,
    status: 'deviates',
    reason:
      'This server is LEGACY. It answers initialize, and it does not require or validate the per-request set revision 2026-07-28 makes mandatory: the Mcp-Method and Mcp-Name headers, and the _meta fields io.modelcontextprotocol/protocolVersion and io.modelcontextprotocol/clientCapabilities. It emits no -32021. The spec settles which side of the line that puts us on: "The era determination is a property of the server, not of an individual request." A modern-only client will not work here; a client that speaks 2025-11-25 or older will.',
  },
  {
    id: 'unsupported-protocol-version',
    requirement:
      'A server that does not implement the requested protocol version MUST answer -32022 with HTTP 400, listing the versions it does support.',
    citation_url: `${SPEC}/basic/versioning#protocol-version-negotiation`,
    status: 'meets',
    reason:
      'An unknown revision — in the MCP-Protocol-Version header, in _meta, or in the initialize handshake field — is refused with -32022, HTTP 400, and data carrying both supported and requested. It used to be downgraded silently to our own revision, which told a client it had negotiated something it had not.',
  },
  {
    id: 'header-body-agreement',
    requirement:
      'The MCP-Protocol-Version header MUST match the io.modelcontextprotocol/protocolVersion field in the body. A mismatch MUST be refused with HTTP 400 and -32020.',
    citation_url: `${SPEC}/basic/transports/streamable-http#server-validation`,
    status: 'meets',
    reason:
      'Where both are present and disagree, the request is refused with -32020 and HTTP 400. An ABSENT header is still accepted, on the spec\'s own allowance that a server supporting pre-2025-06-18 clients MAY treat a headerless request as 2025-03-26 — refusing it would break every client in the field for no security gain.',
  },
  {
    id: 'server-discover',
    requirement: 'Servers MUST implement server/discover.',
    citation_url: `${SPEC}/server/discover`,
    status: 'meets',
    reason:
      'server/discover answers with supportedVersions, capabilities, instructions and serverInfo, so a client can learn what this server speaks in one call instead of probing. ttlMs and cacheScope are omitted rather than filled in: both are optional and this server has no caching story to promise.',
  },
  {
    id: 'result-type',
    requirement:
      'A result MUST include a resultType field. Clients MUST treat an absent resultType as "complete".',
    citation_url: `${SPEC}/basic/index#resulttype`,
    status: 'meets',
    reason:
      'resultType is stamped in the JSON-RPC envelope rather than at each call site, so no result path can miss it — the scope refusal and both shaping refusals carry it too, because an isError result is a COMPLETE result. Adding it is safe for older clients by the spec\'s own backward-compatibility rule.',
  },
  {
    id: 'server-info-in-results',
    requirement:
      'Servers SHOULD include io.modelcontextprotocol/serverInfo in every result\'s _meta, to identify themselves without relying on prior connection state.',
    citation_url: `${SPEC}/basic/index#_meta`,
    status: 'meets',
    reason:
      'Every result carries it, not only the handshake — stamped in the same envelope builder as resultType, for the same reason.',
  },
  {
    id: 'unknown-method-404',
    requirement:
      'A server that does not implement the requested RPC method MUST respond with 404 Not Found and a JSON-RPC error with code -32601.',
    citation_url: `${SPEC}/basic/transports/streamable-http#protocol-version-header`,
    status: 'meets',
    reason:
      'An unimplemented METHOD is 404 with -32601. An unknown TOOL NAME is deliberately NOT: tools/call is implemented and the name is wrong, so it stays HTTP 200 and the JSON-RPC error reaches the client library holding the stale list. Two different mistakes, two different answers.',
  },
  {
    id: 'origin-host-only',
    requirement:
      'Servers MUST validate the Origin header on all incoming connections. If the Origin header is present and invalid, servers MUST respond with HTTP 403 Forbidden.',
    citation_url: `${SPEC}/basic/transports/streamable-http#security--endpoint`,
    status: 'deviates',
    reason:
      'We validate, and we refuse with 403 — but we compare the HOST only, not the full origin. The reason is a limit of the server and worth knowing: it builds its own URL with a hardcoded http:// scheme, so it cannot see whether it was reached over TLS. Comparing full origins would refuse every browser client on a real HTTPS deployment. A request with no Origin at all is accepted, which is what a non-browser client sends.',
  },
  {
    id: 'rate-limit-headers',
    requirement:
      'A public API states its rate limits, and reports consumption on the response rather than only publishing the ceiling.',
    citation_url: 'https://datatracker.ietf.org/doc/html/draft-ietf-httpapi-ratelimit-headers-11',
    status: 'deviates',
    reason:
      'Every answer we CHARGE for carries X-RateLimit-Requests-Limit, -Remaining and -Reset for the bucket closest to its limit, plus RateLimit and RateLimit-Policy in the IETF draft\'s shape, read from the api_quota row that call just spent rather than from a process counter. THE GAP, and why this row is not a tick: a REST call refused at the door carries none of them — no credential (401), a token we do not accept, or a real token missing the ROUTE\'s scopes (403 missing_scope). The REST door demands the route\'s scopes before it charges anything, so such a call spends nothing, there is no api_quota row for it, and a zero would be a number we invented. The same scope refusal on the MCP door IS charged and IS gauged, because there each tool demands its own scope after the door has already charged. A client that parses the triple on every response has to tolerate its absence on a refusal. RateLimit and RateLimit-Policy are a DRAFT, not an RFC — the X-RateLimit-Requests-* triple is the stable one to pin to.',
  },
  {
    id: 'no-pagination',
    requirement:
      'MCP paginates list operations with an opaque `cursor` and an optional `nextCursor`, so a caller can reach results past the first page.',
    citation_url: `${SPEC}/server/utilities/pagination`,
    status: 'deviates',
    reason:
      'Nothing on this server paginates. Measured: zero occurrences of "cursor" across apps/mcp-server/lib. Being precise about which half of that matters: tools/list returning every tool in one answer is FINE — nextCursor is optional and clients must support non-paginated flows. The real gap is our own data tools and their REST twins. Each is capped by a `limit` argument and offers no continuation at all, so rows past the cap are unreachable rather than merely on a second page. A caller who assumes a cursor writes a loop that silently misses rows.',
  },
  {
    id: 'authorization-servers',
    requirement:
      'RFC 9728 protected-resource metadata MAY name the authorization servers that issue tokens for the resource, and an MCP client uses that name to discover an OAuth 2.1 authorization server it can register with and obtain a token from.',
    citation_url: `${SPEC}/basic/index#auth`,
    status: 'meets',
    reason:
      'This row said "deviates" until Phase 7 and the reason it gave was true at the time: there was no authorization server, no dynamic client registration and no token issuer, so naming one would have sent every unconfigured client into a loop. There is one now. The protected-resource document names this same origin, which serves RFC 8414 metadata at /.well-known/oauth-authorization-server, RFC 7591 registration at /oauth/register, an authorization endpoint with a consent screen that names the workspace being granted, and a token endpoint that requires PKCE with S256 and refuses plain. What comes out is an ordinary personal access token, so every later call is verified by the same code a hand-minted one is.',
  },
  {
    id: 'scope-refusal-is-tool-error',
    requirement:
      'An HTTP resource server refuses a token missing a required scope with 403 and WWW-Authenticate: error="insufficient_scope".',
    citation_url: 'https://datatracker.ietf.org/doc/html/rfc6750#section-3.1',
    status: 'deviates',
    reason:
      'On the MCP door a missing scope is an isError tool result at HTTP 200, not a 403. Deliberate: a JSON-RPC error is eaten by the client library, and the model is the only party that can act on "mint a token with `sessions:read`" — so the refusal names the missing scopes, the whole requirement, and the remedy. The REST twin of the same call DOES return 403, because there the caller is a program reading a status code.',
  },
  {
    id: 'no-output-schema',
    requirement:
      'A tool MAY publish an outputSchema describing the shape of its result, so a caller can validate what comes back.',
    citation_url: `${SPEC}/server/tools`,
    status: 'deviates',
    reason:
      'No tool on this server publishes one. Measured: zero occurrences of "outputSchema" across apps/mcp-server/lib. This is also the honest reason there is no OpenAPI document: OpenAPI\'s value is per-operation request AND response schemas, and a document derived from the route tables would emit an empty response schema for every operation — a file that says nothing while implying completeness. Revisit when tools carry outputSchema, not before.',
  },
  {
    id: 'feature-set',
    requirement:
      'Servers declare the capabilities they serve, and the transport offers SSE streams, subscriptions, multi round-trip requests, resources and prompts.',
    citation_url: `${SPEC}/basic/transports/streamable-http`,
    status: 'deviates',
    reason:
      'This server serves tools and nothing else. No SSE stream, no subscriptions/listen, no multi round-trip requests, no resources, no prompts. initialize declares only tools, and each absent method answers 404 with -32601 rather than hanging or half-working — a declared capability is a promise a client acts on.',
  },
  {
    id: 'no-version-pin',
    requirement:
      'A public API states how it versions, and how long a deprecated thing keeps working. MCP itself runs a twelve-month deprecation policy.',
    citation_url: 'https://modelcontextprotocol.io/community/feature-lifecycle',
    status: 'deviates',
    reason:
      'There is no version pin on this API — no /v1/ in any path — no deprecation window, and no changelog. The manifest at /api/public/capabilities is the contract: it is computed from the tables the server dispatches on, so it cannot describe a call that does not exist, but it also carries no promise about how long a call will keep existing. Named as absent rather than implied.',
  },
];

/** The rows a reader should look at first: the ones where we do not comply. */
export const DEVIATIONS: readonly ConformanceRow[] = CONFORMANCE.filter(
  (row) => row.status === 'deviates',
);
