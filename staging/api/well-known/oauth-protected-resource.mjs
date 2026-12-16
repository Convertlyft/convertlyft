import { serveArchivedRoute } from '../_lib/archive-router.mjs';

/**
 * HAND-WRITTEN AND COMMITTED, because this path is a vercel.json REWRITE
 * DESTINATION and a rewrite to a generated (gitignored) file is silently
 * dropped — measured, with the probe table, in _lib/archive-router.mjs.
 * Otherwise identical to a generated wrapper.
 *
 * Advertised as /.well-known/oauth-protected-resource on the MCP host (RFC 9728).
 */
export default function handler(req, res) {
  return serveArchivedRoute(req, res, '/api/well-known/oauth-protected-resource', () => import('../../vendor/archive/well-known/oauth-protected-resource/route.mjs'));
}
