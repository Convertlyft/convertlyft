import { resolvePrincipal } from '../../../../lib/principal';
import { authErrorResponse } from '../../../../lib/auth';
import { assertSameOrigin } from '../../../../lib/same-origin';
import { publishedTools } from '../../../../lib/mcp/registry';
import { optInScope, optInWrite, refusalAudited, serveTool, serveToolWrite } from '../../../../lib/tool-route';
import { withDeprecation } from '../../../../lib/route-lock';

/**
 * GET /api/tools/[name] — any catalogue READ, by name, for a personal access
 * token. `lib/tool-route.ts` holds the door and says why one route serves
 * them all. The scope set is the tool's own, so this route publishes `[]` in
 * `PAT_ROUTES` — dynamic, per the allowlist's rule for a route whose demand
 * cannot be a fixed list.
 *
 * `resolvePrincipal` is named here, and not only inside the helper, because
 * `213-pat-route-allowlist` finds PAT-reachable routes by that seam in the
 * route file itself — a route that reached it through a helper would be a
 * route the allowlist could not see.
 */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params;
  const tool = publishedTools().find((t) => t.name === name);
  if (!tool) return Response.json({ error: `no tool named ${name}`, code: 'no_such_tool' }, { status: 404 });
  // The seam, for the allowlist walk; the helper resolves it again with the
  // same inputs, which is one cached row and no second credential check that
  // could disagree.
  const gate = await resolvePrincipal(req, new URL(req.url), tool.scopes);
  // CVL-388 S0b: a deprecated tool keeps answering, with Deprecation + Sunset.
  if (!gate.ok) return withDeprecation(await refusalAudited(req, tool, gate), name);
  return withDeprecation(await serveTool(req, name), name);
}

/**
 * POST /api/tools/[name] — the SEO room's FREE writes (2026-10-07), only those
 * whose spec opts in with `seo:write`, and the owner's mark on a to-do
 * (cvl_todo_mark, `board:write`, CVL-388 S9); published in `PAT_WRITE_ROUTES`.
 * Each tool is gated on its own scope, never the other one.
 */
export async function POST(req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  // resolvePrincipal falls back to the session cookie, so a cross-site page
  // must not reach it (2026-10-10 audit). Bearer callers send no Origin.
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;
  const { name } = await params;
  if (!optInWrite(name)) return Response.json({ error: `${name} is not a write this door runs`, code: 'not_a_write' }, { status: 405 });
  const url = new URL(req.url);
  const gate = optInScope(name) === 'board:write'
    ? await resolvePrincipal(req, url, ['board:write'])
    : await resolvePrincipal(req, url, ['seo:write']);
  if (!gate.ok) return withDeprecation(authErrorResponse(gate), name);
  return withDeprecation(await serveToolWrite(req, name, gate as never), name);
}
