import { serveArchivedRoute } from '../../../../_lib/archive-router.mjs';

export default function handler(req, res) {
  return serveArchivedRoute(req, res, '/api/well-known/oauth-protected-resource/mcp/w/[workspaceId]', () => import('../../../../../vendor/archive/well-known/oauth-protected-resource/mcp/w/[workspaceId]/route.mjs'));
}
