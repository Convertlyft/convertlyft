import { digestArgs, getDb, isWriteScope, type ApiScope } from '@convertlyft/db';
import { recordToolUsage } from '../../../packages/db/src/usage';
import { attachReceipt } from '../../../apps/mcp-server/lib/receipt';
import { clientIp } from './rate-limit';
import { enforceQuota } from './quota';
import { authErrorResponse, recordDecision, refusedCredential, type DecisionContext } from './auth';
import { resolvePrincipal } from './principal';
import { publishedTools, ToolFailure, type McpTool } from './mcp/registry';
import { busyRefusal, windowTimeoutRefusal } from './mcp/window-timeout';
import { checkArguments, untrusted, withUntrustedNote } from './mcp/door-shape';
import { selectFields, withinBudget } from './mcp/response-budget';
import { liftImage } from './mcp/transport';
import { nextHints, skillGate } from './mcp/hints';
import { withHints } from './mcp/result-shape';
import { specFor } from '../../../packages/tools/src/registry';
import { scrubCredits } from '../../../packages/db/src/pricing-v2-scrub';
import { captureAndSend } from '../../../packages/db/src/server-errors';

/**
 * THE REST DOOR FOR EVERY CATALOGUE READ — `GET /api/tools/<name>`.
 *
 * Measured on production 2026-09-02, with a real token, against the mirror
 * paths the tool specs declare: `/api/seo/rank` 401 (the session-only SEO
 * wrapper), `/api/replays` and `/api/proposals` 401 (cookie routes),
 * `/api/connections`, `/api/install-verify`, `/api/whoami` 404, and
 * `/api/workspaces` 405 for GET. The catalogue bridge gave the MCP door every
 * tool; the REST door had six of them.
 *
 * ONE ROUTE, BY NAME, rather than a file per mirror. The tool is the unit
 * the manifest publishes and the MCP door dispatches on; a REST address that
 * is the tool's own name cannot drift from it. Same PAT principal, same quota,
 * same audit row as `authenticateReader` — written out here because the
 * bridged tools need the principal object, which that helper folds away.
 *
 * READS ONLY. A tool whose scopes include a write scope (`cvl_ask`,
 * `cvl_remember`, `cvl_run_crawl`) is refused with the POST route that owns
 * it: a GET that spends or changes something is a GET a crawler can trigger.
 *
 * THE DECLARED MIRRORS (`MIRRORS_TO_TOOLS`) send a bearer caller here with a
 * 307, query intact — so `/api/seo/rank` still answers, from this one
 * implementation, while a cookie caller on the same path keeps the dashboard's
 * own shape. The map is pinned against the specs in 442.
 */

export { MIRRORS_TO_TOOLS } from './rest-mirrors';

/** A bearer is present — the caller is a credential, not a browser session. */
export function bearerPresent(req: Request): boolean {
  return /^bearer\s+\S+/i.test(req.headers.get('authorization') ?? '');
}

/** The 307 a mirror answers a bearer caller with. */
export function redirectToTool(req: Request, tool: string): Response {
  const url = new URL(req.url);
  const to = new URL(`/api/tools/${tool}`, url.origin);
  to.search = url.search;
  return Response.redirect(to.toString(), 307);
}

const NUMERIC = new Set(['limit', 'offset', 'max_pages']);
const RESERVED = new Set(['ws', 'workspace_id', 'fields']);

/** The query string as tool arguments: numbers where the schema says number.
 *  A name the schema does not declare is passed through so `checkArguments`
 *  refuses it by name (backlog item 105) rather than dropping it silently. */
function jsonList(value: string): unknown[] | null {
  if (!value.trimStart().startsWith('[')) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function argsFor(tool: McpTool, url: URL): Record<string, unknown> {
  const declared = tool.inputSchema?.properties ?? {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (RESERVED.has(key)) continue;
    if (!(key in declared)) {
      out[key] = value;
      continue;
    }
    const kind = (declared[key] as { type?: string } | undefined)?.type;
    if (kind === 'number' || kind === 'integer' || NUMERIC.has(key)) {
      const n = Number(value);
      if (Number.isFinite(n)) out[key] = n;
    } else if (kind === 'array') {
      // A list rides the query string comma-separated, like `?fields=` — or as
      // JSON text when its items are objects (`?steps=[{"event":"pageview"}]`,
      // the shape the dashboard's /funnel takes; Agent Surface S8).
      out[key] = jsonList(value) ?? value.split(',').map((v) => v.trim()).filter(Boolean);
    } else if (kind === 'boolean') {
      out[key] = value === 'true' || value === '1';
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Agent Surface S12 (A9) — the status a tool's refusal is served at. A refusal
 * that names its own `http_status` (the crawl tools do) gets it; one whose code
 * says the caller's input was wrong is a 400; anything else is a refusal of the
 * request against the current state, 409. Measured before this: the SEO room's
 * "Set a market for rank tracking first" — code `bad_request` — answered 409.
 * CVL-582 S17c (review #2052): `archived`, a range over a month the site archived, is the caller's dates to change: 400
 * from every path (this route's own branch and a tool's ToolFailure alike), as the REST reports answer it.
 */
const BAD_INPUT = /^(bad_\w+|invalid_\w+|\w+_invalid|\w+_required|window_handle_\w+|archived)$/;

function refused(error: ToolFailure): Response {
  const { http_status, ...detail } = (error.detail ?? {}) as Record<string, unknown> & { code?: string };
  const status =
    typeof http_status === 'number' && http_status >= 400 && http_status < 600
      ? http_status
      : BAD_INPUT.test(String(detail.code ?? '')) ? 400 : 409;
  // #94: a limit is a real 429 with the seconds to wait as Retry-After; so is a busy 503 (CVL-524, window-timeout.ts).
  const wait = detail.retry_after_seconds ?? detail.retry_after;
  const headers: Record<string, string> = (status === 429 || status === 503) && typeof wait === 'number' ? { 'retry-after': String(wait) } : {};
  return Response.json({ error: error.message, code: 'refused', ...scrubCredits(detail) }, { status, headers });
}

/** S12 — the REST door checks a call against the tool's own inputSchema, as the
 *  MCP door does, and so normalises a plain YYYY-MM-DD the same way. */
function checked(tool: McpTool, args: Record<string, unknown>): { ok: true; args: Record<string, unknown> } | { ok: false; response: Response } {
  const out = checkArguments((tool.inputSchema ?? { properties: {} }) as never, args);
  if (out.ok) return out;
  return {
    ok: false,
    response: Response.json(
      { error: `These arguments do not fit ${tool.name}: ${out.problems.join('; ')}.`, code: 'invalid_arguments', problems: out.problems },
      { status: 400 },
    ),
  };
}

/** Backlog item 87: a scope refusal names every scope the tool needs; any other is the usual one. */
export function refusalFor(name: string, scopes: readonly string[], refused: Parameters<typeof authErrorResponse>[0]): Response {
  if (refused.code === 'missing_scope') {
    return Response.json({ error: `${name}: ${refused.error}`, code: 'missing_scope', required_scope: [...scopes] }, { status: 403 });
  }
  return authErrorResponse(refused);
}

/** CVL-388: a refusal at the route's own gate is a decision too, written to the trail the way serveTool writes
 *  one (a missing-scope 403 on GET /api/tools/<name> left no api_audit row). */
export async function refusalAudited(req: Request, tool: McpTool, refused: Parameters<typeof authErrorResponse>[0] & { code?: string }): Promise<Response> {
  const url = new URL(req.url);
  const credential = refusedCredential(req, url, refused.code as never);
  if (credential !== null) {
    await recordDecision(
      { surface: 'http', operation: `${req.method} ${url.pathname}`, scope: tool.scopes.join(' ') || null, argsDigest: digestArgs(url.searchParams), startedAt: Date.now() },
      credential, null, refused.status,
    );
  }
  return refusalFor(tool.name, tool.scopes, refused);
}

export async function serveTool(req: Request, name: string): Promise<Response> {
  const url = new URL(req.url);
  const tool = publishedTools().find((t) => t.name === name);
  if (!tool) return Response.json({ error: `no tool named ${name}`, code: 'no_such_tool' }, { status: 404 });
  const write = tool.scopes.find((s) => isWriteScope(s as ApiScope));
  if (write) {
    const owner = name === 'cvl_ask' ? 'POST /api/ask' : name === 'cvl_remember' ? 'POST /api/memory' : 'the MCP door';
    return Response.json(
      { error: `${name} changes something or spends, so it is not served on GET. Use ${owner}.`, code: 'not_a_read' },
      { status: 405 },
    );
  }

  // The same three steps `authenticateReader` takes, with the principal kept.
  const started = Date.now();
  const ctx: DecisionContext = {
    surface: 'http',
    operation: `${req.method} ${url.pathname}`,
    scope: tool.scopes.join(' ') || null,
    argsDigest: digestArgs(url.searchParams),
    startedAt: started,
  };
  const resolved = await resolvePrincipal(req, url, tool.scopes);
  if (!resolved.ok) {
    const credential = refusedCredential(req, url, resolved.code);
    if (credential !== null) await recordDecision(ctx, credential, null, resolved.status);
    return refusalFor(name, tool.scopes, resolved);
  }
  // CVL-388 S0b-1 (QA-008): audited with the status the caller gets, not 200 before the tool ran.
  const answer = async (res: Response) => { await recordDecision(ctx, resolved.credential, resolved.workspaceId, res.status); return res; };
  // CVL-388: a 429 is a decision too (see serveToolWrite).
  const refusal = await enforceQuota(resolved.credential, resolved.workspaceId, clientIp(req));
  if (refusal) {
    return answer(Response.json({ error: refusal.error, code: 'rate_limited', reason: refusal.reason, bucket: refusal.bucket }, { status: refusal.status, headers: { 'retry-after': String(refusal.retryAfter) } }));
  }
  const args = checked(tool, argsFor(tool, url));
  if (!args.ok) return answer(args.response);

  try {
    // A picture (cvl_heatmap, cvl_crawl_page) is not text: it is measured out of
    // the budget, as on the MCP door, and handed back as base64 beside the rest.
    // Pricing v2 (Q9) and CVL-446 #7b: no credit or dollar figure leaves this door either (scrubCredits), as on MCP.
    const { rest: raw, image } = liftImage(scrubCredits(await tool.run({ ...resolved, scopedWorkspaceId: null }, args.args)));
    // CVL-399 item 1: a skill-gated read says the same as on the MCP door — `next` opens the skill first and `skill`
    // names it (transport.ts). Only gated tools: the MCP door's other hints stay MCP-only, as before.
    const gate = skillGate(tool.name);
    const hinted = gate ? withHints(raw, await nextHints(tool.name, raw, null, { args: args.args, workspaceId: resolved.workspaceId })) : raw;
    const payload = gate && isRecord(hinted) ? { ...hinted, skill: gate } : hinted;
    // `?fields=a,b` — the MCP door takes an array; the query string takes a list.
    const fields = url.searchParams.get('fields');
    const selected = selectFields(payload, fields === null ? undefined : fields.split(',').map((f) => f.trim()).filter(Boolean), tool.keepFields);
    if (!selected.ok) return answer(Response.json({ error: selected.message, ...selected.detail }, { status: 400 }));
    // Backlog 83: the same receipt the MCP door writes, over the narrowed answer.
    const receipted = await attachReceipt((await getDb()).rawDriver() as never, tool, resolved, args.args, selected.value);
    const budgeted = withinBudget(tool, withUntrustedNote(receipted, untrusted(tool)));
    if (!budgeted.ok) return answer(Response.json({ error: budgeted.message, ...budgeted.detail }, { status: 413 }));
    await recordToolUsage((await getDb()).rawDriver() as never, resolved.workspaceId, tool.name, budgeted.tokens ?? 0);
    return answer(Response.json(image && isRecord(budgeted.value) ? { ...budgeted.value, screenshot: { mime_type: image.mimeType, data_base64: image.data } } : budgeted.value));
  } catch (error) {
    if (error instanceof ToolFailure) return answer(refused(error));
    // CVL-582 S17c GATE 8 (review #1836 r3 HIGH 2): a window over a month this site archived (ArchivedWindow, from any
    // read) is the caller's to change, said with the months as the MCP door says it (transport.ts); never a 500 or Sentry.
    const archived = error as { code?: string; message?: string; months?: string[] } | null;
    if (archived?.code === 'archived') {
      return answer(refused(new ToolFailure(String(archived.message), { code: 'archived', months: archived.months ?? [] })));
    }
    // CVL-524 then CVL-522: a window too big for the time there is, or the database busy now; never a 500.
    const tooBig = windowTimeoutRefusal('tools', tool, args.args, error) ?? busyRefusal('tools', tool, error);
    if (tooBig) return answer(refused(tooBig));
    console.error(`[cvl-tools] ${name} threw:`, error);
    await captureAndSend('tools', error, { signal: 'rest.tool_threw', tool: name });
    return answer(Response.json({ error: `${name} failed — this is a fault on our side, not yours`, code: 'internal_error' }, { status: 500 }));
  }
}

/**
 * POST /api/tools/[name] — SEO room rebuild (2026-10-07): a catalogue FREE
 * write whose spec names an opt-in scope (`executesWithScope: 'seo:write'`),
 * with its arguments as a JSON body. Reached from `/api/seo/<write>` by the
 * staging wrapper's 307 (method and body kept). Anything else is 405: every
 * other write stays on its own route or drafts on the MCP door.
 *
 * S12: `seo:write` EXACTLY, because that is the scope the route gates on. Any
 * opt-in scope was accepted before, so a seo:write token could POST
 * `cvl_crawl_start` (crawl:run) or `cvl_error_fix_shipped` (issues:write) and
 * the tool ran without its own scope ever being checked.
 *
 * CVL-388 S9: and `board:write` (cvl_todo_mark; cvl_todo_add from S9-3). The route gates on the scope
 * this returns, so each tool's own scope is the one checked.
 */
const POST_SCOPES: readonly ApiScope[] = ['seo:write', 'board:write'];
export function optInScope(name: string): ApiScope | null {
  const spec = specFor(name);
  return spec?.class === 'write' && spec.executesWithScope && POST_SCOPES.includes(spec.executesWithScope) ? spec.executesWithScope : null;
}
export function optInWrite(name: string): boolean {
  return optInScope(name) !== null;
}

export async function serveToolWrite(req: Request, name: string, resolved: { credential: string; workspaceId: string; scopes: readonly string[] } & Record<string, unknown>): Promise<Response> {
  const url = new URL(req.url);
  const tool = publishedTools().find((t) => t.name === name);
  if (!tool || !optInWrite(name)) return Response.json({ error: `${name} is not a write this door runs`, code: 'not_a_write' }, { status: 405 });
  let args: Record<string, unknown>;
  try {
    const body: unknown = await req.json();
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('not an object');
    args = body as Record<string, unknown>;
  } catch {
    return Response.json({ error: 'the request body must be a JSON object', code: 'bad_body' }, { status: 400 });
  }
  const ctx: DecisionContext = {
    surface: 'http', operation: `POST ${url.pathname}`, scope: tool.scopes.join(' ') || null,
    argsDigest: digestArgs(url.searchParams), startedAt: Date.now(),
  };
  const answer = async (res: Response) => { await recordDecision(ctx, resolved.credential, resolved.workspaceId, res.status); return res; };
  // CVL-388: a 429 is a decision too: a credential being hammered is the case the trail exists for, and the
  // MCP door already writes its row (the deleted apps/mcp-server REST copy did; this door did not).
  const refusal = await enforceQuota(resolved.credential, resolved.workspaceId, clientIp(req));
  if (refusal) {
    return answer(Response.json({ error: refusal.error, code: 'rate_limited', reason: refusal.reason, bucket: refusal.bucket }, { status: refusal.status, headers: { 'retry-after': String(refusal.retryAfter) } }));
  }
  const fit = checked(tool, args);
  if (!fit.ok) return answer(fit.response);
  try {
    return answer(Response.json(scrubCredits(await tool.run({ ...(resolved as Record<string, unknown>), scopedWorkspaceId: null } as never, fit.args))));
  } catch (error) {
    if (error instanceof ToolFailure) return answer(refused(error));
    console.error(`[cvl-tools] ${name} threw:`, error);
    await captureAndSend('tools', error, { signal: 'rest.tool_threw', tool: name });
    return answer(Response.json({ error: `${name} failed — this is a fault on our side, not yours` }, { status: 500 }));
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
