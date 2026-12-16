/**
 * CSRF guard for state-changing cookie-authenticated routes (S8). The
 * session cookie is SameSite=None (cross-site tracker posts need it), so
 * every cookie-auth POST/PATCH/DELETE must enforce same-origin:
 *   - Origin present -> its host must match the request host
 *   - Sec-Fetch-Site present -> must be "same-origin"
 *   - both absent (curl, tests) -> allow
 * /api/ingest is EXEMPT: cross-origin by design, key-auth, no cookie decisions.
 */
export function assertSameOrigin(req: Request): Response | null {
  const origin = req.headers.get('origin');
  if (origin !== null) {
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      return forbidden('bad Origin header');
    }
    if (originHost !== new URL(req.url).host) {
      return forbidden('cross-origin state change rejected');
    }
  }
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite !== null && fetchSite !== 'same-origin') {
    return forbidden('cross-site state change rejected');
  }
  return null;
}

function forbidden(error: string): Response {
  return Response.json({ error }, { status: 403 });
}
