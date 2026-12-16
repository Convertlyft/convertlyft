import { serveArchivedRoute } from '../_lib/archive-router.mjs';

/**
 * HAND-WRITTEN AND COMMITTED, because this path is a vercel.json REWRITE
 * DESTINATION and a rewrite to a generated (gitignored) file is silently
 * dropped — measured, with the probe table, in _lib/archive-router.mjs.
 * Otherwise identical to a generated wrapper.
 *
 * Advertised as /.well-known/oauth-authorization-server (RFC 8414), on the app
 * origin and on the MCP host.
 */
export default function handler(req, res) {
  return serveArchivedRoute(req, res, '/api/well-known/oauth-authorization-server', () => import('../../vendor/archive/well-known/oauth-authorization-server/route.mjs'));
}
