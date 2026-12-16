/**
 * The dashboard's own two writes: how the owner handled a finding, and their
 * ticket board.
 *
 *   POST /connect/insights/mark   dismiss (ignored) · done (acted) · undo (open)
 *   POST /connect/insights/unmute [Unmute] a muted kind of finding (#5, 0271)
 *   GET  /connect/board           this workspace's tickets
 *   POST /connect/board           raise or refresh a ticket
 *   POST /connect/board/status    move it, archive it, restore it
 *   POST /connect/board/order     renumber a whole column, in the given order
 *   GET  /connect/board/activity  the board's own history, newest first
 *
 * EVERY WRITE ANSWERS WITH THE ROW IT WROTE (OBS-32 c). The browser used to
 * re-read the entire board after each one, because the SERVER owns the
 * history, the completed stamp and the archive and mirroring those rules in
 * the browser is how the two drift apart. Returning the row keeps that
 * property and costs one round trip instead of two.
 *
 * EVERY PATH IS UNDER /connect/ AND THAT IS LOAD-BEARING. staging/vercel.json
 * rewrites exactly three prefixes, and `/connect/:path*` is the only one that
 * reaches this service — a bare `/board` would answer locally and 404 in
 * staging, which is the worst way to find out.
 *
 * WHY HERE AND NOT apps/web/server.mjs. That service is read-only by
 * construction — its dispatcher never inspects `req.method`, it binds 127.0.0.1
 * with no auth of any kind, and its header says so. These routes write rows in
 * the production database, so they carry a real check.
 *
 * THERE IS NO SERVICE-WIDE GATE IN FRONT OF THIS FILE ANY MORE. `X-Owner-Token`
 * used to be applied once by the caller, and this header used to say "nothing
 * below re-checks it". That is deleted (`docs/DESIGN.md` §7.2), and every route
 * below now carries its OWN `requireRole` — writes at `owner`, reads at
 * `member`. A NEW ROUTE ADDED HERE WITHOUT THAT CALL IS OPEN. Its refusal cases
 * belong in this family's `*-authz.test.ts`.
 *
 * AND SINCE PHASE 2, EVERY ROUTE BELOW ALSO RESOLVES `(user, workspace) -> role`
 * (docs/DESIGN.md §7.2, lib/authz.ts). The shared secret is still in front and
 * is still fail-closed, but it says only that somebody holds the secret; it has
 * never said WHO, and every route here names a workspace it does not own. The
 * two checks are independent on purpose and the outer one is deleted only once
 * every route family in this service has the inner one.
 *
 *   writes  -> requireRole(..., 'tasks')   reads -> requireRole(..., 'member')
 *
 * `'tasks'` is a RIGHT (TEAM-INVITES §3.2): the Owner holds it implicitly, and a
 * seat holds it when the Owner ticked it. It used to be `'owner'`.
 *
 * TWO ROUTES CANNOT BE COVERED BY A PER-REQUEST CHECK and get a per-ROW one:
 * `GET /connect/board?scope=all` names no workspace at all, and
 * `POST /connect/board/order` lets EACH ARRAY ELEMENT name its own. Both used to
 * cross every tenant boundary in the database in a single request
 * (docs/design/AUTHZ-INVENTORY.md §1).
 *
 * Same contract as the brokered handler: answers `true` when it handled the
 * request, `false` when the path was not its own.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import {
  ACTIVITY_LIMIT,
  ACTIVITY_MAX,
  BOARD_SEVERITIES,
  BOARD_SOURCES,
  BOARD_STATUSES,
  readBoard,
  readBoardActivity,
  readBoardTicket,
  setBoardOrder,
  setBoardTicketState,
  upsertBoardTicket,
  type BoardSource,
  type BoardStatus,
} from './board-store.ts';
import { markInsight, unmuteRule } from '../../../packages/db/src/insight/store.ts';
import type { Authz, MemberWorkspaces, RequireRole } from './authz.ts';

export interface BoardRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 member-when-owner-required. */
  requireRole: RequireRole;
  /** The caller's own workspaces — the per-row scope for `?scope=all`. */
  memberWorkspaces: MemberWorkspaces;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The most cards one order write may renumber. A board column is tens of rows;
 *  this is only here so a malformed client cannot ask for an unbounded update. */
const MAX_ORDER = 500;

const str = (v: unknown, max = 300): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= max ? v : null;

/** Answer a refusal, and say `true` — the handler is done with this request. */
function refuse(res: http.ServerResponse, denied: Extract<Authz, { ok: false }>): true {
  json(res, denied.status, { error: denied.error });
  return true;
}

export async function handleBoardRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: BoardRouteDeps,
): Promise<boolean> {
  const { store, readJson, workspaceFrom, requireRole, memberWorkspaces } = deps;
  const path = url.pathname;
  const method = req.method ?? 'GET';

  if (path === '/connect/insights/mark' && method === 'POST') {
    const body = await readJson(req);
    const ws = workspaceFrom(url, body);
    if (!ws) return (json(res, 400, { error: 'bad_workspace' }), true);
    // BEFORE ANY FIELD VALIDATION, so a refusal reveals nothing about a
    // workspace the caller has no business knowing the shape of.
    const authz = await requireRole(req, ws, 'tasks');
    if (!authz.ok) return refuse(res, authz);
    const stableKey = str(body?.stableKey ?? body?.stable_key);
    if (!stableKey) return (json(res, 400, { error: 'bad_stable_key' }), true);
    // `resolved` and `regressed` are the ENGINE's words: they mean a number
    // moved, which is not the same claim as the owner pressing a button.
    const status = body?.status;
    if (status !== 'open' && status !== 'acted' && status !== 'ignored') {
      return (json(res, 400, { error: 'bad_status' }), true);
    }
    await markInsight(store, ws, stableKey, status);
    // Read back rather than assume. `markInsight` is a silent no-op for a key
    // this workspace does not have, and answering 200 to that would leave the
    // card showing a state the database never accepted.
    const [row] = await store.query<{ status: string }>(
      'select status from insights where workspace_id = $1 and stable_key = $2',
      [ws, stableKey],
    );
    if (!row) return (json(res, 404, { error: 'unknown_insight' }), true);
    return (json(res, 200, { stableKey, status: row.status }), true);
  }

  // #5 (0271): [Unmute] on a muted kind of finding. Same right as marking one,
  // because it undoes the owner's own hiding. 404 when nothing was muted.
  if (path === '/connect/insights/unmute' && method === 'POST') {
    const body = await readJson(req);
    const ws = workspaceFrom(url, body);
    if (!ws) return (json(res, 400, { error: 'bad_workspace' }), true);
    const authz = await requireRole(req, ws, 'tasks');
    if (!authz.ok) return refuse(res, authz);
    const ruleId = str(body?.ruleId ?? body?.rule_id, 100);
    if (!ruleId) return (json(res, 400, { error: 'bad_rule' }), true);
    if (!(await unmuteRule(store, ws, ruleId))) return (json(res, 404, { error: 'not_muted' }), true);
    return (json(res, 200, { ruleId, muted: false }), true);
  }

  if (path === '/connect/board' && method === 'GET') {
    // `scope=all` is the Tasks page's one board across the ACCOUNT, which names
    // the workspace on each card. It carries no `ws`, so the scope is the
    // caller's own memberships — never "every row in the table", which is what
    // it used to be. Anything else still has to name a valid workspace.
    if (url.searchParams.get('scope') === 'all') {
      const mine = await memberWorkspaces(req);
      if (!mine.ok) return refuse(res, mine);
      return (json(res, 200, { items: await readBoard(store, mine.workspaceIds) }), true);
    }
    const ws = workspaceFrom(url, null);
    if (!ws) return (json(res, 400, { error: 'bad_workspace' }), true);
    // A READ, so `member` is enough: the read-only role is a real role and this
    // is what it is for.
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    return (json(res, 200, { items: await readBoard(store, [ws]) }), true);
  }

  if (path === '/connect/board' && method === 'POST') {
    const body = await readJson(req);
    const ws = workspaceFrom(url, body);
    if (!ws) return (json(res, 400, { error: 'bad_workspace' }), true);
    const authz = await requireRole(req, ws, 'tasks');
    if (!authz.ok) return refuse(res, authz);
    const source = body?.source as BoardSource;
    if (!BOARD_SOURCES.includes(source)) return (json(res, 400, { error: 'bad_source' }), true);
    const ref = str(body?.ref);
    if (!ref) return (json(res, 400, { error: 'bad_ref' }), true);
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 300) return (json(res, 400, { error: 'bad_title' }), true);
    const severity = body?.severity == null ? null : String(body.severity);
    if (severity !== null && !(BOARD_SEVERITIES as readonly string[]).includes(severity)) {
      return (json(res, 400, { error: 'bad_severity' }), true);
    }
    const stableKey = str(body?.stableKey ?? body?.stable_key);
    // Migration 0113 enforces this too, but a 400 names the field that is wrong
    // where a constraint violation only says that something is.
    if ((source === 'insight') !== (stableKey !== null)) {
      return (json(res, 400, { error: 'bad_stable_key' }), true);
    }
    await upsertBoardTicket(store, ws, {
      source,
      ref,
      stableKey,
      title,
      body: typeof body?.body === 'string' ? body.body : null,
      path: typeof body?.path === 'string' ? body.path : null,
      severity,
      detail: Array.isArray(body?.detail) ? body.detail : [],
      metric: body?.metric ?? null,
      context: typeof body?.context === 'string' ? body.context : null,
    });
    // Read back, not assumed: the row's id, its opening history entry and its
    // joined workspace name are all the database's to say, and the browser
    // needed a second request to learn them.
    return (json(res, 200, { ok: true, source, ref, item: await readBoardTicket(store, ws, source, ref) }), true);
  }

  if (path === '/connect/board/status' && method === 'POST') {
    const body = await readJson(req);
    const ws = workspaceFrom(url, body);
    if (!ws) return (json(res, 400, { error: 'bad_workspace' }), true);
    const authz = await requireRole(req, ws, 'tasks');
    if (!authz.ok) return refuse(res, authz);
    const source = body?.source as BoardSource;
    if (!BOARD_SOURCES.includes(source)) return (json(res, 400, { error: 'bad_source' }), true);
    const ref = str(body?.ref);
    if (!ref) return (json(res, 400, { error: 'bad_ref' }), true);
    const status = body?.status as BoardStatus | undefined;
    if (status !== undefined && !BOARD_STATUSES.includes(status)) {
      return (json(res, 400, { error: 'bad_status' }), true);
    }
    const archived = body?.archived;
    if (archived !== undefined && typeof archived !== 'boolean') {
      return (json(res, 400, { error: 'bad_archived' }), true);
    }
    const moved = await setBoardTicketState(store, ws, { source, ref }, { status, archived });
    if (!moved.found) return (json(res, 404, { error: 'unknown_ticket' }), true);
    // WIRED ACROSS. Completing a ticket ticks its finding off on the What-to-do
    // card and reopening puts it back, so the two surfaces cannot tell the
    // owner different stories about the same thing. A ticket whose finding has
    // since left the register still moves — the owner's work does not depend on
    // the engine still listing it.
    if (moved.stableKey && (status === 'completed' || status === 'todo')) {
      await markInsight(store, ws, moved.stableKey, status === 'completed' ? 'acted' : 'open');
    }
    // AFTER markInsight, deliberately: the joined `insights` row is part of what
    // the board shows, so reading the ticket back before the tick-off would
    // hand the browser a row that is already one write out of date.
    return (json(res, 200, { ok: true, source, ref, item: await readBoardTicket(store, ws, source, ref) }), true);
  }

  if (path === '/connect/board/activity' && method === 'GET') {
    // OBS-42 (b). The Settings page called this "activity" while showing a
    // `localStorage` list of what ONE BROWSER had done — capped at 200, empty
    // until somebody used the Tasks page, gone on a cache clear. This is the
    // board's own server-stamped history instead, and nothing new is stored to
    // produce it.
    const raw = Number(url.searchParams.get('limit'));
    // A nonsense or absent limit falls back to the default rather than
    // refusing: this is a read, and an unreadable log helps nobody.
    const limit = Number.isInteger(raw) && raw > 0 ? Math.min(raw, ACTIVITY_MAX) : ACTIVITY_LIMIT;
    if (url.searchParams.get('scope') === 'all') {
      const mine = await memberWorkspaces(req);
      if (!mine.ok) return refuse(res, mine);
      return (json(res, 200, { items: await readBoardActivity(store, mine.workspaceIds, limit) }), true);
    }
    const ws = workspaceFrom(url, null);
    if (!ws) return (json(res, 400, { error: 'bad_workspace' }), true);
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    return (json(res, 200, { items: await readBoardActivity(store, [ws], limit) }), true);
  }

  if (path === '/connect/board/order' && method === 'POST') {
    // OBS-32 (a). One call renumbers ONE column, and the client sends the whole
    // of it — including the cards its own filters are hiding, which is the only
    // version of this that cannot silently reshuffle what the owner cannot see.
    const body = await readJson(req);
    const items = body?.items;
    // An empty list is refused rather than answered `moved: 0`: it is a client
    // bug, and a 200 would let the board report an order it never wrote.
    if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ORDER) {
      return (json(res, 400, { error: 'bad_items' }), true);
    }
    const parsed: Array<{ ws: string; source: string; ref: string }> = [];
    for (const raw of items) {
      const row = (raw ?? null) as Record<string, unknown> | null;
      // Each entry names its OWN workspace — the board is one board across the
      // account and a column can hold cards from more than one. `ws` must be
      // ON THE ENTRY: `workspaceFrom` would otherwise fall back to a `?ws=` in
      // the query string and apply one workspace to every row in the list.
      if (typeof row?.ws !== 'string') return (json(res, 400, { error: 'bad_items' }), true);
      const ws = workspaceFrom(url, row);
      const source = row?.source as BoardSource;
      const ref = str(row?.ref);
      if (!ws || !BOARD_SOURCES.includes(source) || !ref) {
        return (json(res, 400, { error: 'bad_items' }), true);
      }
      parsed.push({ ws, source, ref });
    }
    // THE PER-ROW CHECK. `requireRole` on "the request's workspace" has no
    // workspace to be about here — the request has as many as the client cared
    // to name. Every DISTINCT one has to pass on its own, and the first refusal
    // ends the request before `setBoardOrder` runs, so a payload that names one
    // workspace the caller does not own moves nothing at all rather than
    // partially succeeding.
    for (const ws of new Set(parsed.map((p) => p.ws))) {
      const authz = await requireRole(req, ws, 'tasks');
      if (!authz.ok) return refuse(res, authz);
    }
    // `moved` is counted from the rows the UPDATE actually touched, never from
    // the length of the request.
    return (json(res, 200, { ok: true, moved: await setBoardOrder(store, parsed) }), true);
  }

  return false;
}
