import {
  BOARD_PATH_MAX,
  BOARD_TITLE_MAX,
  createUserBoardItem,
  getDb,
  isBoardSource,
  isBoardStatus,
  setUserItemStatus,
  type BoardSource,
  type BoardStatus,
} from '@convertlyft/db';
import { authErrorResponse, authenticateReader, authorizeSessionWorkspace } from '../../../lib/auth';
import { assertSameOrigin } from '../../../lib/same-origin';
import { withDeprecation } from '../../../lib/route-lock';
import { boardWindow, readBoard } from '../../../lib/board-read';

export type { BoardResponse } from '../../../lib/board-read';

/**
 * The action board (CVL-79 / T4) — the design draft's `tpl-issues`.
 *
 * GET is the reader model — member -> 200, cross-tenant -> 403 — because the
 * board is a read of the workspace's own errors and its own briefing.
 *
 * POST (add a row of your own) and PATCH (move a row along the ladder) are
 * workspace-level writes and take the same two gates every other one takes:
 * same-origin (the session cookie is SameSite=None for the tracker) and the
 * owner role. A read-only member gets 403.
 *
 * A WINDOW FOR THE ERRORS HALF, NO OTHER FILTER (owner decision Q6-A,
 * 2026-10-11, superseding the all-time rule this header used to state). Errors
 * are ranked over from/to — the last 30 days when neither is sent — and the
 * answer names the window. Briefing rows are the newest briefing and typed rows
 * are the owner's own, so neither is windowed. Errors the platform or an
 * installed app owns are listed in their own section after the site's own.
 * The read is `lib/board-read.ts`, shared with `cvl_board_list`.
 */

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'board:read');
  if (!auth.ok) return authErrorResponse(auth);

  const parsed = boardWindow(url.searchParams.get('from'), url.searchParams.get('to'));
  if (!parsed.ok) return Response.json({ error: parsed.error }, { status: 400 });
  const body = await readBoard(await getDb(), auth.workspaceId, parsed.window, new Date().toISOString());
  return Response.json(body);
}

/**
 * Type, length, and — the one the first cut missed — character set.
 *
 * A NUL byte in a title or a page is not a storage problem to be reported as
 * "something went wrong": Postgres rejects it as an encoding error thrown out
 * of the insert, so a user-supplied field became a 500 on a route where every
 * other bad title is a 400. The rest of the C0 range is the same class of
 * input — an ANSI escape stored verbatim is rendered straight into a table
 * cell — so the whole set is refused here, where the answer is already the
 * right one. Tab, newline and carriage return are deliberately left alone:
 * they are legal inside a sentence somebody typed.
 */
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) return null;
  if (CONTROL_CHARS.test(trimmed)) return null;
  return trimmed;
}

export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'tasks');
  if (!authz.ok) return authErrorResponse(authz);

  let body: { title?: unknown; path?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const title = text(body.title, BOARD_TITLE_MAX);
  if (title === null) {
    return Response.json(
      { error: `title must be text, ${BOARD_TITLE_MAX} characters or fewer` },
      { status: 400 },
    );
  }
  // The page is optional; anything that is not usable text is simply absent,
  // rather than a stored empty string that renders as a page nobody named.
  const path =
    body.path === undefined || body.path === null || body.path === ''
      ? null
      : text(body.path, BOARD_PATH_MAX);
  if (body.path !== undefined && body.path !== null && body.path !== '' && path === null) {
    return Response.json(
      { error: `page must be text, ${BOARD_PATH_MAX} characters or fewer` },
      { status: 400 },
    );
  }

  const created = await createUserBoardItem((await getDb()).rawDriver(), authz.workspaceId, {
    title,
    path,
    at: new Date().toISOString(),
  });
  return Response.json(created, { status: 201 });
}

export async function PATCH(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'tasks');
  if (!authz.ok) return authErrorResponse(authz);

  let body: { source?: unknown; ref?: unknown; status?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }
  if (!isBoardSource(body.source)) {
    return Response.json({ error: 'unknown source' }, { status: 400 });
  }
  if (typeof body.ref !== 'string' || body.ref.length === 0) {
    return Response.json({ error: 'ref is required' }, { status: 400 });
  }
  if (!isBoardStatus(body.status)) {
    return Response.json({ error: 'unknown status' }, { status: 400 });
  }
  const source: BoardSource = body.source;
  const ref: string = body.ref;
  const status: BoardStatus = body.status;
  const at = new Date().toISOString();
  const driver = (await getDb()).rawDriver();

  if (source === 'you') {
    const updated = await setUserItemStatus(driver, authz.workspaceId, ref, status, at);
    if (!updated) return Response.json({ error: 'row not found' }, { status: 404 });
    return Response.json({ source, ref, status });
  }

  // CVL-388 (quarantine 58): an error or a finding is marked in What to do now. Its board write had failed since
  // 0113 (a board row must carry a title; a derived row stores none), so it answers an honest 409 naming the
  // successor, with the route's Deprecation and Sunset, until the sunset turns it into a 410. Own rows ('you') work.
  return withDeprecation(
    Response.json(
      { error: 'moved', use: 'cvl_todo_mark', message: 'Errors and findings are marked in What to do now: use cvl_todo_mark (POST /api/tools/cvl_todo_mark).' },
      { status: 409 },
    ),
    'cvl_board_list',
  );
}
