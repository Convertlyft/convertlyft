import { createHash } from 'node:crypto';
import { gatePool } from '../_lib/gate.mjs';
import { json } from '../_lib/respond.mjs';
import { viewAsCookieHeader } from '../_lib/view-as.mjs';
import { signViewAs, viewAsKey } from '../_lib/view-as-token.mjs';

/**
 * GET /api/view-as/enter?code=… — the admin's one-time entry into a read-only
 * view of one workspace (admin module A7; decisions §4).
 *
 * The admin API wrote a view_as_grants row with the code's SHA-256; this
 * spends the code (once, before the grant expires), signs the view-as token
 * with VIEW_AS_SIGNING_KEY for the grant's remaining life, sets the host-only
 * `__Host-cvl_view_as` cookie, and sends the admin to that workspace. Any
 * failure says nothing about why: an unknown, spent or expired code look alike.
 */
export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-robots-tag', 'noindex');
  if ((req.method ?? 'GET') !== 'GET') {
    res.setHeader('allow', 'GET');
    return json(res, 405, { error: 'method not allowed' });
  }
  const code = new URL(req.url ?? '/', 'http://localhost').searchParams.get('code') ?? '';
  const key = viewAsKey();
  const pool = gatePool();
  if (!key || !pool || code.length < 20 || code.length > 100) return json(res, 403, { error: 'view_as_refused' });
  let grant;
  try {
    const hash = createHash('sha256').update(code).digest('hex');
    ({ rows: [grant] } = await pool.query(
      `update view_as_grants set entered_at = now()
        where entry_code_hash = $1 and entered_at is null and ended_at is null and expires_at > now()
        returning jti, actor_id, workspace_id, expires_at`, [hash]));
  } catch (error) {
    console.error('view-as entry failed (refused):', error?.message ?? error);
    return json(res, 403, { error: 'view_as_refused' });
  }
  if (!grant) return json(res, 403, { error: 'view_as_refused' });
  const expires = new Date(grant.expires_at);
  const token = signViewAs(
    { jti: grant.jti, actorId: grant.actor_id, workspaceId: grant.workspace_id, exp: Math.floor(expires.getTime() / 1000) },
    key);
  res.statusCode = 302;
  res.setHeader('set-cookie', viewAsCookieHeader(token, (expires.getTime() - Date.now()) / 1000));
  res.setHeader('location', `/app/?ws=${grant.workspace_id}`);
  return res.end();
}
