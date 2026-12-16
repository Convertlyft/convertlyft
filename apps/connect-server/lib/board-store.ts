/**
 * The ticket board, over `board_items` (0030 + 0113).
 *
 * This replaces a `localStorage` board that lived in one browser: a ticket now
 * survives a cleared cache, a second device and a colleague. Everything the
 * board needs that nothing else owns is stored; everything another table
 * already owns is JOINED, so the board cannot show a stale copy of a fact:
 *
 *   the workspace name   -> joined from `workspaces`
 *   the finding's wording-> joined from `insights` on (workspace_id, stable_key)
 *
 * What IS stored is the snapshot: the evidence rows and the primary numeric
 * claim as they were when the ticket was opened. That is a different fact from
 * today's numbers, and it is the one "then vs now" is a comparison of.
 *
 * The server owns the clock. History entries are stamped with `now()` here
 * rather than by the browser, so a machine with a wrong clock cannot put a
 * ticket's own history out of order.
 */

import type { PgDriver } from './connections-store.ts';

/** The board's columns, as the dashboard names them. */
export const BOARD_STATUSES = ['todo', 'inprogress', 'completed'] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];

/** Where a ticket came from. 'insight' is the weekly engine register; 'manual'
 *  is one the owner typed; the three surfaces are the older in-page cards. */
export const BOARD_SOURCES = ['insight', 'analytics', 'friction', 'health', 'manual'] as const;
export type BoardSource = (typeof BOARD_SOURCES)[number];

export const BOARD_SEVERITIES = ['broken', 'warn', 'info', 'win'] as const;

/** What each move is called in the ticket's own history. */
const MOVE_EVENT: Record<BoardStatus, string> = {
  todo: 'reopened',
  inprogress: 'started',
  completed: 'completed',
};

export interface BoardTicketInput {
  source: BoardSource;
  ref: string;
  stableKey?: string | null;
  title: string;
  body?: string | null;
  path?: string | null;
  severity?: string | null;
  detail?: unknown;
  metric?: unknown;
  context?: string | null;
}

const BOARD_SELECT = `
select b.id, b.workspace_id, b.source, b.ref, b.stable_key, b.title, b.body, b.path, b.status, b.severity,
       b.detail, b.metric, b.context, b.history, b.sort_order,
       b.opened_at, b.status_changed_at, b.completed_at, b.archived_at,
       w.name as ws_name,
       -- Live, never copied: a re-worded finding is re-worded on the board too,
       -- and a finding that no longer exists reads as null rather than as a
       -- confident stale headline.
       i.surface as insight_surface, i.status as insight_status, i.title as insight_title,
       -- When a weekly run last FOUND it (a run resolves every finding it does
       -- not find, insight/store.ts). A tick writes 'acted' itself, so on a Done
       -- task the status proves nothing; this date says whether a check ran since.
       i.last_seen_at as insight_last_seen
  from board_items b
  join workspaces w on w.id = b.workspace_id
  left join insights i
    on i.workspace_id = b.workspace_id and i.stable_key = b.stable_key
`;

// THE COLUMN'S OWN ORDER FIRST (OBS-32 a). sort_order is what a drag or a
// Move-up writes; it is 0 on every row nobody has ordered, so an untouched
// board falls straight through to the newest-first read it has always had.
// Never ORDER BY one column alone: two tickets raised in the same second would
// otherwise come back in a nondeterministic order and the board would reshuffle
// itself between reads.
const BOARD_ORDER = ' order by b.sort_order asc, b.opened_at desc, b.id';

interface BoardRow {
  id: string;
  workspace_id: string;
  source: string;
  ref: string;
  stable_key: string | null;
  title: string;
  body: string | null;
  path: string | null;
  status: string;
  severity: string | null;
  detail: unknown;
  metric: unknown;
  context: string | null;
  history: unknown;
  sort_order: number;
  opened_at: string;
  status_changed_at: string;
  completed_at: string | null;
  archived_at: string | null;
  ws_name: string;
  insight_surface: string | null;
  insight_status: string | null;
  insight_title: string | null;
  insight_last_seen: string | Date | null;
}

/**
 * One row as the board shows it. Shared so the READ and every WRITE's answer
 * are the same shape by construction — the store patches a moved ticket
 * straight in, and a write that answered a different shape would leave the
 * board holding a row the read could never produce.
 */
function project(r: BoardRow) {
  return {
    id: r.id,
    // The ticket's OWN workspace — a move has to be addressed to it, not to
    // whichever workspace the page happens to be looking at.
    ws: r.workspace_id,
    source: r.source,
    ref: r.ref,
    stableKey: r.stable_key,
    title: r.title,
    body: r.body,
    path: r.path,
    status: r.status,
    severity: r.severity,
    detail: r.detail ?? [],
    metric: r.metric,
    context: r.context,
    history: r.history ?? [],
    sortOrder: r.sort_order,
    createdAt: r.opened_at,
    statusChangedAt: r.status_changed_at,
    completedAt: r.completed_at,
    archivedAt: r.archived_at,
    wsName: r.ws_name,
    // Null means "the finding this came from is not in the register any more" —
    // said as an absence, never filled in from the ticket's own frozen copy.
    insight: r.insight_surface
      ? {
          surface: r.insight_surface,
          status: r.insight_status,
          title: r.insight_title,
          lastSeenAt: r.insight_last_seen == null ? null : new Date(r.insight_last_seen).toISOString(),
        }
      : null,
  };
}

export type BoardTicket = ReturnType<typeof project>;

/**
 * The tickets of a NAMED SET of workspaces — one for a single board, several
 * for the Tasks page's "seen across" board, which names the workspace on every
 * card.
 *
 * IT USED TO TAKE `string | null`, AND NULL MEANT EVERY WORKSPACE IN THE
 * DATABASE. `board-routes.ts` passed exactly that for `?scope=all`, a route
 * that carries no `ws` at all — so one request returned every tenant's tickets
 * (`docs/design/AUTHZ-INVENTORY.md` §1). The "seen across" board is real and is
 * kept; what is gone is the caller's ability to ask for a scope wider than the
 * one it can name. The list arrives already filtered to the caller's own
 * memberships, and an empty list is an empty board rather than a wildcard.
 */
export async function readBoard(
  db: PgDriver,
  workspaceIds: readonly string[],
): Promise<BoardTicket[]> {
  if (workspaceIds.length === 0) return [];
  const rows = await db.query<BoardRow>(
    `${BOARD_SELECT} where b.workspace_id = any($1::uuid[])${BOARD_ORDER}`,
    [workspaceIds],
  );
  return rows.map(project);
}

/** One ticket, read back after a write so the browser never has to mirror the
 *  server's rules for history, the completed stamp or the archive. */
export async function readBoardTicket(
  db: PgDriver,
  workspaceId: string,
  source: string,
  ref: string,
): Promise<BoardTicket | null> {
  const rows = await db.query<BoardRow>(
    `${BOARD_SELECT} where b.workspace_id = $1 and b.source = $2 and b.ref = $3`,
    [workspaceId, source, ref],
  );
  return rows[0] ? project(rows[0]) : null;
}

/**
 * Raise a ticket, or update the one already standing for the same thing.
 *
 * Idempotent on (workspace, source, ref): the What-to-do card can offer "raise
 * a ticket" every week without giving the owner five cards for one finding.
 * Re-raising REFRESHES the wording and the snapshot but never touches `status`,
 * `history` or the archive — a ticket already in progress stays in progress.
 */
export async function upsertBoardTicket(
  db: PgDriver,
  workspaceId: string,
  t: BoardTicketInput,
): Promise<void> {
  await db.exec(
    `insert into board_items (workspace_id, source, ref, stable_key, title, body, path,
        severity, detail, metric, context, status, history, opened_at, status_changed_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,'todo',
        jsonb_build_array(jsonb_build_object('at', to_char(now() at time zone 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'event', 'opened')),
        now(), now())
     -- A RE-RAISE MUST NEVER BLANK THE SNAPSHOT. The frozen evidence and metric
     -- are what "then vs now" compares, and migration 0113 calls them the whole
     -- point of the row. Raising the same finding from a card that happens to
     -- be holding a thinner copy of it would otherwise erase them, so every
     -- snapshot column only ever moves from nothing to something.
     on conflict (workspace_id, source, ref) do update set
        stable_key = coalesce(excluded.stable_key, board_items.stable_key),
        title      = excluded.title,
        body       = coalesce(excluded.body, board_items.body),
        path       = coalesce(excluded.path, board_items.path),
        severity   = coalesce(excluded.severity, board_items.severity),
        detail     = case when jsonb_array_length(excluded.detail) > 0
                          then excluded.detail else board_items.detail end,
        metric     = coalesce(excluded.metric, board_items.metric),
        context    = coalesce(excluded.context, board_items.context)`,
    [
      workspaceId, t.source, t.ref, t.stableKey ?? null, t.title, t.body ?? null, t.path ?? null,
      t.severity ?? null, JSON.stringify(t.detail ?? []), t.metric == null ? null : JSON.stringify(t.metric),
      t.context ?? null,
    ],
  );
}

/**
 * Move a ticket, archive it, or restore it. Answers the ticket's `stable_key`
 * when there was one to move, and `null` when the ticket does not exist — the
 * caller needs the difference to avoid claiming a write that did not land.
 */
export async function setBoardTicketState(
  db: PgDriver,
  workspaceId: string,
  where: { source: string; ref: string },
  next: { status?: BoardStatus; archived?: boolean },
): Promise<{ found: boolean; stableKey: string | null }> {
  const sets: string[] = [];
  // Every history append is collected and written ONCE. Postgres refuses two
  // assignments to the same column in one UPDATE, and both would read the same
  // pre-update `b.history` anyway, so a call that both moved and archived a
  // ticket would silently record only one of the two.
  const appends: string[] = [];
  const params: unknown[] = [workspaceId, where.source, where.ref];
  const entry = (ev: string) =>
    `jsonb_build_array(jsonb_build_object('at', to_char(now() at time zone 'UTC',` +
    ` 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'event', ${ev}))`;

  if (next.status) {
    params.push(next.status, MOVE_EVENT[next.status]);
    // Cast both: the event label is only ever used inside jsonb_build_object,
    // where Postgres has nothing to infer a parameter's type from and refuses
    // to prepare the statement at all.
    const s = `$${params.length - 1}::text`;
    const ev = `$${params.length}::text`;
    sets.push(`status = ${s}`);
    // Only a real move is stamped and recorded. Re-sending the status a ticket
    // already has is not an event, and a history full of non-moves is noise.
    sets.push(`status_changed_at = case when b.status <> ${s} then now() else b.status_changed_at end`);
    sets.push(
      `completed_at = case when ${s} = 'completed' then coalesce(b.completed_at, now()) else null end`,
    );
    // A card that CHANGED COLUMN goes to the top of the one it moved into.
    // Renumbering writes 0,1,2… so -1 is above everything, and it is corrected
    // by the very next order write. Without this the card would carry its old
    // column's index across and land in an arbitrary slot.
    sets.push(`sort_order = case when b.status <> ${s} then -1 else b.sort_order end`);
    appends.push(`case when b.status <> ${s} then ${entry(ev)} else '[]'::jsonb end`);
  }
  if (next.archived !== undefined) {
    // OBS-42 (b). Archiving and restoring were in the BROWSER's log and not in
    // the ticket's own history, so moving the activity feed onto the server
    // would have quietly lost them. Recorded here, and only when the archive
    // actually changed — `b.archived_at is null` says whether it did.
    params.push(next.archived, next.archived ? 'archived' : 'unarchived');
    const on = `$${params.length - 1}::boolean`;
    const ev = `$${params.length}::text`;
    sets.push(next.archived ? 'archived_at = coalesce(b.archived_at, now())' : 'archived_at = null');
    appends.push(`case when (b.archived_at is null) = ${on} then ${entry(ev)} else '[]'::jsonb end`);
  }
  if (appends.length > 0) {
    sets.push(`history = coalesce(b.history, '[]'::jsonb) || ${appends.join(' || ')}`);
  }
  if (sets.length === 0) return { found: false, stableKey: null };

  const rows = await db.query<{ stable_key: string | null }>(
    `update board_items b set ${sets.join(', ')}
      where b.workspace_id = $1 and b.source = $2 and b.ref = $3
     returning b.stable_key`,
    params,
  );
  return { found: rows.length > 0, stableKey: rows[0]?.stable_key ?? null };
}

/**
 * Renumber a column, in the order the client sent it.
 *
 * Takes a LIST rather than one row and an index, for two reasons that both come
 * from what this board is. It is ONE board across every workspace, so a column
 * legitimately holds cards belonging to different workspaces and each entry has
 * to name its own. And the board is FILTERED in the browser — by severity, by
 * source, by workspace — so the client sends the whole column including the
 * cards the owner cannot currently see; renumbering only the visible ones would
 * silently reshuffle the rest.
 *
 * Answers how many rows it actually moved. A ref that matches nothing is a miss
 * and is simply not counted — the caller must never be able to report a write
 * that did not land.
 */
export async function setBoardOrder(
  db: PgDriver,
  items: ReadonlyArray<{ ws: string; source: string; ref: string }>,
): Promise<number> {
  const rows = await db.query<{ id: string }>(
    `update board_items b set sort_order = v.pos
       from (select * from unnest($1::uuid[], $2::text[], $3::text[], $4::int[])
                    as t(ws, source, ref, pos)) v
      where b.workspace_id = v.ws and b.source = v.source and b.ref = v.ref
     returning b.id`,
    [items.map((i) => i.ws), items.map((i) => i.source), items.map((i) => i.ref), items.map((_, i) => i)],
  );
  return rows.length;
}

/**
 * THE ACTIVITY FEED — OBS-42 (b) / OBS-32 (f).
 *
 * It is not a new store. `board_items.history` is already an append-only audit
 * that THIS SERVICE stamps with `now()`, precisely so a client clock cannot put
 * it out of order; it was only ever read one ticket at a time in the drawer.
 * This reads it across the board, which is what an activity feed is.
 *
 * NOBODY IS NAMED. This predates Phase 2, when one shared secret was the
 * only actor it can distinguish — so every entry is attributed to `owner`, the
 * credential that made the write, and never to a person. That value is also
 * what stops the Settings page substituting whoever is signed in NOW for
 * whoever made a change months ago.
 *
 * `ord` is the entry's index inside its own ticket's history. The stamp has
 * one-second resolution, so opening a ticket and starting it in the same second
 * produce the same `at`; ordering by `ord` after it keeps one ticket's own
 * story in the order it happened rather than a coin flip.
 */
const ACTIVITY_SQL = `
select b.id as task_id, b.workspace_id, b.title, b.source, b.ref, w.name as ws_name,
       h.value->>'at' as at, h.value->>'event' as event
  from board_items b
  join workspaces w on w.id = b.workspace_id
  cross join lateral jsonb_array_elements(coalesce(b.history, '[]'::jsonb))
       with ordinality as h(value, ord)
 where b.workspace_id = any($1::uuid[])
 order by h.value->>'at' desc, b.opened_at desc, h.ord desc, b.id
 limit $2`;

interface ActivityRow {
  task_id: string;
  workspace_id: string;
  title: string;
  source: string;
  ref: string;
  ws_name: string;
  at: string;
  event: string;
}

/** How many entries one read may return, and the default when none is asked
 *  for. The old browser-local log kept 200; this keeps the same shape of
 *  promise rather than pretending the feed is unbounded. */
export const ACTIVITY_LIMIT = 200;
export const ACTIVITY_MAX = 1000;

/** Same scope rule as `readBoard`: a NAMED set of workspaces, never a wildcard. */
export async function readBoardActivity(
  db: PgDriver,
  workspaceIds: readonly string[],
  limit = ACTIVITY_LIMIT,
) {
  if (workspaceIds.length === 0) return [];
  const rows = await db.query<ActivityRow>(ACTIVITY_SQL, [workspaceIds, limit]);
  return rows.map((r) => ({
    at: r.at,
    event: r.event,
    // The field names the Settings page's audit list already reads.
    text: r.title,
    user: 'owner',
    taskId: r.task_id,
    ws: r.workspace_id,
    wsName: r.ws_name,
    source: r.source,
    ref: r.ref,
  }));
}
