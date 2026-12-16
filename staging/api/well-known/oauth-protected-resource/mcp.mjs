import { serveArchivedRoute } from '../../_lib/archive-router.mjs';

/**
 * HAND-WRITTEN AND COMMITTED, because this path is a vercel.json REWRITE
 * DESTINATION and a rewrite to a generated (gitignored) file is silently
 * dropped — measured, with the probe table, in _lib/archive-router.mjs.
 * Otherwise identical to a generated wrapper.
 *
 * The path-inserted RFC 9728 3.1 form, which is what the 401 challenge points at.
 * Clients try one form or the other, so both are served.
 */
export default function handler(req, res) {
  return serveArchivedRoute(req, res, '/api/well-known/oauth-protected-resource/mcp', () => import('../../../vendor/archive/well-known/oauth-protected-resource/mcp/route.mjs'));
}
