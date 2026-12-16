/**
 * THE MACHINE MANIFEST — what this deployment can actually do, derived.
 *
 * There is no OpenAPI document in this product and that is a decision, not a
 * gap. An OpenAPI file is a second description of the server, written by hand,
 * that goes stale the first time somebody adds a route and forgets it. This
 * manifest is COMPUTED from the same three tables the server dispatches on: the
 * route allowlist, the write allowlist, and the tool catalogue. A capability
 * that appears here is one the server has; one the server has cannot fail to
 * appear.
 *
 * EVERY LIST BELOW IS DERIVED. If you are reading this because you want to add
 * a capability, add it to the allowlist or the catalogue — there is nothing to
 * edit here, and an entry typed in by hand would be the exact defect the file
 * exists to prevent.
 */
import { API_SCOPES, isWriteScope } from '../../../packages/db/src/api-tokens';
import { PAT_ROUTES, PAT_WRITE_ROUTES } from './pat-routes';
import { liveTools } from './catalogue';
import { ADVERTISED_SCOPES, MCP_PATH, protectedResourceMetadata } from './resource';
import { AS_METADATA_PATH, AUTHORIZE_PATH, REGISTER_PATH, TOKEN_PATH } from './oauth/metadata';
import { RESPONSE_TOKEN_CEILING } from './response-budget';
import { SPEC_REVISION, SUPPORTED_REVISIONS } from './transport';
import { CONFORMANCE } from './conformance';
import { TOKEN_MINTING_PAGE } from './dispatch';
import { PER_CREDENTIAL } from '../../../packages/db/src/quota-ceilings';

export function capabilities(origin: string) {
  return {
    product: 'Convertlyft',
    mcp: {
      endpoint: `${origin}${MCP_PATH}`,
      /** The workspace-scoped form. A client that names its workspace in the
       *  URL is refused a credential for any other one. */
      workspace_endpoint: `${origin}${MCP_PATH}/w/{workspace_id}`,
      transport: 'streamable-http',
      spec_revision: SPEC_REVISION,
      accepts_revisions: SUPPORTED_REVISIONS,
      /**
       * WHICH ERA, in the specification's own word.
       *
       * This is the field that stops the manifest overclaiming again. MCP
       * splits servers in two: modern ones take version, identity and
       * capabilities as per-request metadata; legacy ones establish a session
       * with an `initialize` handshake. This is the second kind, and the spec
       * is explicit that it is a property of the server rather than of a
       * request. Published so an integrator reads it here instead of finding
       * it out from a client that will not connect.
       */
      era: 'legacy',
      era_citation:
        'https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning#terminology',
      era_note:
        'We answer `initialize`. We do not require or validate the per-request `_meta` and header set revision 2026-07-28 makes mandatory — no MCP-Protocol-Version requirement, no Mcp-Method, no Mcp-Name, no clientCapabilities, and no -32021. A modern-only client will not work here.',
      /** Named and NULL rather than omitted, the same rule this file already
       *  applies to `authorization_servers`. */
      pagination: null,
      pagination_note:
        'Nothing here paginates: no cursor is accepted and no nextCursor is returned, on any call. Every list is capped by a `limit` argument and stops there, so rows past the cap are unreachable rather than on a second page. A loop written against the MCP pagination contract will silently miss them.',
      response_schemas: null,
      openapi: null,
      openapi_note:
        'There is no OpenAPI document, and the reason is measurable rather than stylistic: no tool on this server publishes an `outputSchema`, so a document derived from the route tables would emit an empty response schema for every operation — a file that says nothing while implying completeness. The manifest you are reading is computed from the same tables the server dispatches on. Revisit when tools carry outputSchema.',
      methods: ['POST'],
      /** Stated because it is the first thing an integrator assumes wrong. */
      session: 'stateless — no Mcp-Session-Id, no SSE, no stdio',
      batching: false,
      auth: 'Bearer credential on every method including initialize. Two ways to get one: connect by URL and press Allow on a browser consent screen (OAuth 2.1 + PKCE, see `discovery` below), or paste a personal access token minted on the Developer page. Both arrive as `Authorization: Bearer …` and are verified identically — the OAuth flow mints a personal access token, it does not issue a second kind of credential.',
      response_token_ceiling: RESPONSE_TOKEN_CEILING,
    },
    discovery: {
      protected_resource_metadata: `${origin}/.well-known/oauth-protected-resource`,
      /** RFC 9728 §3.1 also allows the path-inserted form for a resource that
       *  is not at the root. Both are served; both return the same document. */
      protected_resource_metadata_path_inserted: `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`,
      /** DERIVED FROM THE DOCUMENT THIS SERVER ACTUALLY SERVES, never typed in
       *  beside it: the manifest and RFC 9728 disagreeing about where the
       *  authorization server is would be the same class of defect
       *  `scopes.ts`'s header records, where the discovery document advertised
       *  a scope the mint form would not hand over. */
      authorization_servers: protectedResourceMetadata(origin).authorization_servers,
      authorization_server_metadata: `${origin}${AS_METADATA_PATH}`,
      registration_endpoint: `${origin}${REGISTER_PATH}`,
      authorization_endpoint: `${origin}${AUTHORIZE_PATH}`,
      token_endpoint: `${origin}${TOKEN_PATH}`,
      /** The page name is `dispatch.ts`'s constant, not a fourth copy: a scope
       *  refusal and this note have to send a reader to the same place. */
      authorization_servers_note: `Connect by URL: your client registers itself (RFC 7591), sends you to a browser consent screen that names the workspace it will be granted, and exchanges the code for a credential with PKCE. S256 only — plain is refused, not merely unadvertised. There is no refresh_token grant and no client_credentials grant, and every client is a public client, so no client_secret is issued or accepted. What the exchange mints is an ordinary personal access token, which is also what the ${TOKEN_MINTING_PAGE} mints by hand for CI. RFC 8707 resource indicators are honoured at the authorization endpoint and re-validated from the ?resource= query parameter on every call.`,
    },
    scopes: {
      /** The whole vocabulary the token table accepts. */
      catalogue: API_SCOPES,
      /** The subset something on THIS deployment actually requires. Derived
       *  from the routes and the tools — see `scopes.ts`. */
      advertised: ADVERTISED_SCOPES,
      /** The write half, by itself, because it is the list that matters. Every
       *  ADVERTISED scope that writes, whether a write route or only a tool
       *  needs it: derived from the routes alone, it left out issues:write
       *  (needed only by cvl_error_fix_shipped), and the Developer page's
       *  "Read everything" offered it as a read (app audit 2026-09-30). */
      writes: ADVERTISED_SCOPES.filter((s) => isWriteScope(s)),
    },
    endpoints: {
      read: PAT_ROUTES.map((r) => ({
        path: r.path,
        method: r.method,
        scopes: r.scopes,
        window: r.window,
        what: r.what,
      })),
      write: PAT_WRITE_ROUTES.map((r) => ({
        path: r.path,
        method: r.method,
        scopes: r.scopes,
        what: r.what,
      })),
    },
    // liveTools: cvl_ask is withheld while Ask is switched off (catalogue.ts).
    tools: liveTools().map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      scopes: t.scopes,
      mirrors: t.mirrors ?? null,
      narrow_with: t.narrowWith ?? null,
    })),
    limits: {
      calls_per_minute: PER_CREDENTIAL.minute,
      calls_per_day: PER_CREDENTIAL.day,
      /**
       * PER PERSONAL ACCESS TOKEN, not "per credential", and the difference is
       * a real one. `bucketsFor` gives a credential that can span workspaces a
       * tighter 60/5,000 pair; only a session credential can, and no session
       * reaches this door. Saying "per credential" over the loose numbers would
       * be publishing a figure that is untrue for a credential class the server
       * already implements.
       */
      applies_to: 'personal access token',
      note: 'One call is one request, whatever it asks for. initialize and tools/list each cost a call.',
      /**
       * THE CEILING WAS PUBLISHED WITHOUT A GAUGE, which is a number a caller
       * can read and still not act on. These are the headers that close it.
       */
      headers: {
        limit: 'X-RateLimit-Requests-Limit',
        remaining: 'X-RateLimit-Requests-Remaining',
        reset: 'X-RateLimit-Requests-Reset',
        policy: 'RateLimit-Policy',
        current: 'RateLimit',
      },
      header_describes: 'the bucket closest to its limit',
      reset_unit: 'seconds until that bucket resets',
      read_consumption_at: '/api/whoami',
      headers_note:
        'Sent on every answer we CHARGE for, the 429 included. NOT on a call refused at the door: no credential (401), a token we do not accept, or a real token missing the route\'s scopes (403 missing_scope). The REST door demands the route\'s scopes before it charges anything, so such a call spends nothing, there is no api_quota row for it, and a zero would be a number we invented. The figures come from the api_quota row the call just incremented. RateLimit and RateLimit-Policy follow draft-ietf-httpapi-ratelimit-headers-11, which is a DRAFT and not an RFC; the X-RateLimit-Requests-* triple is the stable one to pin to.',
    },
    /**
     * HOW THIS API VERSIONS, WHICH IS: IT DOES NOT.
     *
     * Named as absent rather than left out. MCP itself runs a twelve-month
     * deprecation policy; we run none, and an integrator is better served
     * knowing that than inferring a promise from silence.
     */
    versioning: {
      pin: null,
      deprecation_policy: null,
      changelog: null,
      note: 'There is no version pin on this API — no /v1/ in any path — no deprecation window and no changelog. This manifest is the contract: it is computed from the same tables the server dispatches on, so it cannot describe a call that does not exist. It carries no promise about how long a call will keep existing.',
    },
    /**
     * WHERE WE STAND AGAINST THE SPECIFICATION, row by row, with citations.
     *
     * Rendered from `conformance.ts` rather than restated, and every row in it
     * has a test in `conformance.test.ts` paired by set. A deviation a
     * developer discovers by hitting it is the failure this list prevents.
     */
    conformance: CONFORMANCE,
    evidence_classes: {
      measured: 'Counted from events this workspace received.',
      indexed: 'Read from a table we keep about the workspace — a board, a roster, a connection row. True of our records.',
      modelled: 'Derived, estimated or inferred. Nothing on this deployment returns one.',
    },
  };
}

/**
 * The prose form, for a model reading the server rather than an integrator
 * reading a schema.
 *
 * GENERATED FROM THE SAME TABLES. A hand-written `llms.txt` beside a derived
 * manifest is two documents that disagree, and the one a model reads is the one
 * that would be wrong.
 */
export function llmsText(origin: string): string {
  const c = capabilities(origin);
  const lines: string[] = [
    '# Convertlyft',
    '',
    'Convertlyft measures what happens on a website and says what it can and cannot see.',
    'This document is generated from the running server. Every list in it is derived from',
    'the code that answers the calls, so it cannot describe an endpoint that does not exist.',
    '',
    '## Connecting an agent',
    '',
    `MCP endpoint: ${c.mcp.endpoint}`,
    `Transport: ${c.mcp.transport}, ${c.mcp.methods.join('/')} only, ${c.mcp.session}.`,
    `Spec revision ${c.mcp.spec_revision}. Also accepts ${c.mcp.accepts_revisions.join(', ')}.`,
    '',
    'Authenticate every call, including initialize, with a bearer credential:',
    '',
    '    Authorization: Bearer cvl_pat_...',
    '',
    'A token travels in the header and never in a URL — a token in a query string is',
    'refused with code token_in_query rather than accepted, because a URL lands in access',
    'logs and browser history.',
    '',
    'There are two ways to hold one, and they produce the same credential.',
    '',
    '### 1. Connect by URL (OAuth 2.1 + PKCE) — nothing is pasted',
    '',
    'Add the MCP endpoint above to your client. It discovers the rest:',
    '',
    `    GET  ${c.discovery.protected_resource_metadata}`,
    `         -> authorization_servers: ["${origin}"]`,
    `    GET  ${c.discovery.authorization_server_metadata}`,
    '         -> the four endpoints below, and code_challenge_methods_supported: ["S256"]',
    `    POST ${c.discovery.registration_endpoint}      register yourself (RFC 7591). No secret is issued.`,
    `    GET  ${c.discovery.authorization_endpoint}     open this in a browser. A person picks the workspace and presses Allow.`,
    `    POST ${c.discovery.token_endpoint}         exchange the code with your code_verifier.`,
    '',
    'PKCE is required and S256 is the only method — `plain` is refused, not merely',
    'unadvertised. There is no refresh_token grant: the credential lives as long as any',
    'minted token does, and a client whose token expires runs the browser flow again.',
    '',
    'The credential is bound to ONE workspace — the one named on the consent screen — and',
    'naming any other workspace on a call is refused with workspace_mismatch.',
    '',
    '### 2. A personal access token, for CI and scripts',
    '',
    `Minted by the workspace owner on the ${TOKEN_MINTING_PAGE} with the scopes they tick, revealed`,
    'once. Nothing about a call differs; this is the same credential shape by a different',
    'route, and it is the one to use where there is no browser to consent in.',
    '',
    'Whichever way it was obtained: the person who created it must still be a member of the',
    'workspace, and if they are a MEMBER rather than the owner, the credential reads and does',
    'not write. cvl_whoami reports both — `scopes` is what it can exercise, `withheld_scopes`',
    'is what its row carries that the role will not allow.',
    '',
    '## When a call is refused',
    '',
    'Branch on the `code`, not on the sentence. The sentence is written for a person and',
    'may be reworded; the code is a contract.',
    '',
    '    token_malformed              the Authorization header is not `Bearer <token>`',
    '    token_unknown                no such token',
    '    token_revoked                somebody revoked it — mint a new one',
    '    token_expired                it aged out — mint a new one',
    '    missing_scope                real token, wrong scopes. The body names which',
    '    member_cannot_write          real token, and it HOLDS the scope — but the person who',
    '                                 created it is a member of this workspace rather than its',
    '                                 owner, and members read. Minting another token will not',
    '                                 change that. Ask an owner.',
    '    workspace_mismatch           the token is not for the workspace you named',
    '    creator_not_member           the person who made this token has left the workspace',
    '    quota_exceeded               over the call budget. retry-after says when',
    '    resource_mismatch            your ?resource= names a different server',
    '',
    'Call cvl_whoami first when anything refuses. It demands no scope and it names exactly',
    'what this credential holds and how much budget is left.',
    '',
    '## Reading a result honestly',
    '',
    'Every result carries `evidence`:',
    '',
  ];
  for (const [name, meaning] of Object.entries(c.evidence_classes)) {
    lines.push(`    ${name.padEnd(10)} ${meaning}`);
  }
  lines.push(
    '',
    'A rate over zero visits is null, never 0. "0% bought" is a claim about behaviour;',
    'null is the absence of anything to divide by. Do not report one as the other.',
    '',
    'If a report reads zero, call cvl_install_verify before concluding the numbers fell.',
    'Nothing arriving and nothing happening look identical in a total.',
    '',
    '## Tools',
    '',
  );
  for (const tool of c.tools) {
    lines.push(`### ${tool.name}`);
    lines.push(tool.description);
    lines.push(`scopes: ${tool.scopes.length ? tool.scopes.join(', ') : 'none — authentication is enough'}`);
    if (tool.mirrors) lines.push(`same answer over HTTP: GET ${tool.mirrors}`);
    lines.push('');
  }
  lines.push('## HTTP endpoints', '');
  for (const e of c.endpoints.read) {
    lines.push(`${e.method} ${e.path}`);
    lines.push(`  ${e.what}`);
    lines.push(`  scopes: ${e.scopes.length ? e.scopes.join(', ') : 'none'} · time range: ${e.window}`);
  }
  lines.push('');
  lines.push('Writes. This is the whole list:', '');
  for (const e of c.endpoints.write) {
    lines.push(`${e.method} ${e.path}`);
    lines.push(`  ${e.what}`);
    lines.push(`  scopes: ${e.scopes.join(', ')}`);
  }
  lines.push(
    '',
    '## Limits',
    '',
    `${c.limits.calls_per_minute} calls a minute, ${c.limits.calls_per_day} a day, per ${c.limits.applies_to}.`,
    c.limits.note,
    `Every answer we charge for carries ${c.limits.headers.limit}, ${c.limits.headers.remaining} and`,
    `${c.limits.headers.reset}, describing ${c.limits.header_describes}. ${c.limits.headers_note}`,
    `Call cvl_whoami, or GET ${c.limits.read_consumption_at}, to read current consumption without waiting`,
    'for a refusal. That call is charged like any call we answer; a call refused at the door is not.',
    `One answer is capped at about ${c.mcp.response_token_ceiling.toLocaleString('en-US')} tokens. Over that it is REFUSED, not truncated —`,
    'a cut-short answer reads like a complete one. The refusal names the arguments that',
    'would make it smaller.',
    '',
  );
  return lines.join('\n');
}
