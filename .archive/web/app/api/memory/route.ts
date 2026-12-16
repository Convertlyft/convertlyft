import { forgetMemory, getDb, recallMemory, rememberMemory, MEMORY_KINDS, type MemoryKind } from '@convertlyft/db';
import { authErrorResponse, authenticateReader, authorizeSessionWorkspace } from '../../../lib/auth';
import { resolvePrincipal } from '../../../lib/principal';
import { assertSameOrigin } from '../../../lib/same-origin';

/**
 * CVL-199 / S23 — the per-workspace decision ledger, over HTTP.
 *
 * `GET` recalls, `POST` appends, `DELETE` forgets. Three methods on one path
 * because they are one resource; the MCP door mirrors GET and POST as
 * `cvl_recall` and `cvl_remember`.
 *
 * THE THREE DOORS ARE NOT THE SAME DOOR, and that is the whole auth design:
 *
 *   GET     `authenticateReader` with `memory:read` — a PAT, an `sk_` key or a
 *           session cookie, exactly like every other reader route, which is
 *           what puts it in the published PAT allowlist rather than beside it.
 *   POST    `resolvePrincipal` with `memory:write`. A write scope is not in
 *           `READ_SCOPES`, so a cookie or `sk_` credential cannot reach this by
 *           construction: it needs a minted PAT, and minting a write scope is
 *           already owner-only (`/api/tokens`). The agent is the writer here.
 *   DELETE  the SESSION only, owner role. Deleting a workspace's own history is
 *           a person's decision, and there is no credential an agent can be
 *           handed that erases what it previously concluded. That asymmetry is
 *           deliberate and is the ticket's criterion 5, not an oversight.
 *
 * NO WORKSPACE ARGUMENT ON ANY OF THEM. The workspace comes from the
 * credential, which is why none of these needs an ownership check of its own —
 * the same property `/api/funnels` (CVL-182) relies on.
 */

/** The one place the request body's shape is decided, so POST reads it once. */
interface RememberBody {
  kind?: unknown;
  statement?: unknown;
  receipt_id?: unknown;
  window_from?: unknown;
  from?: unknown;
  to?: unknown;
  window_to?: unknown;
}

function badRequest(error: string, code: string): Response {
  return Response.json({ error, code }, { status: 400 });
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'memory:read');
  if (!auth.ok) return authErrorResponse(auth);

  const kindParam = url.searchParams.get('kind');
  if (kindParam !== null && !MEMORY_KINDS.includes(kindParam as MemoryKind)) {
    // Naming the vocabulary beats naming the mistake: a caller that guessed
    // "note" can fix it from this sentence without opening the docs.
    return badRequest(`kind must be one of ${MEMORY_KINDS.join(', ')}`, 'unknown_kind');
  }

  const db = await getDb();
  const recalled = await recallMemory(db.rawDriver(), auth.workspaceId, {
    kind: (kindParam as MemoryKind | null) ?? undefined,
    since: url.searchParams.get('since'),
  });
  return Response.json(recalled);
}

export async function POST(req: Request): Promise<Response> {
  // BOTH WRITES ARE COOKIE-REACHABLE, so both carry the guard. POST is
  // ordinarily a PAT call, but `resolvePrincipal` accepts an owner session for
  // a write scope (see the header), and the moment a cookie can reach a write
  // a cross-site form can too. `68-csrf-coverage` is what noticed; it walks
  // every route and does not take a route's word for which credentials it
  // expects.
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const url = new URL(req.url);
  const auth = await resolvePrincipal(req, url, ['memory:write']);
  if (!auth.ok) return authErrorResponse(auth);

  let body: RememberBody;
  try {
    body = (await req.json()) as RememberBody;
  } catch {
    return badRequest('body must be JSON', 'bad_json');
  }

  const kind = str(body.kind);
  if (kind === null || !MEMORY_KINDS.includes(kind as MemoryKind)) {
    return badRequest(`kind must be one of ${MEMORY_KINDS.join(', ')}`, 'unknown_kind');
  }
  const statement = str(body.statement);
  if (statement === null) return badRequest('statement is required', 'statement_empty');

  const db = await getDb();
  const written = await rememberMemory(db.rawDriver(), {
    workspaceId: auth.workspaceId,
    kind: kind as MemoryKind,
    statement,
    receiptId: str(body.receipt_id),
    // Backlog 108: `from` / `to` like every other door; the old names still read.
    windowFrom: str(body.from) ?? str(body.window_from),
    windowTo: str(body.to) ?? str(body.window_to),
  });

  // The module's refusals carry their own codes and their own sentences, and
  // they are returned rather than flattened into one 400: "a finding needs a
  // receipt" and "that receipt is not yours" end in different next actions.
  if (!written.ok) return Response.json({ error: written.error, code: written.code }, { status: 400 });
  return Response.json({ id: written.id }, { status: 201 });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function DELETE(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  // Owner, and a session — not a scope. See the header: an agent may write to
  // this ledger and may never erase it.
  const authz = await authorizeSessionWorkspace(req, 'ai_spend');
  if (!authz.ok) return Response.json({ error: authz.error }, { status: authz.status });

  // No `id` forgets the whole ledger (the panel's "Forget everything"). An `id` that is there but
  // is not one — empty, spaces, malformed — is refused (CVL-400): it fell through to delete-all.
  const id = new URL(req.url).searchParams.get('id');
  if (id !== null && !UUID_RE.test(id)) return Response.json({ error: 'id must be a memory row id' }, { status: 400 });
  const db = await getDb();
  const deleted = await forgetMemory(db.rawDriver(), authz.workspaceId, id ?? undefined);
  // The count, not a boolean: "deleted 0" and "deleted 12" are different
  // answers and only one of them means the id was wrong.
  return Response.json({ deleted });
}
