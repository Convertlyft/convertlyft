/**
 * JSON-RPC METHOD DISPATCH, and the tool-call path.
 *
 * Split out of `transport.ts` during the port for the 500-line cap. The seam is
 * the one the archive's code already had: everything before this point is the
 * DOOR (audience, credential, quota, audit), and everything here is the
 * PROTOCOL. The door is where security decisions live; this file makes none.
 */
import { busyRetrySeconds, type PgDriver } from '../../../packages/db/src/driver';
import { scrubCredits } from '../../../packages/db/src/pricing-v2-scrub';
import { doorZone } from '../../../packages/db/src/workspace-timezone';
import type { ResolvedPrincipal } from './principal';
import type { AuditDecision } from './audit';
import { findTool, visibleTools } from './catalogue';
import { attachReceipt } from './receipt';
import { ToolFailure } from './registry';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../../packages/db/src/fix-ledger';
import { draftProposal, type ProposalDriver } from '../../../packages/db/src/proposals';
import { recordToolUsage } from '../../../packages/db/src/usage';
import { captureAndSend, captureSignalThrottled } from '../../../packages/db/src/server-errors';
import { NOT_EXECUTED_SENTENCE, draftedSentence, executesImmediately, needsApproval } from '../../../packages/tools/src/classes';
/**
 * S17 — A GATED TOOL CALL BECOMES A DRAFT, not a dead end.
 *
 * S6 stopped a write or a spend executing here and returned one sentence. That
 * was honest and it was also the end of the road: an agent that found
 * something worth changing had nowhere to put it. The proposal queue is that
 * place — the same queue the room approves from, so a machine-door suggestion
 * and an owner-pressed one land in one inbox and follow one state machine.
 *
 * DRAFTED, NOT QUEUED. The queue is the owner's inbox; filling it from a
 * machine door nobody watched would be the agent deciding what deserves his
 * attention. A draft waits to be sent.
 *
 * The identity is the tool and its arguments, so the same call twice supersedes
 * rather than stacking — `draftProposal` enforces one draft per identity.
 */
/** The most argument JSON a draft will carry. A tool call is named arguments,
 *  not a payload; anything past this is not a fix somebody meant to propose. */
const MAX_DRAFT_ARGS_BYTES = 8_192;

export async function draftFromToolCall(
  db: ProposalDriver,
  workspaceId: string,
  tool: { name: string; title?: string },
  args: Record<string, unknown>,
): Promise<string | null> {
  try {
    const canonical = canonicalJson(args);
    // EACH DISTINCT ARGUMENTS BLOB IS A NEW PERMANENT ROW, because the identity
    // is a hash of it. Without a bound, a caller could fill a workspace's queue
    // with rows carrying up to the body limit of JSON they chose. A draft
    // nobody can read is not worth keeping.
    if (canonical.length > MAX_DRAFT_ARGS_BYTES) return null;
    const identity = `mcp:${tool.name}:${createHash('sha256')
      .update(canonical)
      .digest('hex')
      .slice(0, 16)}`;
    const { id } = await draftProposal(db, {
      workspaceId,
      fixIdentity: identity,
      title: tool.title ?? tool.name,
      // The arguments as given. No interpretation: whoever sends this for
      // approval reads what was actually asked for.
      detail: { tool: tool.name, arguments: args },
      baseline: null,
      revertPlan: null,
      draftedBy: 'agent',
    });
    return id;
  } catch (error) {
    // A queue that will not take the draft must not turn a refusal into a
    // 500 — but it must not be invisible either. A permanently broken drafting
    // path would otherwise degrade silently to the old refusal sentence, which
    // is exactly the kind of quiet failure nobody finds. The two sibling
    // producers log their equivalent catch the same way.
    console.error('[cvl-mcp] could not draft a proposal for', tool.name,
      error instanceof Error ? error.message : String(error));
    return null;
  }
}

import { selectFields, withFieldsArgument, withinBudget } from './response-budget';
import { didYouMean, unknownArguments, unknownArgumentsProblem } from '../../../packages/tools/src/arg-check';
import {
  INTERNAL_ERROR,
  INVALID_PARAMS,
  METHOD_NOT_FOUND,
  SERVER_INFO,
  SPEC_REVISION,
  SUPPORTED_REVISIONS,
  rpcError,
  rpcResult,
  type JsonRpcId,
} from './transport';
import { negotiate, versionInputsFrom } from './negotiate';

export interface DispatchInput {
  method: string;
  params: unknown;
  id: JsonRpcId;
  resolved: ResolvedPrincipal;
  db: PgDriver;
  scopedWorkspaceId: string | null;
  audit: AuditDecision;
  /** The `MCP-Protocol-Version` request header, which the body must agree with. */
  protocolHeader: string | null;
}

/**
 * WHERE A PERSON MINTS A TOKEN, named once.
 *
 * Three sentences on this server told a refused caller to go to "the Connections
 * page". `ApiAccessCard` — the control that mints personal access tokens — is
 * mounted by `DeveloperGrid.jsx` and by nothing else, and has been since the
 * developer console stopped being double-mounted (apps/web/tests/
 * developer-surface.test.ts). A remedy naming a page the control is not on is
 * worse than no remedy: it sends somebody hunting.
 *
 * It lives here rather than in three string literals so the three cannot drift
 * apart again. `capabilities.ts` imports it for the manifest's own sentence, and
 * apps/mcp-server/tests/transport.test.ts fails if any file under `lib/` spells
 * a page name by hand.
 */
export const TOKEN_MINTING_PAGE = 'Developer page';

/** A tool result whose payload the model should read as text. Pretty-printed
 *  deliberately — the consumer is a language model, not a parser, and
 *  `response-budget` counts this same indented form so the cost figure matches
 *  what the caller actually pays. */
function textContent(payload: unknown) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

/** A shaping refusal — over budget, or an unknown `fields` name. An `isError`
 *  tool result rather than a JSON-RPC error, for the same reason scope refusals
 *  are: the model is the party that can send a narrower second call. */
function shapingRefusal(refused: { message: string; detail: Record<string, unknown> }) {
  return {
    isError: true,
    content: [{ type: 'text', text: refused.message }],
    structuredContent: { ...refused.detail, message: refused.message },
  };
}

export async function dispatch(input: DispatchInput): Promise<Response> {
  const { method, params, id, scopedWorkspaceId, protocolHeader } = input;

  // VERSION BEFORE METHOD. A request whose protocol version we do not speak is
  // refused before anything is done about what it asked for — otherwise a
  // client that asked for a revision we cannot honour gets an answer shaped by
  // a different one and no way to notice. `negotiate.ts` carries the citations.
  const agreed = negotiate(versionInputsFrom(params, protocolHeader));
  if (!agreed.ok) {
    const { code, message, status, data } = agreed.refusal;
    return rpcError(id, code, message, status, data);
  }

  switch (method) {
    case 'initialize': {
      // The LEGACY handshake field decides the answer, because that is what an
      // `initialize` negotiates with. An unsupported value never reaches here —
      // `negotiate` refused it above — so the only fallback left is "asked for
      // nothing", and the honest answer to that is our own pinned revision.
      const asked = (params as { protocolVersion?: unknown } | undefined)?.protocolVersion;
      const version = typeof asked === 'string' ? asked : SPEC_REVISION;
      return rpcResult(id, {
        protocolVersion: version,
        // A capability advertisement is a promise a client acts on, so each is
        // added in the same commit as the thing it names. `resources` and
        // `prompts` are NOT declared here because this server serves neither —
        // the archive's builder-resource surface and prompt catalogue did not
        // come across, and claiming them would strand a client calling
        // `resources/list` against a method that answers METHOD_NOT_FOUND.
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      });
    }

    case 'ping':
      return rpcResult(id, {});

    // WHAT THIS SERVER IS, IN ONE CALL.
    //
    //   "`server/discover` lets a client query a server's supported protocol
    //    versions, capabilities, and identity before sending any other
    //    requests. Servers MUST implement it."
    //   — /specification/2026-07-28/server/discover
    //
    // It is a MODERN method on a legacy server, and that is deliberate rather
    // than confused: it costs one case, it is the deterministic probe a
    // dual-era client uses, and answering it is strictly better than making
    // that client guess from a 404. `conformance.ts` still says plainly that
    // the era is legacy — four modern courtesies do not make a modern server.
    //
    // `ttlMs` and `cacheScope` are OMITTED. Both are optional and this server
    // has no caching story; publishing a TTL we do not honour would be the
    // same class of claim the spec revision itself just stopped making.
    case 'server/discover':
      return rpcResult(id, {
        supportedVersions: [...SUPPORTED_REVISIONS],
        capabilities: { tools: { listChanged: false } },
        instructions: discoverInstructions(),
      });

    case 'tools/list':
      return rpcResult(id, {
        // Backlog item 87: a write this credential's scopes can never run is
        // not listed; called by name it still answers, naming the scope. A read
        // stays listed so the agent can learn which scope to ask for.
        tools: visibleTools(scopedWorkspaceId)
          .filter((tool) => executesImmediately(tool.class) || tool.scopes.every((s) => input.resolved.scopes.includes(s)))
          .map((tool) => ({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          // `fields` is advertised on every tool from HERE rather than typed
          // into thirteen schemas. The transport implements it, so the
          // transport declares it.
          inputSchema: { ...withFieldsArgument(tool.inputSchema), additionalProperties: false },
        })),
      });

    case 'tools/call':
      return callTool(input);

    default:
      // 404, NOT 200, AND ONLY ON THIS BRANCH.
      //
      //   "If the server does not implement the requested RPC method, it MUST
      //    respond with `404 Not Found` and a JSON-RPC error with code `-32601`
      //    (`Method not found`)."
      //   — /specification/2026-07-28/basic/transports/streamable-http
      //
      // Scoped to the UNIMPLEMENTED METHOD. An unknown TOOL NAME goes through
      // `callTool` and stays HTTP 200 with the same JSON-RPC code, because
      // `tools/call` IS implemented and the mistake is in the argument — a
      // client holding a stale tool list needs the error to reach its RPC
      // layer, not its HTTP layer.
      return rpcError(id, METHOD_NOT_FOUND, `this server does not implement ${method}`, 404);
  }
}

/**
 * The prose a model gets from `server/discover`.
 *
 * Taken from `llms.txt`'s opening rather than written a second time here: two
 * descriptions of the same server are two things to keep in agreement, and the
 * one nobody reads is the one that goes wrong. Trimmed to the orientation — a
 * discovery result is not the place to paste a tool catalogue that
 * `tools/list` answers properly.
 */
function discoverInstructions(): string {
  return [
    'Convertlyft measures what happens on a website and says what it can and cannot see.',
    'Authenticate every call, including initialize, with a personal access token in the Authorization header.',
    'Call cvl_whoami first when anything is refused: it demands no scope and names exactly what this credential holds and how much budget is left.',
    'Every result carries an evidence class. A rate over zero visits is null, never 0.',
  ].join(' ');
}

async function callTool(input: DispatchInput): Promise<Response> {
  const { params, id, resolved, db, scopedWorkspaceId, audit } = input;
  const asked = params as { name?: unknown; arguments?: unknown } | undefined;

  if (typeof asked?.name !== 'string') {
    return rpcError(id, INVALID_PARAMS, 'tools/call needs a tool `name`');
  }
  const tool = findTool(asked.name, scopedWorkspaceId);
  if (!tool) {
    // METHOD_NOT_FOUND, not a tool error: a name that does not exist is a
    // protocol-level mistake, and a client holding a stale tool list needs to
    // re-list rather than to reason about a refusal.
    // Backlog item 106: with the closest names, when any are close.
    const near = didYouMean(asked.name, visibleTools(scopedWorkspaceId).map((t) => t.name));
    return rpcError(id, METHOD_NOT_FOUND, `no tool named ${asked.name}.${near.length ? ` Did you mean ${near.join(' or ')}?` : ''}`);
  }

  // SCOPE REFUSALS ARE TOOL ERRORS, NOT PROTOCOL ERRORS, and that is the whole
  // point of them. A JSON-RPC error is eaten by the client library; an
  // `isError` result reaches the model, which is the only party that can act on
  // "mint a token with sessions:read".
  const missing = tool.scopes.filter((scope) => !resolved.scopes.includes(scope));
  if (missing.length > 0) {
    // THE AUTHORIZATION DECISION FOR A TOOL CALL IS MADE HERE, not at the door
    // — the door demands no scope so each tool can demand its own — so this is
    // where the row for a refused one belongs. `403` is the status, not the
    // `200` this refusal travels home in: auditing the HTTP frame instead of
    // the decision would record every scope refusal as an allow.
    await audit(resolved.credential, resolved.workspaceId, 403, tool.scopes.join(' '));

    // THE ROLE RULE IS NOT ENFORCED HERE AND MUST NOT BE. `resolved.scopes` is
    // already the EXERCISABLE list — `resolvePrincipal` strips what a member's
    // role withholds — so the comparison above refuses a member's write by
    // construction, with no role logic in this file to forget. What is read
    // below is only the DIAGNOSIS: a refusal that said "missing scope" about a
    // scope the caller can see on its own token would send a model to mint a
    // second token that gets refused identically, forever.
    const withheld = resolved.withheldScopes ?? [];
    const blocked = missing.filter((scope) => withheld.includes(scope));
    if (blocked.length === missing.length) {
      const text = `this credential carries ${blocked.join(' and ')}, but the person who created it is a member of this workspace rather than its owner, and members read. Minting another token will not change that — an owner has to create the credential that writes.`;
      return rpcResult(id, {
        isError: true,
        content: [{ type: 'text', text }],
        structuredContent: {
          code: 'member_cannot_write',
          message: text,
          required_scope: [...tool.scopes],
          granted_scopes: [...resolved.scopes],
          withheld_scopes: [...blocked],
          remedy: 'Ask an owner of this workspace to create the credential, or to make you an owner.',
        },
      });
    }

    const text = `this credential is missing the ${missing.join(' and the ')} scope. It holds: ${resolved.scopes.join(', ') || 'nothing'}. Mint a token with the missing scope on the ${TOKEN_MINTING_PAGE}, or call cvl_whoami to see what this one can do.`;
    return rpcResult(id, {
      isError: true,
      content: [{ type: 'text', text }],
      structuredContent: {
        code: 'missing_scope',
        message: text,
        // What the TOOL requires, not only what is absent: a model that knows
        // one missing scope still has to guess the rest of the set.
        required_scope: [...tool.scopes],
        granted_scopes: [...resolved.scopes],
        remedy: `Mint a token carrying ${tool.scopes.join(' and ')} on the ${TOKEN_MINTING_PAGE}, then send it as the Authorization bearer. cvl_whoami reports what the current one holds.`,
      },
    });
  }

  const args =
    typeof asked.arguments === 'object' && asked.arguments !== null && !Array.isArray(asked.arguments)
      ? (asked.arguments as Record<string, unknown>)
      : {};

  // Backlog item 105: an argument the schema does not declare is refused by
  // name — ignored, it answers a different question from the one asked.
  const unknown = unknownArguments(tool.inputSchema, args);
  if (unknown.length > 0) {
    const text = `These arguments do not fit ${tool.name}: ${unknownArgumentsProblem(unknown, tool.inputSchema)}.`;
    return rpcResult(id, {
      isError: true,
      content: [{ type: 'text', text }],
      structuredContent: { code: 'invalid_arguments', message: text, unknown_arguments: unknown },
    });
  }

  // S6 — A WRITE OR A SPEND NEVER RUNS ON THIS DOOR.
  //
  // `packages/tools/src/classes.ts` has said so since the classes were
  // written, and the browser adapter enforced it by refusing to BUILD an
  // executing wrapper (`webmcp/consent.js`). This door had no equivalent: it
  // checked the scope and then called `run`, so a token with `memory:write`
  // wrote, and a token with `operator:run` spent. The class travels with the
  // tool to every door precisely so that the rule does not have to be
  // remembered at each one.
  //
  // BEFORE THE AUDIT ROW, AND ITS OWN ROW SAYS 403. `auditOnce` is
  // first-writer-wins, so a 200 written here and a refusal returned two lines
  // later would leave a refused write indistinguishable from one that wrote —
  // which is the opposite of what the trail is for.
  // SEO room rebuild (2026-10-07): a FREE write whose spec names an opt-in scope
  // runs when the token holds it (`seo:write`); every other write still drafts.
  const optedIn = tool.executesWithScope !== undefined && resolved.scopes.includes(tool.executesWithScope);
  if (needsApproval(tool.class) && !optedIn) {
    await audit(resolved.credential, resolved.workspaceId, 403, tool.scopes.join(' '));
    const draftId = await draftFromToolCall(db, resolved.workspaceId, tool, args);
    const message = draftId ? draftedSentence(draftId) : NOT_EXECUTED_SENTENCE;
    // NOT `textContent`, which JSON-stringifies its payload — that would
    // hand the model `"Nothing was done. …"` in quotes. This is one plain
    // sentence, and `isError` because a refusal a model reads as a success
    // is the one outcome worse than the write itself. It stays `isError` with
    // a draft: nothing has changed on the site yet.
    return rpcResult(id, {
      isError: true,
      content: [{ type: 'text', text: message }],
      structuredContent: {
        status: draftId ? 'drafted' : 'not_executed',
        code: draftId ? 'drafted' : 'not_executed',
        message,
        ...(draftId ? { proposal_id: draftId } : {}),
      },
    });
  }

  // ALLOWED, AND RECORDED BEFORE THE TOOL RUNS rather than after it. The row is
  // about the authorization decision, which is already made and does not change
  // if the tool then throws — and a tool that throws is precisely the call an
  // operator most wants to find in the trail.
  await audit(resolved.credential, resolved.workspaceId, 200, tool.scopes.join(' '));

  try {
    // Pricing v2 (Q9): no credit figure leaves the door (scrubCredits).
    // Owner 2026-10-16: UTC days on the API and MCP; CVL-758 (owner Q107): Ask's own step credential reads the site's.
    const payload = scrubCredits(await tool.run({ ...resolved, db, scopedWorkspaceId, reportZone: await doorZone(db, resolved.workspaceId, resolved.askStep) }, args));

    // THE ORDER OF THESE TWO IS DECIDED BY WHAT THE NUMBERS HAVE TO MEAN, not
    // by taste. Field selection is the caller's own narrowing, so it runs FIRST
    // and everything after it describes what the caller asked for.
    // The size count comes LAST, on the exact object that goes on the wire — a
    // count taken earlier would be a number about a different response than the
    // one delivered. It is recorded for cvl_usage, not put in the answer (D31).
    const selected = selectFields(payload, args.fields, tool.keepFields);
    if (!selected.ok) return rpcResult(id, shapingRefusal(selected));

    // THE RECEIPT IS WRITTEN AFTER NARROWING, over the figures actually sent.
    // A receipt is evidence a person can re-open, so it has to hold what the
    // agent was handed — storing the un-narrowed payload would produce a
    // receipt whose numbers the agent never saw.
    const withReceipt = await attachReceipt(db, tool, resolved, args, selected.value);

    const budgeted = withinBudget(tool, withReceipt);
    if (!budgeted.ok) {
      // The spine, PR3: counted per tool — a handled warning, the name only, never the payload.
      captureSignalThrottled('mcp', 'mcp.response_ceiling_refused', { tool: tool.name }, { warning: true, key: tool.name });
      return rpcResult(id, shapingRefusal(budgeted));
    }
    await recordToolUsage(db, resolved.workspaceId, tool.name, budgeted.tokens ?? 0);
    return rpcResult(id, textContent(budgeted.value));
  } catch (thrown) {
    // CVL-522: a read that ran out of time or found the pool full is the database being busy, a refusal with the
    // seconds to wait (busyRetrySeconds), captured as a warning; never "a fault on our side".
    const wait = busyRetrySeconds(thrown);
    if (wait !== null) captureSignalThrottled('mcp', 'tool.busy', { tool: tool.name, wait }, { warning: true, key: tool.name });
    const error = wait === null ? thrown : new ToolFailure(
      `${tool.name} could not be read just now: the database is busy. Try again in ${wait} seconds.`,
      { code: 'busy', http_status: 503, retry_after_seconds: wait },
    );
    if (error instanceof ToolFailure) {
      // A refusal a model can act on: the prose it reads, plus whatever
      // structured detail the tool could build — the corrected call, when there
      // is one that would actually work.
      return rpcResult(id, {
        isError: true,
        content: [{ type: 'text', text: error.message }],
        // Backlog item 107: every error carries a code and a message.
        structuredContent: { code: 'refused', ...scrubCredits(error.detail ?? {}), message: error.message },
      });
    }
    // An unexpected throw is OURS, and the caller gets told that rather than a
    // stack: the message it would carry is a detail of our database, and an
    // agent cannot act on it either way.
    console.error(`[cvl-mcp] ${tool.name} threw:`, error);
    await captureAndSend('mcp', error, { signal: 'mcp.tool_threw', tool: tool.name });
    return rpcError(
      id,
      INTERNAL_ERROR,
      `${tool.name} failed — this is a fault on our side, not yours`,
    );
  }
}
