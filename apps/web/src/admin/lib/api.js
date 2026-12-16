// The admin page's one door to /api/admin/*. Same origin, cookies ride; every
// non-GET carries the CSRF token from the `__Host-cvl_admin_csrf` cookie in the
// x-cvl-csrf header (staging/api/_lib/admin-guard.mjs writeRefusal). The
// browser adds Origin and Sec-Fetch-Site itself.

export const CSRF_COOKIE = '__Host-cvl_admin_csrf';

/** The CSRF token from a document.cookie string, or ''. */
export function csrfFrom(cookieString) {
  for (const pair of String(cookieString ?? '').split(';')) {
    const [name, ...rest] = pair.trim().split('=');
    if (name === CSRF_COOKIE) return rest.join('=');
  }
  return '';
}

export class AdminApiError extends Error {
  constructor(status, code) {
    super(code || `HTTP ${status}`);
    this.status = status;
    this.code = code;
  }
}

/**
 * fetch + JSON. Throws AdminApiError with the server's error code
 * ('signed_out', 'mfa_required', 'refused', 'rate_limited', …).
 * @param {string} path
 * @param {{ method?: string, body?: unknown, fetchImpl?: typeof fetch, cookie?: string }} [options]
 */
export async function adminFetch(path, { method = 'GET', body, fetchImpl = fetch, cookie = globalThis.document?.cookie } = {}) {
  const headers = { accept: 'application/json' };
  if (method !== 'GET') {
    headers['content-type'] = 'application/json';
    headers['x-cvl-csrf'] = csrfFrom(cookie);
  }
  const res = await fetchImpl(path, {
    method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new AdminApiError(res.status, data?.error);
  return data;
}
