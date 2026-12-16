import { captureAndSend } from '../../../../packages/db/src/server-errors';
import { API_VERSION } from '../api-version';
import { scrubCredits } from '../../../../packages/db/src/pricing-v2-scrub';
import {
  NO_SCOPE_REQUIRED,
  resolvePrincipal,
  type PrincipalErrorCode,
  type PrincipalResult,
  type ResolvedPrincipal,
} from '../principal';
import { authorizationPresented, finishDecision, recordDecision, refusedCredential, type DecisionContext } from '../auth';
import { noteMcpClient, type ApiAuditFinish, type McpOutcome } from '../../../../packages/db/src/api-audit';
import { countDoorCall, type DoorCall } from '../../../../packages/db/src/mcp-door-counts';
import { digestArgs, getDb, isWriteScope, type ApiScope } from '@convertlyft/db';
import { NOT_EXECUTED_SENTENCE, draftedSentence, needsApproval } from '../../../../packages/tools/src/classes';
import { draftFromToolCall } from '../../../../apps/mcp-server/lib/dispatch';
import { recordToolUsage } from '../../../../packages/db/src/usage';
import { doorZone, zonedDayArgs } from '../../../../packages/db/src/workspace-timezone';
import { attachReceipt } from '../../../../apps/mcp-server/lib/receipt';
import { enforceQuota } from '../quota';
import {
  BUILDER_SCOPE,
  PROMPTS,
  ResourceFailure,
  TODO_RESOURCE_SCOPE,
  TODO_URI_PREFIX,
  readTodoResource,
  findPrompt,
  listBuilderResources,
  readBuilderResource,
} from './builder';
import { nextHints, skillGate } from './hints';
import { answerPublic, isPublicToolCall, limitRefusal, publicCallWithoutToken } from './public-door';
import { rateLimit } from '../rate-limit';
import { CONSUMER_HEADER, consumerOf, ICONS, INSTRUCTIONS, SERVER_DESCRIPTION, UNTRUSTED_META, WEBSITE_URL, alwaysLoadMeta, annotationsOf, checkArguments, originAllowed, publishedInputSchema, untrusted, withUntrustedNote } from './door-shape';
import { publishedOutputSchema } from './output-schema';
import { TOOLS as ARCHIVED_TOOLS, ToolFailure, findTool, visibleTools, type McpTool } from './registry';
import { pressOnlyTool } from './press-tools';
import { busyRefusal, windowTimeoutRefusal } from './window-timeout';
import { selectFields, withFieldsArgument, withinBudget } from './response-budget';
import { mcpChallenge, validateResource } from './resource';
import { failureResult, listableWith, toolError, usabilityMeta, withHints } from './result-shape';
import { didYouMean } from '../../../../packages/tools/src/arg-check';
import { CALL_READ, FEATURES, isListed, isWriteTool, parseSurface, runnerTarget, surfaceTools, type Surface } from './tool-surface';
import { SKILL_URI_PREFIX, listSkillResources, readSkillResource } from './skills';
import { SKILL_PROMPTS, findSkillPrompt } from './skill-tools';
import { holdsScope } from './scopes';
import { missingScopeRemedy } from '../../../../apps/mcp-server/lib/oauth/request';
import { isConnectedAppToken } from '../../../../packages/db/src/api-tokens';

/**
 * CVL-180 — MCP Streamable HTTP, server side. One POST, JSON-RPC 2.0 in, JSON
 * out.
 *
 * WHY THIS IS ~200 LINES AND NOT `mcp-handler`. The ticket names that package
 * pinned to an exact version, and the loop contract this lane runs under
 * forbids `npm install` outright — four lanes share one lockfile and adding a
 * BETA SDK plus zod (the design record's own words: "The SDK v2 line is beta")
 * from an unattended run is exactly the class of change that ban exists for.
 * The question is posted on CVL-197 rather than decided here.
 *
 * What tipped it from "blocked" to "build it": this repo ALREADY speaks this
 * protocol by hand, from the other end. `lib/mcp-client.ts` (CVL-195) is a
 * hand-rolled MCP client, measured against Meta's live server, with no SDK —
 * so an SDK on the server side would make this codebase hold two opinions
 * about one wire format rather than none. The version-pin criterion is the one
 * thing this cannot deliver, and it is named as unmet rather than worked
 * around. See SPEC_REVISION below for what IS pinned and tested.
 *
 * DELIBERATELY NOT IMPLEMENTED, each with its reason:
 *
 *   SSE / `text/event-stream` — the spec lets a server answer a POST with a
 *       single JSON body OR a stream. Only the public scan tools stream (S5 /
 *       P14, `public-door.ts`): their wait sends progress. Every other tool is
 *       one read that returns once.
 *   `Mcp-Session-Id` — optional, and this server is stateless by construction.
 *       Every POST carries its own credential and resolves its own principal,
 *       which is what makes it correct on a serverless function that may not
 *       be the same instance twice.
 *   JSON-RPC batching — removed from MCP in the 2025-06-18 revision. An array
 *       is refused with a message that says so, rather than silently ignored.
 */

/**
 * The revision this transport reports in `initialize`.
 *
 * PINNED AND ASSERTED, because it is the one thing a client cannot discover
 * any other way: `352-mcp-transport.test.ts` fails if the constant moves
 * without the test moving with it, which is the criterion "version-pin test is
 * red on an unintended bump" applied to the thing this slice actually ships.
 */
// S1 / P12: 2026-07-28 is not claimed until its stateless `_meta` +
// `server/discover` era is built (it answered -32601 when it was).
export const SPEC_REVISION = '2025-11-25';

/**
 * Revisions we will echo back when a client asks for one of them. Negotiation
 * is the spec's: answer with the client's version when we speak it, otherwise
 * with ours and let the client decide whether to continue. Answering with the
 * client's own string unconditionally would be a mirror, not a negotiation —
 * it would claim we speak every revision that will ever exist.
 */
export const SUPPORTED_REVISIONS: readonly string[] = [SPEC_REVISION, '2025-06-18', '2025-03-26'];

/**
 * CVL-481 S1 — no-token discovery calls (the lists and resources/read) per
 * address per minute. `tools/list` alone is ~250 KB, and the pentest of
 * 2026-10-24 found it unlimited. In-process (`lib/rate-limit.ts`), NOT the
 * `api_quota` row: a durable counter is one write per call, refused calls
 * included, so a flood would land on the database instead of costing CPU.
 * ponytail: per instance, so N instances allow N × this; a hard cap is a
 * platform firewall rule.
 */
export const DISCOVERY_PER_MINUTE = 60;

export const SERVER_INFO = {
  name: 'convertlyft',
  title: 'Convertlyft',
  version: '1.0.0',
  description: SERVER_DESCRIPTION,
  icons: ICONS,
  websiteUrl: WEBSITE_URL,
} as const;

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

type JsonRpcId = string | number | null;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
/** MCP's own code for `resources/read` against a URI the server does not
 *  serve. Not a JSON-RPC standard code — the spec reserves this one. */
const RESOURCE_NOT_FOUND = -32002;

function rpcError(id: JsonRpcId, code: number, message: string, status = 200, data?: Record<string, unknown>): Response {
  return Response.json({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } }, { status });
}

function rpcResult(id: JsonRpcId, result: unknown): Response {
  return Response.json({ jsonrpc: '2.0', id, result });
}

/**
 * An HTTP-level refusal, not a JSON-RPC one.
 *
 * Authorization failures MUST be HTTP statuses with a `WWW-Authenticate`
 * header: that is what an MCP client watches for to start discovery, and it is
 * exactly what `lib/mcp-client.ts` looks for when it probes a vendor. Wrapping
 * a 401 in a 200 JSON-RPC error body would leave a conforming client with
 * nothing to discover from.
 */
function httpRefusal(status: number, body: Record<string, unknown>, challenge?: string): Response {
  const headers = challenge ? { 'www-authenticate': challenge } : undefined;
  return Response.json(body, { status, headers });
}

/**
 * CVL-183 — a shaping refusal, in the shape every other refusal on this door
 * already has: the prose a model reads, and the structured half a client
 * branches on. It is a TOOL error rather than a JSON-RPC one for the same
 * reason a scope refusal is — a protocol error is eaten by the client library
 * and never reaches the model that could act on it.
 */
function shapingRefusal(refused: { message: string; detail: Record<string, unknown> }) {
  return toolError('invalid_argument', refused.message, refused.detail);
}

/**
 * A tool that returns a picture (the crawl API's `cvl_crawl_page` with
 * screenshot) puts it under `screenshot: { mime_type, data_base64 }`. It is
 * lifted out BEFORE field selection and the budget — a 100 KB image is not
 * [removed when published: a note that named a real site or a private business detail]
 * beside the text, the way an MCP client shows a picture to the model.
 */
export function liftImage(payload: unknown): { rest: unknown; image: { data: string; mimeType: string } | null } {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return { rest: payload, image: null };
  const { screenshot, ...rest } = payload as Record<string, unknown>;
  const shot = screenshot as { mime_type?: unknown; data_base64?: unknown } | undefined;
  if (!shot || typeof shot.data_base64 !== 'string') return { rest: payload, image: null };
  return {
    rest: { ...rest, screenshot: { mime_type: shot.mime_type, attached: 'as an image content block' } },
    image: { data: shot.data_base64, mimeType: typeof shot.mime_type === 'string' ? shot.mime_type : 'image/jpeg' },
  };
}

function textContent(payload: unknown, image: { data: string; mimeType: string } | null = null) {
  if (image) {
    return {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }, { type: 'image', data: image.data, mimeType: image.mimeType }],
      structuredContent: payload,
    };
  }
  return {
    // `text` is what every revision and every client can read. The JSON is
    // pretty-printed because the consumer is a language model, not a parser.
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

/**
 * The whole endpoint. `scopedWorkspaceId` is non-null on
 * `/mcp/w/{workspaceId}` and null on the canonical `/mcp`.
 */
/**
 * CVL-323 — stamp the contract version on the way out, at the one place every
 * transport response passes through.
 *
 * `next.config.ts` sets this header on `source: '/api/:path*'` — BY PATH, NOT
 * BY HANDLER. The MCP host serves this same handler at `/mcp`, which does not
 * match that pattern, so production answered `/api/mcp` with the version and
 * `mcp.convertlyft.example/mcp` — the address the manifest advertises and
 * `/app/settings/api` tells an owner to paste — without it. The one door every
 * agent is told to use was the only one that could not say which contract it
 * speaks.
 *
 * The three distribution documents already answer this way and `docs/API.md`
 * §10 says why in writing: they are served at rewritten public URLs where
 * `/api/:path*` does not match, so they set it in their own handlers. Same
 * constant, never a second literal.
 */
function versioned(res: Response): Response {
  res.headers.set('Convertlyft-API-Version', API_VERSION);
  return res;
}

export async function handleMcp(req: Request, scopedWorkspaceId: string | null): Promise<Response> {
  return withCors(req, versioned(await handleMcpRequest(req, scopedWorkspaceId)));
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * call this door only from an origin `originAllowed` lists — the same list the
 * Origin check refuses others by — and it may read the 401's WWW-Authenticate,
 * which is how it learns where to sign in.
 */
const CORS_REQUEST_HEADERS = `authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id, ${CONSUMER_HEADER}`;
function withCors(req: Request, res: Response): Response {
  const origin = req.headers.get('origin');
  if (origin === null || !originAllowed(origin)) return res;
  res.headers.set('access-control-allow-origin', origin);
  res.headers.set('access-control-expose-headers', 'www-authenticate, mcp-session-id, convertlyft-api-version');
  res.headers.append('vary', 'Origin');
  return res;
}

/** The preflight: 204 for a listed origin, 403 for any other. */
export function mcpPreflight(req: Request): Response {
  const origin = req.headers.get('origin');
  if (origin === null || !originAllowed(origin)) {
    return Response.json({ error: 'this origin may not call the MCP endpoint from a browser', code: 'origin_not_allowed' }, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': CORS_REQUEST_HEADERS,
      'access-control-max-age': '600',
      vary: 'Origin',
    },
  });
}

async function handleMcpRequest(req: Request, scopedWorkspaceId: string | null): Promise<Response> {
  const url = new URL(req.url);

  // S1 / P12 — a browser origin we did not list is refused before anything
  // else (DNS-rebinding guard in the spec's transport section), and so is a
  // protocol revision header this door does not speak.
  const origin = req.headers.get('origin');
  if (origin !== null && !originAllowed(origin)) {
    return Response.json({ error: `requests from ${origin} are not accepted on this endpoint`, code: 'origin_not_allowed' }, { status: 403 });
  }
  const revision = req.headers.get('mcp-protocol-version');
  if (revision !== null && !SUPPORTED_REVISIONS.includes(revision)) {
    return Response.json(
      { error: `MCP-Protocol-Version ${revision} is not supported; send one of ${SUPPORTED_REVISIONS.join(', ')}`, code: 'unsupported_protocol_version', supported: SUPPORTED_REVISIONS },
      { status: 400 },
    );
  }
  // S10 / D14 — `?features=` and `?read_only=` on the connection URL. A
  // misspelt group is a 400 rather than a quietly shorter list.
  const parsed = parseSurface(url);
  if (!parsed.ok) {
    return Response.json(
      { error: `unknown features: ${parsed.unknown.join(', ')}. Use any of ${FEATURES.join(', ')}.`, code: 'unknown_feature', features: FEATURES },
      { status: 400 },
    );
  }
  const surface = parsed.surface;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return rpcError(null, PARSE_ERROR, 'the request body is not JSON', 400);
  }

  if (Array.isArray(body)) {
    return rpcError(
      null,
      INVALID_REQUEST,
      'JSON-RPC batching was removed from MCP in the 2025-06-18 revision — send one request per POST',
      400,
    );
  }
  if (typeof body !== 'object' || body === null) {
    return rpcError(null, INVALID_REQUEST, 'the request body must be a JSON-RPC object', 400);
  }

  const rpc = body as JsonRpcRequest;
  const method = typeof rpc.method === 'string' ? rpc.method : null;
  // JSON-RPC: absent `id` means a NOTIFICATION, which gets no response body at
  // all. `notifications/initialized` is the one every client sends, and
  // answering it with a result is how a strict client decides we are broken.
  const isNotification = !('id' in rpc) || rpc.id === undefined;
  const id: JsonRpcId =
    typeof rpc.id === 'string' || typeof rpc.id === 'number' ? rpc.id : null;

  if (method === null) {
    return rpcError(id, INVALID_REQUEST, 'the request names no method', 400);
  }

  /**
   * CVL-325 — this door's authorization decisions become `api_audit` rows.
   *
   * `api_audit` said `surface: 'http'` on all 727 of its rows across two days,
   * because this transport resolves the principal itself rather than through
   * `authenticateReader`, which is where CVL-174's write lives. The agent
   * surface — the one the manifest advertises and every `changes:write`
   * credential will use — was the unaudited one.
   *
   * The WRITE is not copied here. `recordDecision` and `refusedCredential` are
   * the HTTP door's own, exported from `lib/auth`, so the digest rule, the
   * duration, the never-throw guarantee and CVL-222's who-may-write-a-row gate
   * have one implementation between the two doors. What this file supplies is
   * the two things only it knows: that the surface is `mcp`, and the operation
   * name — `tools/call cvl_kpi`, the same string `api_receipts` already
   * records, which is what proved the name was available at this layer.
   *
   * EXACTLY ONE ROW PER REQUEST, enforced by construction rather than by
   * reading the control flow. A request is one trip through this door and one
   * decision about it, and the paths below are several: refused at the door,
   * refused at the tool for scope, or allowed. A `done` flag is five lines and
   * removes both the double row and the zero row as possibilities — and the
   * zero row is the failure this whole ticket is.
   */
  const started = Date.now();
  // CVL-859 (Ask Lead R4): a tool name is kept only in the shape a real one has; anything else is one fixed string, so
  // no caller writes their own text into api_audit or the permanent rollup key. `let`: cvl_call_read retargets it (R3).
  // CVL-860: the same for the method itself: one this door does not know is '(unknown method)'.
  const askedName = (rpc.params as { name?: unknown } | undefined)?.name;
  let auditOperation =
    method === 'tools/call' && typeof askedName === 'string'
      ? `tools/call ${TOOL_NAME_SHAPE.test(askedName) ? askedName : '(invalid name)'}`
      : KNOWN_METHODS.has(method) ? method : '(unknown method)';
  let recorded = false;
  const audit: AuditDecision = Object.assign(async (
    credential: string | null,
    workspaceId: string | null,
    status: number,
    scope: string | null,
    outcome: McpOutcome | null = null,
  ): Promise<string | null> => {
    if (recorded || credential === null) return null;
    recorded = true;
    const ctx: DecisionContext = {
      surface: 'mcp',
      operation: auditOperation,
      scope,
      // The arguments of an MCP tool are a customer's paths, campaigns and — for
      // `cvl_check_claim` — a whole sentence. CVL-174's rule is unchanged: the
      // digest, never the values, and it is the same function the HTTP door
      // uses so neither door can be the one that stores a value.
      argsDigest: digestToolArgs(rpc.params),
      startedAt: started,
      consumer: consumerOf(req, true),
    };
    return recordDecision(ctx, credential, workspaceId, status, outcome);
  }, {
    // CVL-859: complete this request's decision row once its tool has run; run_ms on this request's own clock.
    finish: (rowId: string | null, f: Omit<ApiAuditFinish, 'runMs'>) => finishDecision(rowId, { ...f, runMs: Date.now() - started }),
    // CVL-859 (Ask Lead R3): a call made through cvl_call_read is the inner tool's call, and its row says so.
    as: (tool: string) => { auditOperation = `tools/call ${tool}`; },
  });

  // AUDIENCE BEFORE CREDENTIAL. A client asserting it is talking to a
  // different resource is refused before we look at what it presented, so a
  // valid credential aimed at the wrong server never produces a 200 that
  // looked like it worked. `?resource=` is where an RFC 8707-aware client
  // carries the URI it minted for; today it is the only place an audience can
  // come from, because the capability probe found no authorization server to
  // mint an `aud` claim. When one exists, its claim lands on this same check.
  const audience = validateResource(url.searchParams.get('resource'), scopedWorkspaceId, url);
  if (!audience.ok) {
    await door({ kind: 'refused', code: 'resource_mismatch' });
    return httpRefusal(
      audience.status,
      { error: audience.error, code: audience.code },
      audience.challenge,
    );
  }

  // NO `Authorization` HEADER, NO RESOLUTION. Refused here, before a
  // credential is looked at, and this ordering is the whole content of the
  // exemption this route carries in `68-csrf-coverage`'s list.
  //
  // A browser is the thing that turn up with cookies and no `Authorization`
  // header, and it cannot be made to send one cross-origin without a CORS
  // preflight the other side has to consent to. So refusing first means no
  // cookie is ever read on this door: not to authenticate, not to decide a
  // workspace, not to produce a distinguishable status. The claim "this route
  // makes no cookie decision" is then a property of the ordering rather than a
  // sentence in a comment.
  //
  // A critic found the earlier version, which refused the session KIND after
  // resolution: `resolvePrincipal`'s own cross-tenant check ran first, so a
  // cookie for another workspace got a 403 `workspace_mismatch` and a cookie
  // for this one got a 401 — three different answers decided by a cookie, on a
  // route whose exemption said it decided nothing by cookie.
  //
  // It also stops four DB round trips per refusal for a caller that has not
  // yet spent quota and never will.
  //
  // `authorizationPresented`, NOT `headers.has`. A second critic found that
  // one: `Headers.has('authorization')` is true for an empty or whitespace-only
  // value, and `resolvePrincipal` treats that same value as no credential at
  // all — so the gate and the resolver disagreed on exactly one input class,
  // and that class fell straight through to the session. `Authorization: ` with
  // a cookie beside it reproduced all three cookie-decided answers this gate
  // was added to eliminate. The repo already had the predicate that answers
  // this question (`auth.ts`); using it is what makes the two sides agree by
  // construction rather than by two people writing the same rule twice.
  if (!authorizationPresented(req)) {
    // S2 / P3 — CONNECTING NEEDS NO ACCOUNT; USING A TOOL DOES. `initialize`
    // and the list calls answer without a token, so a client can show what
    // this server does before anyone signs in. Anything else is a real HTTP
    // 401 with the RFC 9728 pointer — the signal a client turns into "Connect".
    if (isNotification) return new Response(null, { status: 202 });
    // CVL-388 S29 — EXCEPT ON A SITE'S OWN ADDRESS. `/mcp/w/<id>` names a site,
    // which no one can read without signing in, so every no-token call there is
    // the 401 below. A client that got 200 for `initialize` showed "Connected"
    // and never offered sign-in (clean Claude Code, 2026-10-18). The bare /mcp
    // keeps everything in this block.
    if (scopedWorkspaceId !== null) {
      await door({ kind: 'refused', code: 'no_credential' });
      return httpRefusal(
        401,
        { error: 'Sign in to Convertlyft to connect this site: this address needs a sign-in or a token.', code: 'unauthorized' },
        mcpChallenge(url),
      );
    }
    // CVL-481 S1 — the lists and resources/read cost a call each; initialize and ping stay free.
    if (method === 'tools/list' || method === 'prompts/list' || method === 'resources/list' || method === 'resources/read') {
      const rl = rateLimit(`mcp-discovery|${ipOf(req)}`, DISCOVERY_PER_MINUTE);
      if (!rl.ok) {
        return limitRefusal({
          limit: 'address_minute',
          named: `${DISCOVERY_PER_MINUTE} discovery calls a minute from one address without an account`,
          max: DISCOVERY_PER_MINUTE,
          retryAfter: rl.retryAfter,
        });
      }
    }
    if (method === 'initialize' || method === 'ping' || method === 'tools/list' || method === 'prompts/list') {
      // CVL-859: served with no token, counted (never a row): connecting before anyone signs in is adoption too.
      if (method === 'initialize' || method === 'tools/list') await door({ kind: 'served', reason: method === 'initialize' ? 'anon_initialize' : 'anon_tools_list' });
      return dispatch(method, rpc.params, id, null as never, scopedWorkspaceId, NO_AUDIT, null as never, url, surface);
    }
    // S14 / D4 — the public skills are ours and hold no workspace data.
    if (method === 'resources/list') return rpcResult(id, { resources: listSkillResources() });
    if (method === 'resources/read') return readSkill(id, rpc.params);
    // S5 / D6 — the four public tools answer with no token, under their own
    // per-address limits (public-door.ts). Every other tool keeps the 401.
    if (method === 'tools/call' && isPublicToolCall(rpc.params)) {
      await door({ kind: 'served', reason: 'anon_public_tool', tool: String((rpc.params as { name?: unknown }).name) });
      return publicCallWithoutToken(req, rpc.params, id, ipOf(req));
    }
    await door({ kind: 'refused', code: 'no_credential' });
    return httpRefusal(
      401,
      {
        error:
          'Sign in to Convertlyft to use this. Your AI app should open a Convertlyft sign-in page when you connect; a script can send a personal access token from https://convertlyft.example/app/#/developer as "Authorization: Bearer <token>".',
        code: 'unauthorized',
      },
      mcpChallenge(url),
    );
  }

  // Authenticate EVERY call including `initialize`, which is what an MCP
  // client expects: the 401 with its RFC 9728 pointer is how a client that has
  // never been configured learns where to go. `lib/mcp-client.ts` measured
  // exactly this against Meta's live server.
  //
  // No scope is demanded at the door. Each tool demands its own below, from
  // the principal resolved once here.
  // CVL-770 S24: a press token's one call is checked and spent at the choke point, over the arguments as received.
  const pressCall = method === 'tools/call'
    ? { press: { tool: (rpc.params as { name?: unknown } | undefined)?.name, args: (rpc.params as { arguments?: unknown } | undefined)?.arguments } }
    : {};
  const resolved = await resolvePrincipal(req, urlWithWorkspace(url, scopedWorkspaceId), NO_SCOPE_REQUIRED, pressCall);
  if (!resolved.ok) {
    // THE REFUSED CALL IS THE INTERESTING ROW, and on this door more so than on
    // the other one: an allowed agent read leaves a receipt a customer can see,
    // a refused one leaves nothing anywhere else. `workspace_id` is null because
    // the refusal came before one resolved.
    // CVL-859: a refusal naming no real token has no row to write; it is counted instead (bounded, mcp_door_daily).
    if (refusedCredential(req, url, resolved.code) === null) await door({ kind: 'refused', code: resolved.code });
    await audit(refusedCredential(req, url, resolved.code), null, resolved.status, null);
    return httpRefusal(
      resolved.status,
      { error: resolved.error, code: resolved.code },
      resolved.challenge,
    );
  }

  // AND THE HEADER IT TOOK MUST HAVE HELD A PAT.
  //
  // The gate above stops the cookie. This one stops the other kind
  // `resolvePrincipal` can return: an `sk_` workspace key, the legacy
  // full-tenant reader, which `readerKeyFromRequest` accepts in
  // `?workspace_key=` AND in the Authorization header where it looks like a
  // bearer. A credential in a URL lands in access logs, `Referer` headers and
  // history; our own RFC 9728 document says
  // `bearer_methods_supported: ["header"]`, and a door that accepted a URL
  // credential would make that document a claim rather than a fact. The
  // design's endpoint table says "OAuth token or PAT" for both MCP endpoints
  // and never lists `sk_`.
  //
  // The design record's reason for a separate host is that "an ambient
  // dashboard session cannot authorize an agent call". On
  // `mcp.convertlyft.example` that is structural — both cookies are host-only. On
  // the apex `/api/mcp`, which exists because it is how localhost works, it is
  // not, and `cvl_session` is `SameSite=None`. These two gates make it true on
  // every host instead of a property of which hostname the caller used.
  //
  // This one refuses AFTER resolution on purpose: a caller that presented a
  // header credential is told it is real and wrong for this door, which is
  // actionable. A caller that presented none is told so without a DB read.
  //
  // `!== 'pat'` fails CLOSED against a kind that does not exist yet: when
  // OAuth lands (its own ticket — the capability probe found no authorization
  // server) this list is widened deliberately rather than having already
  // admitted it.
  if (resolved.principal.kind !== 'pat') {
    await door({ kind: 'refused', code: 'credential_kind_not_accepted' });
    return httpRefusal(
      401,
      {
        error:
          'the MCP endpoint takes an api token in the Authorization header — a workspace secret key is not a credential for this door',
        code: 'credential_kind_not_accepted',
      },
      mcpChallenge(url),
    );
  }

  // One call, one quota spend, whatever the method. `initialize` and
  // `tools/list` cost a call because a retry loop hammering either of them is
  // exactly the traffic this counter exists to bound.
  const breach = await enforceQuota(resolved.credential, resolved.workspaceId, ipOf(req));
  if (breach) {
    return Response.json(
      { error: breach.error, code: 'quota_exceeded', reason: breach.reason, bucket: breach.bucket, limit: breach.limit, retry_after_seconds: breach.retryAfter },
      { status: 429, headers: { 'retry-after': String(breach.retryAfter) } },
    );
  }

  // Every method that is not a tool call still made one decision — this door
  // authenticates `initialize` and `tools/list` too, deliberately, because the
  // 401 is how an unconfigured client learns where to go. `callTool` overrides
  // this with the tool's own scopes and status; the `done` flag is what makes
  // "first writer wins" true rather than hoped for.
  if (method !== 'tools/call') {
    await audit(resolved.credential, resolved.workspaceId, 200, null);
  }

  // S5 — a signed-in caller may use the public tools too: same answer, its own
  // quota already spent above. Backlog #93: its new scans count per WORKSPACE,
  // not per address — every person on one AI app arrives from that app's few
  // egress addresses, so a per-address count was one shared five a day.
  if (method === 'tools/call' && !isNotification && isPublicToolCall(rpc.params)) {
    await audit(resolved.credential, resolved.workspaceId, 200, null);
    // CVL-723: the credential rides along, so the tool can tell an Ask step's scan and keep it to its site.
    return answerPublic(req, rpc.params, id, ipOf(req), (await getDb()).rawDriver() as never, undefined, { scanKey: `ws:${resolved.workspaceId}`, relayIp: ipOf(req), credential: resolved.credential });
  }

  if (isNotification) {
    // 202 with no body. The client is not waiting for an answer and JSON-RPC
    // says a notification has none.
    return new Response(null, { status: 202 });
  }

  // The door resolved with no scope, so the creator's seat was never weighed
  // against a WRITE scope. A write tool re-resolves with its own scopes in
  // `callTool` — the same call the HTTP door makes — so both doors decide
  // rights in one place.
  // CVL-770 S24: a press token was checked, spent and its seat right checked at the choke point for this one call;
  // resolving it again would only find it spent. Its recheck is that result.
  const recheck: Recheck = resolved.press
    ? async () => resolved
    : (scopes) => resolvePrincipal(req, urlWithWorkspace(url, scopedWorkspaceId), scopes);
  return dispatch(method, rpc.params, id, resolved, scopedWorkspaceId, audit, recheck, url, surface);
}

/** One row per request; see the closure that builds it in `handleMcp`. Returns the row's id (null: none written). */
type AuditDecision = ((
  credential: string | null,
  workspaceId: string | null,
  status: number,
  scope: string | null,
  outcome?: McpOutcome | null,
) => Promise<string | null>) & {
  finish: (rowId: string | null, f: Omit<ApiAuditFinish, 'runMs'>) => Promise<void>;
  as: (tool: string) => void;
};

/** The shape every tool name has; a caller's name outside it is audited as '(invalid name)'. */
const TOOL_NAME_SHAPE = /^[a-z][a-z0-9_]{1,79}$/;

/** CVL-860: the methods `dispatch` answers, and the client notifications MCP defines; any other is audited as '(unknown method)'. */
const KNOWN_METHODS: ReadonlySet<string> = new Set([
  'initialize', 'ping', 'tools/list', 'tools/call', 'resources/list', 'resources/read', 'prompts/list', 'prompts/get',
  'notifications/initialized', 'notifications/cancelled', 'notifications/progress', 'notifications/roots/list_changed',
  // MCP defines; dispatch answers -32601 (review of #2436 R1: the rest of the 2025-06-18 ClientRequest list, so the usage
  // view still shows what agents ask for; fixed spec names, never caller text).
  'resources/templates/list', 'resources/subscribe', 'resources/unsubscribe', 'completion/complete', 'logging/setLevel',
]);

/** The no-token path writes no row (no identity to attribute one to). */
const NO_AUDIT: AuditDecision = Object.assign(async () => null, { finish: async () => {}, as: () => {} });

/** CVL-859: count a call that names no real credential (bounded daily counters, flushed in the request, never throws). */
const door = (call: DoorCall) => countDoorCall(async () => (await getDb()).rawDriver(), call);

type Recheck = (scopes: readonly ApiScope[]) => Promise<PrincipalResult>;

async function dispatch(
  method: string,
  params: unknown,
  id: JsonRpcId,
  resolved: ResolvedPrincipal,
  scopedWorkspaceId: string | null,
  audit: AuditDecision,
  recheck: Recheck,
  url: URL,
  surface: Surface,
): Promise<Response> {
  switch (method) {
    case 'initialize': {
      // CVL-859: the client a signed-in caller names, kept on its token (last seen, unverified; changed only).
      if (resolved) await noteMcpClient((await getDb()).rawDriver(), resolved.credential, (params as { clientInfo?: unknown } | undefined)?.clientInfo);
      const asked = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      // CVL-335: the only fallback a client can ever accept is one at or
      // below what it asked for — answering an unknown ask with a FUTURE
      // revision is a refusal with extra steps. SUPPORTED_REVISIONS is
      // newest-first and ISO dates sort lexicographically, so the first
      // entry <= the ask is the newest mutual revision. Only when nothing
      // sits at or below the ask (or the ask is not a string) may the
      // answer be above it: SPEC_REVISION, and the client decides.
      const version =
        typeof asked === 'string' && SUPPORTED_REVISIONS.includes(asked)
          ? asked
          : (SUPPORTED_REVISIONS.find((r) => typeof asked === 'string' && r <= asked) ??
            SPEC_REVISION);
      return rpcResult(id, {
        protocolVersion: version,
        // CVL-188 added `resources` and `prompts`, and they are declared here
        // because they are now served. The rule this replaces still holds and
        // is the reason the three are listed one by one rather than as a
        // blanket object: a capability advertisement is a promise a client
        // acts on, so it is added in the same commit as the thing it names.
        //
        // `subscribe: false` is the honest half. Both resources are derived
        // from the workspace row on every read; nothing here can push a
        // change notification, so claiming subscription support would strand
        // a client waiting for an update that has no producer.
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }

    case 'ping':
      return rpcResult(id, {});

    case 'tools/list':
      return rpcResult(id, {
        // S10 / D14 — the core set unless the connection URL asks for more.
        // No token (S2: listing needs no account) shows the whole surface; a
        // credential's list leaves out writes it can never run (backlog item 87).
        tools: listedTools(scopedWorkspaceId, surface, resolved ? resolved.scopes : null).map((tool) => ({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          // CVL-183 — `fields` is advertised on every tool from HERE rather
          // than typed into nine schemas. The transport is what implements it,
          // so the transport is what declares it; nine copies would be nine
          // chances for one tool to be missing it and for a model to never
          // learn it could have asked for less.
          inputSchema: publishedInputSchema(withFieldsArgument(tool.inputSchema)),
          annotations: annotationsOf(tool),
          ...metaFor(tool, resolved ? resolved.scopes : null),
          // Agent Surface S1 — what `structuredContent` carries on success.
          outputSchema: publishedOutputSchema(tool),
        })),
      });

    case 'tools/call':
      return callTool(params, id, resolved, scopedWorkspaceId, audit, recheck, url, surface);

    // CVL-188 — the builder surface. A resource is not a tool result: it has
    // no `isError` channel, so a refusal here can only be a JSON-RPC error,
    // which client libraries surface to the CODE rather than to the model.
    // That is a real loss compared with the tool path and it is why the
    // messages below name the fix in full — it is the only chance they get.
    // S14: the skills are listed for every credential; the workspace's own
    // documents only for one holding the builder scope.
    case 'resources/list':
      return rpcResult(id, {
        resources: [...(missingScope(resolved) ? [] : listBuilderResources(resolved.workspaceId)), ...listSkillResources()],
      });

    case 'resources/read': {
      const uri = (params as { uri?: unknown } | undefined)?.uri;
      if (typeof uri !== 'string') {
        return rpcError(id, INVALID_PARAMS, 'resources/read needs a resource `uri`');
      }
      if (uri.startsWith(SKILL_URI_PREFIX)) return readSkill(id, params);
      // CVL-388 S9: one to-do, on the board's own read scope rather than the builder's.
      const todo = uri.startsWith(TODO_URI_PREFIX);
      if (todo && !holdsScope(resolved.scopes, TODO_RESOURCE_SCOPE)) return scopeRefusal(id, resolved, TODO_RESOURCE_SCOPE);
      if (!todo && missingScope(resolved)) return scopeRefusal(id, resolved);
      try {
        return rpcResult(id, { contents: [todo ? await readTodoResource(resolved.workspaceId, uri) : await readBuilderResource(resolved.workspaceId, uri)] });
      } catch (error) {
        if (error instanceof ResourceFailure) {
          return rpcError(id, RESOURCE_NOT_FOUND, error.message);
        }
        console.error('[cvl-mcp] resources/read threw:', error);
        return rpcError(id, INTERNAL_ERROR, 'reading that resource failed — this is a fault on our side, not yours');
      }
    }

    // Prompts carry no workspace data and demand no scope: the text is ours,
    // the same for every credential, and the workspace id inside it is one the
    // caller's own credential already resolved to. A scope gate here would
    // refuse an agent the instructions for fixing the very refusal it is
    // reading.
    case 'prompts/list':
      return rpcResult(id, {
        prompts: [...PROMPTS, ...SKILL_PROMPTS].map((p) => ({
          name: p.name,
          title: p.title,
          description: p.description,
          arguments: p.arguments,
        })),
      });

    case 'prompts/get': {
      const asked = params as { name?: unknown; arguments?: unknown } | undefined;
      if (typeof asked?.name !== 'string') {
        return rpcError(id, INVALID_PARAMS, 'prompts/get needs a prompt `name`');
      }
      const prompt = findPrompt(asked.name) ?? findSkillPrompt(asked.name);
      if (!prompt) {
        return rpcError(id, INVALID_PARAMS, `no prompt named ${asked.name}`);
      }
      const args =
        typeof asked.arguments === 'object' && asked.arguments !== null && !Array.isArray(asked.arguments)
          ? (asked.arguments as Record<string, unknown>)
          : {};
      return rpcResult(id, {
        description: prompt.description,
        messages: [
          {
            role: 'user',
            content: { type: 'text', text: prompt.render(resolved.workspaceId, args) },
          },
        ],
      });
    }

    default:
      return rpcError(id, METHOD_NOT_FOUND, `this server does not implement ${method}`);
  }
}

/**
 * The tool's arguments as the digest input, using the HTTP door's own
 * `digestArgs` rather than a second hashing scheme.
 *
 * Values are stringified only to be fed into the one-way digest; nothing here
 * is stored. Nested objects are `JSON.stringify`d so two different argument
 * sets cannot collide into one digest just because they share top-level keys.
 */
function digestToolArgs(params: unknown): string | null {
  const asked = params as { arguments?: unknown } | undefined;
  const args = asked?.arguments;
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null;
  const pairs = Object.entries(args as Record<string, unknown>).map(
    ([k, v]): [string, string] => [k, typeof v === 'string' ? v : JSON.stringify(v) ?? ''],
  );
  return digestArgs(pairs);
}

/** S14 — one public skill file, or the spec's not-found code naming where the skills are. */
function readSkill(id: JsonRpcId, params: unknown): Response {
  const uri = (params as { uri?: unknown } | undefined)?.uri;
  if (typeof uri !== 'string') return rpcError(id, INVALID_PARAMS, 'resources/read needs a resource `uri`');
  const content = readSkillResource(uri);
  if (content === null) {
    return rpcError(id, RESOURCE_NOT_FOUND, `this server serves no resource at ${uri} — resources/list names every convertlyft://skills/ file`);
  }
  return rpcResult(id, { contents: [content] });
}

function missingScope(resolved: ResolvedPrincipal): boolean {
  return !resolved.scopes.includes(BUILDER_SCOPE);
}

function scopeRefusal(id: JsonRpcId, resolved: ResolvedPrincipal, scope: ApiScope = BUILDER_SCOPE): Response {
  return rpcError(
    id,
    INVALID_REQUEST,
    `this credential is missing the ${scope} scope. It holds: ${resolved.scopes.join(', ') || 'nothing'}. Mint a token with it at https://convertlyft.example/app/#/developer, or call cvl_whoami to see what this one can do.`,
  );
}

async function callTool(
  params: unknown,
  id: JsonRpcId,
  resolved: ResolvedPrincipal,
  scopedWorkspaceId: string | null,
  audit: AuditDecision,
  recheck: Recheck,
  url: URL,
  surface: Surface,
): Promise<Response> {
  const asked = params as { name?: unknown; arguments?: unknown } | undefined;
  if (typeof asked?.name !== 'string') {
    return rpcError(id, INVALID_PARAMS, 'tools/call needs a tool `name`');
  }
  // CVL-770 S24 (S2b): a press token's one call may name a press-only tool (press-tools.ts); nobody else can.
  const tool = pressOnlyTool(asked.name, resolved.press) ?? findTool(asked.name, scopedWorkspaceId) ?? helperTool(asked.name, scopedWorkspaceId, surface, resolved.scopes);
  if (!tool) {
    // A protocol error, not a tool error: a client holding a stale tool list
    // needs to re-list. -32602 (invalid params) is what the spec names for an
    // unknown tool (S1 / P10); -32601 meant "no such method" and misled.
    // Backlog item 106: with the closest names this credential can use.
    const names = [...visibleTools(scopedWorkspaceId), ...surfaceTools([], surface)].filter(listableWith(resolved.scopes)).map((t) => t.name);
    const near = didYouMean(asked.name, names);
    const hint = near.length ? ` Did you mean ${near.join(' or ')}?` : ' cvl_search_tools finds the right name.';
    await audit(resolved.credential, resolved.workspaceId, 400, null, 'unknown_tool');
    return rpcError(id, INVALID_PARAMS, `no tool named ${asked.name}.${hint}`, 200, { code: 'unknown_tool', did_you_mean: near });
  }

  // S10 / D14 — a read-only connection lists no write, and refuses one called
  // by name too, before any scope, draft or seat check: unlisted alone would
  // be decoration.
  if (surface.readOnly && isWriteTool(tool)) {
    await audit(resolved.credential, resolved.workspaceId, 403, tool.scopes.join(' '), 'scope');
    const text = `${tool.name} changes something or spends, and this connection is read-only (read_only=true in its URL). Nothing was done. Connect without read_only to use it.`;
    return rpcResult(id, toolError('read_only_connection', text));
  }

  // Scope refusals are TOOL errors, not protocol errors, and that is the whole
  // point of them. A JSON-RPC error is eaten by the client library; an
  // `isError` result reaches the model, which is the only party that can act
  // on "mint a token with sessions:read". The design record calls error text
  // prompt-engineering surface for exactly this reason.
  const missing = tool.scopes.filter((scope) => !holdsScope(resolved.scopes, scope));
  if (missing.length > 0) {
    // CVL-325. THE AUTHORIZATION DECISION FOR A TOOL CALL IS MADE HERE, not at
    // the door — the door demands no scope so each tool can demand its own —
    // so this is where the row for a refused one belongs. `403` is the status,
    // not the `200` this refusal travels home in: a scope refusal is a TOOL
    // error by design so the model can act on it, and auditing the HTTP frame
    // instead of the decision would record every refusal as an allow.
    await audit(resolved.credential, resolved.workspaceId, 403, tool.scopes.join(' '), 'scope');
    // CVL-185. The prose stays — a model reads it — and the same refusal now
    // carries the fields a client branches on. `code` is `PrincipalErrorCode`'s
    // `missing_scope`, the vocabulary the HTTP door already publishes
    // (`distribution.ts:63`), not a second set invented for this door.
    // Backlog item 86: a TOOL error naming the scope, never an HTTP 403 with a
    // step-up challenge — a client that sees `WWW-Authenticate` on a tool call
    // re-runs sign-in and drops the connection, for a call the model could have
    // explained to the person in one sentence.
    // CVL-388 S29: a connected app is told to connect again with the box
    // ticked; only a personal access token is told to mint one.
    const connectedApp = resolved.principal.kind === 'pat' && isConnectedAppToken(resolved.principal.name);
    const remedy = missingScopeRemedy(missing, { connectedApp });
    const text = `${tool.name} needs the ${missing.join(' and the ')} permission, which this connection does not have. It holds: ${resolved.scopes.join(', ') || 'nothing'}. ${remedy}`;
    return rpcResult(
      id,
      toolError('insufficient_scope', text, {
        // What the TOOL requires, not only what is absent: a model that knows
        // one missing scope still has to guess the rest of the set.
        missing_scope: missing,
        required_scope: [...tool.scopes],
        granted_scopes: [...resolved.scopes],
        remedy,
      }),
    );
  }

  // A token can never do more than the seat that minted it can do RIGHT NOW
  // (`principal.ts`, TEAM-INVITES Q29). Holding `proposals:write` is not
  // enough once the member's `tasks` right is unticked.
  if (tool.scopes.some((scope) => isWriteScope(scope))) {
    const seat = await recheck(tool.scopes);
    if (!seat.ok) {
      await audit(resolved.credential, resolved.workspaceId, seat.status, tool.scopes.join(' '), 'scope');
      return rpcResult(id, toolError(String(seat.code), seat.error, { required_scope: [...tool.scopes] }));
    }
  }

  const asSent =
    typeof asked.arguments === 'object' && asked.arguments !== null && !Array.isArray(asked.arguments)
      ? (asked.arguments as Record<string, unknown>)
      : {};
  // CVL-758 (owner Q107): Ask's own step credential reads the site's days. An archived tool (ARCHIVED_TOOLS) widens a
  // date alone to a whole UTC day (checkArguments below), so for Ask its from/to become that day's start and end in the
  // site's zone first; a bridged tool is handed the zone itself (catalogue-bridge.ts). Every other credential: as sent.
  const given = resolved.askStep && ARCHIVED_TOOLS.some((t) => t.name === tool.name)
    ? zonedDayArgs(asSent, await doorZone((await getDb()).rawDriver() as never, resolved.workspaceId, true))
    : asSent;

  // S1 / A5 — every call against the tool's own inputSchema, before it runs.
  // A tool error, so the model reads it and fixes the call.
  const checked = checkArguments(tool.inputSchema as never, given);
  if (!checked.ok) {
    await audit(resolved.credential, resolved.workspaceId, 400, tool.scopes.join(' '), 'invalid_arguments');
    const text = `These arguments do not fit ${tool.name}: ${checked.problems.join('; ')}.`;
    return rpcResult(id, toolError('invalid_arguments', text, { problems: checked.problems }));
  }
  const args = checked.args;

  // S10 / D14 — cvl_call_read runs a READ tool by re-entering this function
  // with the inner name, so scope, seat, class gate and argument checks are
  // the direct call's own. Writes and spends never get this far.
  if (tool.name === CALL_READ) {
    const target = runnerTarget(args, (name) => findTool(name, scopedWorkspaceId), visibleTools(scopedWorkspaceId).filter(listableWith(resolved.scopes)).map((t) => t.name));
    if (!target.ok) {
      await audit(resolved.credential, resolved.workspaceId, target.code === 'not_a_read_tool' ? 403 : 400, null, target.code === 'not_a_read_tool' ? 'scope' : 'invalid_arguments');
      return rpcResult(id, toolError(target.code, target.message));
    }
    audit.as(target.name);
    return callTool({ name: target.name, arguments: target.arguments }, id, resolved, scopedWorkspaceId, audit, recheck, url, surface);
  }

  // ONE GATE, THE SAME AS dispatch.ts (Agent Surface S0, #442 A1). A bridged
  // write or spend drafts a proposal unless the token holds the tool's opt-in
  // scope; before this, the bridge dropped `class` and a write ran on scope
  // alone. Archived tools carry no class and keep their own handlers.
  if (tool.class && needsApproval(tool.class)) {
    const optedIn = tool.executesWithScope !== undefined && resolved.scopes.includes(tool.executesWithScope);
    if (!optedIn) {
      await audit(resolved.credential, resolved.workspaceId, 403, tool.scopes.join(' '), 'not_executed');
      const draftId = await draftFromToolCall((await getDb()).rawDriver() as never, resolved.workspaceId, tool, args);
      const message = draftId ? draftedSentence(draftId) : NOT_EXECUTED_SENTENCE;
      return rpcResult(id, toolError(draftId ? 'drafted' : 'not_executed', message, { status: draftId ? 'drafted' : 'not_executed', ...(draftId ? { proposal_id: draftId } : {}) }));
    }
  }

  // Allowed, and recorded BEFORE the tool runs rather than after it. The row is
  // about the authorization decision, which is already made and does not change
  // if the tool then throws — and a tool that throws is precisely the call an
  // operator most wants to find in the trail. `duration_ms` still measures the
  // caller's wait up to this point, the same as the HTTP door's.
  const rowId = await audit(resolved.credential, resolved.workspaceId, 200, tool.scopes.join(' '));
  // CVL-859: what the call came to, set on each way out and written in the finally. Never 'ok' unless it answered.
  const came: { outcome: McpOutcome; tokens: number | null } = { outcome: 'failed', tokens: null };

  try {
    // Pricing v2 (Q9): no credit figure leaves the door (scrubCredits).
    const { rest: payload, image } = liftImage(scrubCredits(await tool.run({ ...resolved, scopedWorkspaceId }, args)));

    // CVL-183, revised by backlog items 3 and 19. Hints attach FIRST, so `next`
    // is a key `fields` can keep or drop like any other. Field selection is the
    // caller's narrowing and runs next. The size count and the ceiling come
    // LAST, on the exact object that goes on the wire — after the projection,
    // so a caller that narrowed is judged on what it asked for.
    const hinted = withHints(payload, await nextHints(tool.name, payload, scopedWorkspaceId, { args, workspaceId: resolved.workspaceId }));
    // CVL-399 item 1: a gated tool's answer names the skill to read first (appended; hints.ts SKILL_GATES).
    const gate = skillGate(tool.name);
    const full = gate && typeof hinted === 'object' && hinted !== null && !Array.isArray(hinted) ? { ...hinted, skill: gate } : hinted;
    const selected = selectFields(full, args.fields, tool.keepFields);
    if (!selected.ok) { came.outcome = 'bad_fields'; return rpcResult(id, shapingRefusal(selected)); }
    // Backlog 83: every read with a figure leaves a receipt, over the narrowed answer.
    const value = await attachReceipt((await getDb()).rawDriver() as never, tool, resolved, args, selected.value);

    const budgeted = withinBudget(tool, withUntrustedNote(value, untrusted(tool)));
    if (!budgeted.ok) { came.outcome = 'too_large'; return rpcResult(id, shapingRefusal(budgeted)); }
    came.outcome = 'ok';
    came.tokens = budgeted.tokens ?? null;
    // S11 (D31): the answer's size goes to cvl_usage, not into the answer.
    await recordToolUsage((await getDb()).rawDriver() as never, resolved.workspaceId, tool.name, budgeted.tokens ?? 0);
    return rpcResult(id, untrusted(tool) ? { ...textContent(budgeted.value, image), _meta: UNTRUSTED_META } : textContent(budgeted.value, image));
  } catch (error) {
    came.outcome = 'refused';
    if (error instanceof ToolFailure) {
      // A refusal a model can act on: the prose it reads, plus whatever
      // structured detail the tool could build — the corrected call, when
      // there is one that would actually work.
      if (error.detail.code === 'busy') came.outcome = 'busy';
      return rpcResult(id, failureResult(error));
    }
    // CVL-582 S17c (review #1836 r2): a window over a month this site archived (ArchivedWindow, from any read) is the
    // caller's window to change: said in its own words with the months, never "a fault on our side", never to Sentry.
    const archived = error as { code?: string; message?: string; months?: string[] } | null;
    if (archived?.code === 'archived') {
      return rpcResult(id, failureResult(new ToolFailure(String(archived.message), { code: 'archived', months: archived.months ?? [] })));
    }
    // CVL-524 then CVL-522: a window too big for the time there is, or the database busy now; never a fault of ours.
    const tooBig = windowTimeoutRefusal('mcp', tool, args, error) ?? busyRefusal('mcp', tool, error);
    if (tooBig) {
      came.outcome = tooBig.detail.code === 'busy' ? 'busy' : 'timeout';
      return rpcResult(id, failureResult(tooBig));
    }
    came.outcome = 'failed';
    // An unexpected throw is OURS, and the caller gets told that rather than a
    // stack: the message it would carry is a detail of our database, and an
    // agent cannot act on it either way.
    console.error(`[cvl-mcp] ${tool.name} threw:`, error);
    await captureAndSend('mcp', error, { signal: 'mcp.tool_threw', tool: tool.name }); // CVL-388 S0b-1 (QA-008)
    return rpcError(id, INTERNAL_ERROR, `${tool.name} failed — this is a fault on our side, not yours`);
  } finally {
    await audit.finish(rowId, { outcome: came.outcome, answerTokens: came.tokens, fieldsUsed: args.fields !== undefined });
  }
}

/** S10 / D14 — what `tools/list` shows on this connection, the two helpers last. */
/** A listed tool's `_meta`: untrusted content, the start set (CVL-466), and whether this credential can run it. */
function metaFor(tool: McpTool, scopes: readonly string[] | null): { _meta?: Record<string, unknown> } {
  const meta = { ...(untrusted(tool) ? UNTRUSTED_META : {}), ...alwaysLoadMeta(tool), ...usabilityMeta(tool, scopes) };
  return Object.keys(meta).length ? { _meta: meta } : {};
}

/** Backlog item 87: a write this credential's scopes can never run is neither listed nor
 *  searchable. Called by name it still answers, with a tool error naming the scope. */
function listedTools(scopedWorkspaceId: string | null, surface: Surface, scopes: readonly string[] | null): McpTool[] {
  const reachable = scopes === null ? visibleTools(scopedWorkspaceId) : visibleTools(scopedWorkspaceId).filter(listableWith(scopes));
  return [...reachable.filter((tool) => isListed(tool, surface)), ...surfaceTools(reachable, surface)];
}

function helperTool(name: string, scopedWorkspaceId: string | null, surface: Surface, scopes: readonly string[]): McpTool | undefined {
  return surfaceTools(visibleTools(scopedWorkspaceId).filter(listableWith(scopes)), surface).find((tool) => tool.name === name);
}

/**
 * The workspace-scoped endpoint names its workspace in the PATH; the resolver
 * refuses a cross-tenant credential by reading `?workspace_id=`. Rather than
 * add a second cross-tenant check with a second refusal code — the exact
 * duplication the review rules fail — the path segment is handed to the
 * resolver in the vocabulary it already speaks, and the existing
 * `workspace_mismatch` 403 answers it.
 *
 * A caller that sends BOTH and disagrees with itself is refused by the same
 * check: the path wins, the query is overwritten, and if the credential
 * matches neither it is still a mismatch.
 */
function urlWithWorkspace(url: URL, scopedWorkspaceId: string | null): URL {
  if (scopedWorkspaceId === null) return url;
  const scoped = new URL(url);
  scoped.searchParams.set('workspace_id', scopedWorkspaceId);
  return scoped;
}

/** The demo quota's per-IP bucket needs one. Same header the ingest lanes read. */
function ipOf(req: Request): string {
  // Vercel's own x-real-ip (it overwrites what the client sent); never the forgeable X-Forwarded-For.
  return (req.headers.get('x-real-ip') ?? '').trim();
}

/**
 * MCP is POST-only here. A GET on a Streamable HTTP endpoint is how a client
 * opens the optional server-to-client SSE stream, which this server does not
 * serve — 405 with `Allow` says so in one round trip, which is what Meta's
 * server answers and what `lib/mcp-client.ts` recorded.
 */
export function methodNotAllowed(): Response {
  return versioned(
    Response.json(
      { error: 'the MCP endpoint accepts POST only', code: 'method_not_allowed' },
      { status: 405, headers: { allow: 'POST' } },
    ),
  );
}
