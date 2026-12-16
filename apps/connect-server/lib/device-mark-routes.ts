/**
 * "MARK THIS DEVICE AS MINE" (docs/design/errors-room-2026-09-25.md §9.4, Q10; Task 5) — the HTTP door.
 *
 *   GET    /connect/errors/device-marks ?ws          the workspace's standing marks (member)
 *   POST   /connect/errors/device-marks {ws, label}  mint one: the mark and its link (tasks)
 *   DELETE /connect/errors/device-marks ?ws&id       revoke one (tasks)
 *
 * The link is `https://<the saved site host>/#cvl_mark=<token>`: opened on a device, the tag on the
 * site keeps the token in THAT origin's storage and sends it with every event, and ingest counts
 * that device as the owner's own (`packages/db/src/device-marks.ts` says why a cookie could not). It
 * is shown once, in the POST answer; the list never carries a token. The spec asks for "a link or
 * QR" (Q10): this is the link, and there is deliberately no QR (controller ruling, fix round 1) — no
 * QR library is a dependency of this repository, and no copy anywhere promises one.
 *
 * Reads at `member`, writes at `tasks`, like the triage routes beside it (`errors-routes.ts`): a mark
 * takes a device's visits out of the workspace's counts, so a seat that cannot triage an issue cannot
 * make one vanish either. TWO SEGMENTS DEEP, so production routes it through
 * `staging/api/connect/[provider]/[action].mjs` exactly as it routes Task 8's paths. It answers its
 * one exact path and nothing else, and it is mounted ahead of `handleErrorsRoute`, so no sibling
 * reads a request body meant for it.
 *
 * No IP addresses: a device is recognised by its mark, never by where a request came from.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { asDbDriver } from './ask-tools.ts';
import {
  createDeviceMark,
  deviceMarkSecret,
  listDeviceMarks,
  revokeDeviceMark,
} from '../../../packages/db/src/device-marks.ts';
import { hostOf } from '../../../packages/db/src/error-owner.ts';

export interface DeviceMarkRouteDeps {
  store: PgDriver;
  /** For the token's signature: `CVL_DEVICE_MARK_SECRET`, else `CONNECT_STATE_SECRET`, read per request. */
  env: Record<string, string | undefined>;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const PATH = '/connect/errors/device-marks';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The saved site address's own host, exactly as saved (www or not) — the origin whose storage keeps the mark. */
function siteHostOf(siteUrl: string | null | undefined): string | null {
  const s = typeof siteUrl === 'string' ? siteUrl.trim() : '';
  return s ? hostOf(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`) : null;
}

export async function handleDeviceMarkRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: DeviceMarkRouteDeps,
): Promise<boolean> {
  if (url.pathname !== PATH) return false;
  const method = req.method ?? 'GET';
  const db = asDbDriver(deps.store);

  if (method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    json(res, 200, { marks: await listDeviceMarks(db, ws) });
    return true;
  }

  if (method === 'DELETE') {
    const ws = deps.workspaceFrom(url, null);
    const id = url.searchParams.get('id');
    if (!ws || !id || !UUID_RE.test(id)) { json(res, 400, { error: 'workspace and a real mark id are required' }); return true; }
    const authz = await deps.requireRole(req, ws, 'tasks');
    if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
    if (!(await revokeDeviceMark(db, ws, id, new Date().toISOString()))) { json(res, 404, { error: 'no such mark' }); return true; }
    json(res, 200, { revoked: true });
    return true;
  }

  if (method !== 'POST') return false;
  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
  const authz = await deps.requireRole(req, ws, 'tasks');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }

  const secret = deviceMarkSecret(deps.env);
  if (!secret) { json(res, 503, { error: 'Marking a device is not available yet.' }); return true; }
  const [row] = await db.query<{ site_url: string | null }>(`SELECT site_url FROM workspaces WHERE id = $1`, [ws]);
  const host = siteHostOf(row?.site_url);
  if (!host) {
    json(res, 409, { error: 'Add your site address first. The link opens your own site, so we need to know where it is.' });
    return true;
  }
  const { mark, token } = await createDeviceMark(db, ws, { label: body?.label, createdBy: authz.account.userId, secret });
  json(res, 200, { mark, link: `https://${host}/#cvl_mark=${token}` });
  return true;
}
