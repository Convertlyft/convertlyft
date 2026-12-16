// One call to the connect service. A network failure resolves to status 0 (the
// page's "service isn't running" state) rather than throwing. Shared by
// every page that calls it (Connections among them) so all speak to the service the same way.
//
// NO CREDENTIAL IS SENT. This used to add an `X-Owner-Token` header from a
// shared secret the page fetched over loopback; that secret is deleted
// (`docs/DESIGN.md` §7.2) and the service authorizes on the `__Host-cvl_account`
// cookie, which rides a same-origin request by itself.

import { CONNECT_BASE } from './channels-logic';

/**
 * `keepalive` lets a write outlive the page (a held write sent on pagehide), as report-error.js does.
 * @param {string} path
 * @param {{ method?: string, body?: any, keepalive?: boolean }} [opts]
 */
export async function connectCall(path, { method = 'GET', body, keepalive = false } = {}) {
  try {
    const res = await fetch(`${CONNECT_BASE}${path}`, {
      method,
      headers: {
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(keepalive ? { keepalive: true } : {}),
    });
    const parsed = await res.json().catch(() => null);
    return { status: res.status, body: parsed };
  } catch {
    return { status: 0, body: null };
  }
}
