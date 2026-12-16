import { handleMcp, mcpPreflight, methodNotAllowed } from '../../../lib/mcp/transport';

/**
 * POST /api/mcp — the canonical MCP endpoint (CVL-180).
 *
 * Reached in production as `https://mcp.convertlyft.example/mcp` through the
 * host-scoped `beforeFiles` rewrite in `next.config.ts`. The `/api/mcp` path
 * is the implementation target and stays unadvertised — it is how localhost
 * works, where no subdomain exists.
 *
 * Node runtime: the pg driver requires it. `maxDuration` is explicit because
 * an agent's read is not a page render and the platform default is not a
 * decision anyone made.
 */
export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req: Request): Promise<Response> {
  return handleMcp(req, null);
}

export function GET(): Response {
  return methodNotAllowed();
}

/** S2 / P8 — the CORS preflight, for listed browser origins only. */
export function OPTIONS(req: Request): Response {
  return mcpPreflight(req);
}
