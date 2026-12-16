import { readJsonBody } from './admin-guard.mjs';
import { BadInput } from './admin-reporting-writes.mjs';
import { json } from './respond.mjs';

/** Shared bits of the A5 admin routes: paging, the internal toggle, and the POST dispatcher. */

export function urlOf(req) {
  return new URL(req.url ?? '/', 'http://admin');
}

export function intParam(url, name, fallback, max) {
  const v = Number.parseInt(url.searchParams.get(name) ?? '', 10);
  return Number.isFinite(v) && v >= 1 ? Math.min(v, max) : fallback;
}

/** Q2: raw totals by default; `?internal=exclude` leaves internal accounts out. */
export function internalParam(url) {
  return url.searchParams.get('internal') === 'exclude' ? 'exclude' : 'include';
}

/**
 * POST { action, ... } → actions[action](ctx, body). 400 names the bad field, 404 for an
 * unknown action (a read-only role never gets here: adminRoute's gate). The action writes its own audit row.
 */
export async function dispatchPost(req, res, ctx, actions) {
  const body = await readJsonBody(req);
  if (!body || typeof body !== 'object') return json(res, 400, { error: 'bad_input', field: 'body' });
  const run = Object.hasOwn(actions, body.action) ? actions[body.action] : null;
  if (!run) return json(res, 404, { error: 'unknown_action' });
  try {
    const out = await run({ ...ctx, userAgent: req.headers?.['user-agent'] ?? null }, body);
    if (out && out.ok === false) return json(res, out.status ?? 409, { error: out.error });
    return json(res, 200, { ok: true, ...out });
  } catch (error) {
    if (error instanceof BadInput) return json(res, 400, { error: 'bad_input', field: error.field });
    throw error;
  }
}
