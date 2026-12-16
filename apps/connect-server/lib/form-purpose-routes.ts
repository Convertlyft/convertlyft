/**
 * THE PAGE TYPES ROOM'S FORMS (Page types epic, slice PT25).
 *
 *   GET  /connect/page-types/forms         ?ws                 every distinct form of the site, under the pages
 *                                                              that hold it (any member: the room shows them)
 *   POST /connect/page-types/form-purpose  {ws, id, purpose}   the one-click correction: Confirmed, set by you
 *                                                              or a teammate; purpose null puts the form back to
 *                                                              the estimate. {ws, id, undo: true, expect}: the toast's
 *                                                              Undo, exactly as it was, who set it included. `tasks`.
 *
 * The store half is packages/db/src/page-types/form-store.ts. Every path is two segments under /connect
 * (staging/api/connect/[provider]/[action].mjs matches exactly two); OWNED is checked before a body is read.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { asDbDriver } from './ask-tools.ts';
import { listForms, setFormPurpose, undoFormPurpose } from '../../../packages/db/src/page-types/form-store.ts';
import { FORM_PURPOSES, type FormPurpose } from '../../../packages/db/src/page-types/forms.ts';

export interface FormPurposeRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const FORMS = '/connect/page-types/forms';
const SET = '/connect/page-types/form-purpose';
const OWNED: ReadonlySet<string> = new Set([`GET ${FORMS}`, `POST ${SET}`]);
const ID_RE = /^[0-9a-f]{64}$/;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleFormPurposeRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: FormPurposeRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (!OWNED.has(`${method} ${url.pathname}`)) return false;
  const body = method === 'POST' ? await deps.readJson(req) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
  const authz = await deps.requireRole(req, ws, method === 'GET' ? 'member' : 'tasks');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
  const db = asDbDriver(deps.store);

  if (method === 'GET') {
    json(res, 200, { forms: await listForms(db, ws) });
    return true;
  }

  const id = typeof body?.id === 'string' ? body.id : '';
  if (body?.undo === true) {
    const ex = (body.expect ?? {}) as Record<string, unknown>;
    const status = ['confirmed', 'estimated', 'needs_you', 'not_sorted'].includes(ex.status as string) ? (ex.status as 'confirmed') : null;
    const expected = ex.purpose === null || (FORM_PURPOSES as readonly string[]).includes(ex.purpose as string) ? (ex.purpose as FormPurpose | null) : undefined;
    if (!ID_RE.test(id) || !status || expected === undefined) { json(res, 400, { error: 'a form and what the change made are required' }); return true; }
    const done = await undoFormPurpose(db, ws, { id, expect: { status, purpose: expected } });
    if (done === 'not_found') { json(res, 404, { error: 'Nothing to undo there. Reload and look again.' }); return true; }
    if (done === 'changed') { json(res, 409, { error: 'That form was changed again since. Reload and look again.' }); return true; }
    json(res, 200, { restored: [id] });
    return true;
  }
  const purpose = body?.purpose === null ? null : (FORM_PURPOSES as readonly string[]).includes(body?.purpose as string) ? (body!.purpose as FormPurpose) : undefined;
  if (!ID_RE.test(id) || purpose === undefined) { json(res, 400, { error: 'a form and one of the form purposes are required' }); return true; }
  const actor = { kind: authz.role === 'owner' ? 'you' as const : 'teammate' as const, userId: authz.account.userId };
  const result = await setFormPurpose(db, ws, { ids: [id], purpose, actor });
  if (result.missing.length > 0) { json(res, 404, { error: 'That form is not on your site any more. Reload and look again.' }); return true; }
  json(res, 200, { changed: result.changed, was: result.was });
  return true;
}
