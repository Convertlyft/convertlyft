import {
  CHANGE_MARKER_NOTE_MAX,
  computeMarkerVerdicts,
  createChangeMarker,
  getDb,
  hasControlChars,
  listChangeMarkers,
  type ChangeMarkerSource,
  type VerdictBlocker,
  type VerdictState,
} from '@convertlyft/db';
import { authErrorResponse, authenticateReader, authorizeSessionWorkspace } from '../../../lib/auth';
import { assertSameOrigin } from '../../../lib/same-origin';
import { renderVerdict, type RenderedVerdict } from '../../../lib/verdict-copy';
import { refuseArchived } from '../../../../../apps/web/kpi-sql.mjs';

/**
 * Change markers and their verdicts (CVL-77 / T2).
 *
 * GET is the reader model — member -> 200, cross-tenant -> 403 — because the
 * verdict is a read of the workspace's own funnel, exactly like the digest.
 *
 * POST is the workspace-level write this batch ships, and takes the same two
 * gates every other one takes: same-origin (the session cookie is SameSite=None
 * for the tracker) and the owner role. A read-only member gets 403.
 *
 * The wording is composed HERE, from the structured verdict, for the same
 * reason the digest's is: the panel stays a pure renderer and cannot invent a
 * claim (see lib/verdict-copy).
 *
 * NO WINDOW OR FILTER. A verdict is fixed by the marker's own date — the 7
 * whole days after it, against the 28 before it (CVL-921 S14). Accepting the section
 * filter bar's params would either no-op silently or promise a recomputation
 * over a range the verdict does not have (PRD A1 / panel-v2 H4).
 */

export interface ChangeRow extends RenderedVerdict {
  id: string;
  source: ChangeMarkerSource;
  state: VerdictState;
  blocker: VerdictBlocker | null;
  change_day: string;
  after_day: string;
}

export interface ChangesResponse {
  /** The clock the verdicts were read against — what makes "not over yet"
   *  reproducible rather than a property of whenever you opened the page. */
  as_of: string;
  markers: ChangeRow[];
}

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'changes:read');
  if (!auth.ok) return authErrorResponse(auth);

  const db = (await getDb()).rawDriver();
  const asOf = new Date().toISOString();
  const markers = await listChangeMarkers(db, auth.workspaceId);
  // CVL-582 S17c GATE: a day after in an archived month is said, not counted as zero (no read for a day in the last year).
  const archived = (day: string) => refuseArchived((sql, p) => db.query<Record<string, unknown>>(sql, p), auth.workspaceId, day, day)
    .then(() => false, (error: { code?: string }) => { if (error?.code === 'archived') return true; throw error; });
  const verdicts = await computeMarkerVerdicts(db, auth.workspaceId, markers, asOf, archived);

  const body: ChangesResponse = {
    as_of: asOf,
    markers: verdicts.map((verdict) => ({
      id: verdict.marker.id,
      source: verdict.marker.source,
      state: verdict.state,
      blocker: verdict.blocker,
      change_day: verdict.change_day,
      after_day: verdict.after_day,
      ...renderVerdict(verdict),
    })),
  };
  return Response.json(body);
}

export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'tasks');
  if (!authz.ok) return authErrorResponse(authz);

  // One click is the whole contract: an empty body is a valid marker.
  let body: { note?: unknown } = {};
  try {
    body = ((await req.json()) as typeof body) ?? {};
  } catch {
    body = {};
  }
  if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') {
    return Response.json({ error: 'note must be text' }, { status: 400 });
  }
  const trimmed = typeof body.note === 'string' ? body.note.trim() : '';
  if (trimmed.length > CHANGE_MARKER_NOTE_MAX) {
    return Response.json(
      { error: `note must be ${CHANGE_MARKER_NOTE_MAX} characters or fewer` },
      { status: 400 },
    );
  }
  // CVL-25 / M4: a NUL in the note 500'd the insert. Line breaks stay legal —
  // a note is allowed to be more than one line; control characters are not.
  if (hasControlChars(trimmed)) {
    return Response.json({ error: 'note must not contain control characters' }, { status: 400 });
  }

  const db = (await getDb()).rawDriver();
  const marker = await createChangeMarker(db, authz.workspaceId, {
    markedAt: new Date().toISOString(),
    note: trimmed.length > 0 ? trimmed : null,
    source: 'button',
  });
  return Response.json(marker, { status: 201 });
}
