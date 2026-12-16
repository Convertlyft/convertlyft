import { serveArchivedRoute } from '../_lib/archive-router.mjs';

/**
 * HAND-WRITTEN AND COMMITTED, because this path is a vercel.json REDIRECT
 * DESTINATION: `/tracker.js?k=<public key>` is sent here (S11), and this is
 * the route that bakes the workspace's config — its Swaps — into the tag.
 *
 * A redirect is not a rewrite: the browser asks for this path itself, so the
 * measured failure in _lib/archive-router.mjs (a rewrite to a generated file
 * is silently dropped) is not known to apply. It is committed anyway. That
 * mechanism is still unexplained, the 420 test holds redirect destinations to
 * the same rule, and the cost of being wrong is a tag that never loads on a
 * customer's site. Otherwise identical to a generated wrapper.
 *
 * Advertised as /tracker.js?k=<public key>. A bare /tracker.js never comes
 * here — it is the static file, as it was for every tag already installed.
 */
export default function handler(req, res) {
  return serveArchivedRoute(req, res, '/api/public/tracker', () => import('../../vendor/archive/public/tracker/route.mjs'));
}
