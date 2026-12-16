/**
 * Q51 — Settings → "Pages to mask / skip in recordings".
 *
 *   GET  /connect/recording-paths?ws=   the saved lists, the site's known pages
 *                                       (for the live preview), and whether
 *                                       this seat may change them   — member
 *   POST /connect/recording-paths       {ws, mask_paths?, skip_paths?, confirm?}
 *                                       a preview unless confirm: true — experiments
 *
 * THE ROLE IS THE SWAPS ROOM'S. The only other thing that writes
 * `tracker_config` is a swap save (swap-routes.ts), which takes the
 * `experiments` right: the Owner, or a seat the Owner gave that right. These
 * lists change what the same tag does, so they take the same right.
 *
 * Validation and the write are packages/db/src/recording-paths-store.ts, the
 * same function the MCP tool and its REST twin call.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { can } from '../../../packages/db/src/members.ts';
import { knownPaths, readRecordingPaths, setRecordingPaths } from '../../../packages/db/src/recording-paths-store.ts';
import { MAX_PATTERNS } from '../../../packages/db/src/recording-paths.ts';
import { readCapture, setCapture } from '../../../packages/db/src/capture-store.ts';
import { keyedTrackerSrc } from './snippet.ts';

export interface RecordingPathRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const PATH = '/connect/recording-paths';
/** Owner 2026-10-20 "Record every visit": GET the choice (member), POST {ws, capture, confirm?} (experiments). */
const CAPTURE_PATH = '/connect/capture';

function json(res: http.ServerResponse, status: number, body: unknown): void {
  // A settings read is re-read right after its own write: never cached.
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
  res.end(JSON.stringify(body));
}

export async function handleRecordingPathRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: RecordingPathRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') return false;
  if (url.pathname === CAPTURE_PATH) return handleCapture(req, res, url, method, deps);
  if (url.pathname !== PATH) return false;

  if (method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'workspace is required' }), true;
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return json(res, authz.status, { error: authz.error }), true;
    const [saved, known, [row]] = await Promise.all([
      readRecordingPaths(deps.store, ws),
      knownPaths(deps.store, ws),
      deps.store.query<{ public_key: string }>('SELECT public_key FROM workspaces WHERE id = $1', [ws]),
    ]);
    json(res, 200, {
      ...saved,
      known,
      may_edit: can(authz.membership, 'experiments'),
      max_patterns: MAX_PATTERNS,
      tag_src: row ? keyedTrackerSrc(row.public_key) : null,
    });
    return true;
  }

  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'workspace is required' }), true;
  const authz = await deps.requireRole(req, ws, 'experiments');
  if (!authz.ok) return json(res, authz.status, { error: authz.error }), true;
  const out = await setRecordingPaths(deps.store, ws, {
    mask_paths: body?.mask_paths,
    skip_paths: body?.skip_paths,
    confirm: body?.confirm === true,
  });
  json(res, out.status, out.body);
  return true;
}

/** The same right as the page lists: the choice changes what the same tag records. */
async function handleCapture(req: http.IncomingMessage, res: http.ServerResponse, url: URL, method: string, deps: RecordingPathRouteDeps): Promise<boolean> {
  if (method === 'GET') {
    const ws = deps.workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'workspace is required' }), true;
    const authz = await deps.requireRole(req, ws, 'member');
    if (!authz.ok) return json(res, authz.status, { error: authz.error }), true;
    json(res, 200, { capture: await readCapture(deps.store, ws), may_edit: can(authz.membership, 'experiments') });
    return true;
  }
  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'workspace is required' }), true;
  const authz = await deps.requireRole(req, ws, 'experiments');
  if (!authz.ok) return json(res, authz.status, { error: authz.error }), true;
  const out = await setCapture(deps.store, ws, { capture: body?.capture, confirm: body?.confirm === true });
  json(res, out.status, out.body);
  return true;
}
