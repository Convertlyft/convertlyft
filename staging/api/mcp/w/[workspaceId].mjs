import { serveArchivedRoute } from '../../_lib/archive-router.mjs';

/**
 * HAND-WRITTEN AND COMMITTED, because this path is a vercel.json REWRITE
 * DESTINATION and a rewrite to a generated (gitignored) file is silently
 * dropped — measured, with the probe table, in _lib/archive-router.mjs.
 * Otherwise identical to a generated wrapper.
 *
 * Advertised as https://mcp.convertlyft.example/mcp/w/:workspaceId. The rewrite
 * resolves :workspaceId into req.query, which is where serveArchivedRoute reads
 * it — under a rewrite the function cannot trust req.url to be its own path.
 */
export default function handler(req, res) {
  return serveArchivedRoute(req, res, '/api/mcp/w/[workspaceId]', () => import('../../../vendor/archive/mcp/w/[workspaceId]/route.mjs'));
}
