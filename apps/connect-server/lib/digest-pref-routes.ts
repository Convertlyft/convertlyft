/**
 * Email updates: the viewer's own switches, one per kind of email (CVL-388 S22, owner Q15).
 *
 *   GET  /connect/digests/me?ws=                 { prefs: { weekly_report, urgent_alerts, ready_for_you, daily_brief, getting_started } }
 *   POST /connect/digests/me  { ws, category, enabled }  -> { prefs }
 *
 * The rows are the switches: packages/db/src/email-prefs.ts reads and writes email_prefs (0391;
 * cvl_dashboard holds it) and keeps digest_email_prefs (0220) in step until it is dropped.
 *
 * THE CALLER'S OWN ROWS, AND ONLY THOSE. The user id is the verified account's, never anything
 * the request carries, so no input here can name somebody else. That is also why the WRITE is at
 * `member` rather than `owner`, the one exception to this service's rule: it changes nothing but
 * the caller's own mail, which the unsubscribe link already lets any recipient change with no
 * role at all. Refusing a read-only member here would leave them a way out and no way back.
 *
 * WHY HERE AND NOT apps/web/server.mjs — the same reason alert-routes.ts gives: that service is
 * read-only by construction, and this needs the caller.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { isEmailCategory, readEmailPrefs, setEmailPrefs } from '../../../packages/db/src/email-prefs.ts';

export interface DigestPrefRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member. */
  requireRole: RequireRole;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleDigestPrefRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: DigestPrefRouteDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/digests/me') return false;
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') return false;

  const body = method === 'POST' ? await deps.readJson(req) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) {
    json(res, 400, { error: 'bad_workspace' });
    return true;
  }
  const authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) {
    json(res, authz.status, { error: authz.error });
    return true;
  }
  const userId = authz.account.userId;

  if (method === 'POST') {
    if (!isEmailCategory(body?.category)) {
      json(res, 400, { error: 'bad_category' });
      return true;
    }
    if (typeof body?.enabled !== 'boolean') {
      json(res, 400, { error: 'bad_enabled' });
      return true;
    }
    json(res, 200, { prefs: await setEmailPrefs(deps.store, ws, userId, { [body.category]: body.enabled }) });
    return true;
  }
  json(res, 200, { prefs: await readEmailPrefs(deps.store, ws, userId) });
  return true;
}
