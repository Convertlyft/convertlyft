import { ACCOUNT_SUSPENDED_MESSAGE, getDb } from '@convertlyft/db';
import { authenticateWorkspaceKey } from '../../../lib/auth';
import { accountSuspension } from '../../../lib/suspension';

/**
 * POST /api/sourcemaps — upload a source map for a release (docs/STORAGE.md
 * slice 3). Called from CI/build with the workspace SECRET key (not the public
 * key — source maps carry original source). Body: { release, file, map }.
 * Stores the map keyed by (workspace, release, file-basename) for server-side
 * symbolication. Public-key callers are rejected.
 */
export async function POST(req: Request): Promise<Response> {
  let body: { workspace_key?: unknown; release?: unknown; file?: unknown; map?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const key = typeof body.workspace_key === 'string' ? body.workspace_key : '';
  const auth = await authenticateWorkspaceKey(key);
  if (!auth.ok) return Response.json({ error: auth.error }, { status: auth.status });
  if (auth.keyType !== 'secret') {
    return Response.json({ error: 'source-map upload requires the secret key' }, { status: 403 });
  }
  // CVL-1090: a suspended account's secret key writes nothing, as at resolvePrincipal.
  if (await accountSuspension((await getDb()).rawDriver(), auth.workspace.id)) {
    return Response.json({ error: ACCOUNT_SUSPENDED_MESSAGE, code: 'account_suspended' }, { status: 403 });
  }

  const release = typeof body.release === 'string' ? body.release.trim() : '';
  const file = typeof body.file === 'string' ? body.file.trim() : '';
  const map = typeof body.map === 'string' ? body.map : '';
  if (!release || !file || !map) {
    return Response.json({ error: 'release, file and map are required' }, { status: 400 });
  }
  if (map.length > 20 * 1024 * 1024) {
    return Response.json({ error: 'source map too large' }, { status: 413 });
  }

  await (await getDb()).putSourceMap(auth.workspace.id, release, file, map);
  return Response.json({ ok: true }, { status: 201 });
}
