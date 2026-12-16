/** Tiny response helpers for the raw (req, res) Vercel Node handlers. */

export function json(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(JSON.stringify(body));
}

export function redirect(res, location, headers = {}) {
  res.statusCode = 302;
  res.setHeader('location', location);
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end();
}

/**
 * C23 (docs/design/SPEED-SCALE-BUILD.md): a tenant reply is never cacheable by a
 * shared cache. Without this, Vercel answered `public, max-age=0, must-revalidate`.
 * Set first in every tenant wrapper, so refusals carry it too; a route that sets its
 * own policy later (a versioned screenshot, the Ask stream) overrides it.
 */
export function privateReply(res) {
  res.setHeader('cache-control', 'private, no-cache');
}
