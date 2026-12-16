import { gatePool } from './_lib/gate.mjs';
import { assertSameOrigin, requireSession, workspaceAllowed } from './_lib/require-session.mjs';
import { json } from './_lib/respond.mjs';
import { UUID_RE } from './_lib/db.mjs';

/**
 * GET  /api/account-status?ws=<uuid> — what the app-shell banner says (admin
 *   module A7; decisions §6.3, §9 "shared app-shell banner", §4).
 *   200 { view_as, suspension, ingest_paused, notices: [{ id, kind, message, created_at }] }
 * POST /api/account-status { action: 'dismiss', id, ws } — a member hides an
 *   'amend' line once read. Other notices clear when Convertlyft lifts them.
 *
 * THE ONE READ THAT STILL ANSWERS WHEN AN ACCOUNT IS LOCKED: it asks for a
 * seat (or a view-as grant of this workspace) but not for an unsuspended
 * account, so a locked customer can still be told why (R16 B). It returns the
 * notice and nothing about the site's data.
 */
export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') {
    res.setHeader('allow', 'GET, POST');
    return json(res, 405, { error: 'method not allowed' });
  }
  const identity = await requireSession(req, res);
  if (!identity) return json(res, 401, { error: 'unauthenticated' });

  const body = method === 'POST' ? await readBody(req) : null;
  const ws = method === 'GET' ? new URL(req.url ?? '/', 'http://localhost').searchParams.get('ws') : body?.ws;
  if (typeof ws !== 'string' || !UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
  const allowed = identity.viewAs ? identity.viewAs.workspaceId === ws : await workspaceAllowed(identity, ws);
  if (!allowed) return json(res, 403, { error: 'forbidden' });
  const pool = gatePool();
  if (!pool) return json(res, 503, { error: 'unavailable' });

  if (method === 'POST') {
    const denied = assertSameOrigin(req);
    if (denied) return json(res, denied.status, { error: denied.error });
    if (body?.action !== 'dismiss' || typeof body.id !== 'string' || !UUID_RE.test(body.id)) {
      return json(res, 400, { error: 'bad_request' });
    }
    const { rows } = await pool.query(
      `update account_notices set cleared_at = now(), cleared_by = $3
        where id = $1 and workspace_id = $2 and kind = 'amend' and cleared_at is null returning id`,
      [body.id, ws, identity.userId]);
    return rows.length ? json(res, 200, { ok: true }) : json(res, 404, { error: 'not_found' });
  }

  const [state] = (await pool.query(
    `select w.ingest_disabled_at, a.suspend_kind, a.suspended_at, w.billing_account_id
       from workspaces w left join billing_accounts a on a.id = w.billing_account_id where w.id = $1`, [ws])).rows;
  if (!state) return json(res, 404, { error: 'not_found' });
  const { rows: notices } = await pool.query(
    `select id, kind, message, created_at from account_notices
      where cleared_at is null and (workspace_id = $1 or billing_account_id = $2)
      order by created_at desc limit 20`, [ws, state.billing_account_id]);
  return json(res, 200, {
    view_as: identity.viewAs ? { workspace_id: identity.viewAs.workspaceId, expires_at: identity.viewAs.expiresAt } : null,
    suspension: state.suspend_kind ? { kind: state.suspend_kind, since: new Date(state.suspended_at).toISOString() } : null,
    ingest_paused: Boolean(state.ingest_disabled_at),
    notices: notices.map((n) => ({ id: n.id, kind: n.kind, message: n.message, created_at: new Date(n.created_at).toISOString() })),
  });
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.on !== 'function') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 4096) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    return null;
  }
}
