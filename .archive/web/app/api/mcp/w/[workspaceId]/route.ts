import { handleMcp, mcpPreflight, methodNotAllowed } from '../../../../../lib/mcp/transport';

/**
 * POST /api/mcp/w/{workspaceId} — the workspace-scoped MCP endpoint (CVL-180).
 *
 * Reached as `https://mcp.convertlyft.example/mcp/w/{workspaceId}`. One difference
 * from the canonical endpoint: the workspace in the path is the audience, so a
 * credential bound to another workspace is refused here rather than quietly
 * served its own tenant's numbers. (`cvl_workspaces_list` was hidden here too
 * until CVL-401 C14: it is the only read of `funnel_wiring`, and the skills call it.)
 */
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ workspaceId: string }> },
): Promise<Response> {
  const { workspaceId } = await params;
  return handleMcp(req, workspaceId);
}

export function GET(): Response {
  return methodNotAllowed();
}

/** S2 / P8 — the CORS preflight, for listed browser origins only. */
export function OPTIONS(req: Request): Response {
  return mcpPreflight(req);
}
