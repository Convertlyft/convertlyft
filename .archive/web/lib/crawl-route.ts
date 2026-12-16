/**
 * THE CRAWL API ON REST (2026-10-06) — the three crawl tools of the catalogue,
 * served at their own paths:
 *
 *   POST /api/crawl                 cvl_crawl_start   (crawl:run)
 *   GET  /api/crawl/{id}            cvl_crawl_status  (reports:read) — ?format=jsonl streams rows
 *   GET  /api/crawl/{id}/page?url=  cvl_crawl_page    (reports:read) — ?screenshot=1 answers image/jpeg
 *
 * Same steps `serveTool` takes — credential, quota, audit row, the tool — with
 * the arguments read off the body or the path, and a tool's refusal served at
 * the status it names (`http_status`), so a cap is a real 429 with
 * `retry-after`, in the same body shape as the quota 429.
 */
import { digestArgs } from '@convertlyft/db';
import { clientIp } from './rate-limit';
import { enforceQuota } from './quota';
import { authErrorResponse, recordDecision, refusedCredential, type DecisionContext } from './auth';
import { resolvePrincipal } from './principal';
import { publishedTools, ToolFailure } from './mcp/registry';
import { untrusted, withUntrustedNote } from './mcp/door-shape';

export async function serveCrawlTool(req: Request, name: string, args: Record<string, unknown>): Promise<{ payload: Record<string, unknown> } | { response: Response }> {
  const url = new URL(req.url);
  const tool = publishedTools().find((t) => t.name === name);
  if (!tool) return { response: Response.json({ error: `no tool named ${name}`, code: 'no_such_tool' }, { status: 404 }) };

  const ctx: DecisionContext = {
    surface: 'http',
    operation: `${req.method} ${url.pathname}`,
    scope: tool.scopes.join(' ') || null,
    argsDigest: digestArgs(url.searchParams),
    startedAt: Date.now(),
  };
  const resolved = await resolvePrincipal(req, url, tool.scopes);
  if (!resolved.ok) {
    const credential = refusedCredential(req, url, resolved.code);
    if (credential !== null) await recordDecision(ctx, credential, null, resolved.status);
    return { response: authErrorResponse(resolved) };
  }
  const refusal = await enforceQuota(resolved.credential, resolved.workspaceId, clientIp(req));
  if (refusal) {
    return {
      response: Response.json(
        { error: refusal.error, code: 'rate_limited', reason: refusal.reason, bucket: refusal.bucket },
        { status: refusal.status, headers: { 'retry-after': String(refusal.retryAfter) } },
      ),
    };
  }
  await recordDecision(ctx, resolved.credential, resolved.workspaceId, 200);

  try {
    const payload = (await tool.run({ ...resolved, scopedWorkspaceId: null }, args)) as Record<string, unknown>;
    // #97: the same outside-text envelope as every other door.
    return { payload: withUntrustedNote(payload, untrusted(tool)) as Record<string, unknown> };
  } catch (error) {
    if (error instanceof ToolFailure) {
      const detail = (error.detail ?? {}) as Record<string, unknown>;
      const status = typeof detail.http_status === 'number' ? detail.http_status : 409;
      const { http_status: _drop, ...rest } = detail;
      const headers: Record<string, string> = {};
      if (status === 429 && typeof rest.retry_after === 'number') headers['retry-after'] = String(rest.retry_after);
      return { response: Response.json({ error: error.message, ...rest }, { status, headers }) };
    }
    console.error(`[cvl-crawl] ${name} threw:`, error);
    return { response: Response.json({ error: `${name} failed — this is a fault on our side, not yours` }, { status: 500 }) };
  }
}

/** Query-string integers, left off when absent or not a number. */
export function intParam(url: URL, key: string): number | undefined {
  const raw = url.searchParams.get(key);
  if (raw === null || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}
