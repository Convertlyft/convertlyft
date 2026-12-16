import type { PgDriver } from './driver';

/**
 * CVL-79 / T4 — the action board's store.
 *
 * The board is DERIVED, not stored (see migration 0030). This module owns the
 * one table that is: where each row sits on the ladder, and the rows the owner
 * typed in themselves. Everything else — the error, the leak, the slow page —
 * is read live from the surface that already holds it.
 *
 * WHY THE LADDER IS DECLARED RATHER THAN DETECTED. Open -> Investigating ->
 * Fix in review -> Measuring -> Resolved is the draft's ladder, and four of its
 * five rungs describe work happening in a repository this product cannot see:
 * the Connect Layer (CVL-13) does not ship. So every transition here is the
 * owner saying where a row is, and nothing in this file infers one. The copy
 * that renders these rungs says so — a status that moved on its own would be a
 * claim about a capability that does not exist.
 *
 * It lives in its own module rather than in db.ts because db.ts is 589 lines
 * and already over the 500-line rule; callers reach these through the
 * sanctioned `rawDriver()` path, exactly as the digest and verdict queries do.
 */

/** The draft's ladder, in order. Stored as these keys; the words a reader sees
 *  are composed in apps/web/lib/board-copy. */
export const BOARD_STATUSES = [
  'open',
  'investigating',
  'fix_in_review',
  'measuring',
  'resolved',
] as const;

export type BoardStatus = (typeof BOARD_STATUSES)[number];

/** Where a row came from. It is a TAG on one queue, not a separate board:
 *  the whole point of the view is that an error and a funnel leak are the same
 *  kind of thing to a person deciding what to do this morning. */
export const BOARD_SOURCES = ['errors', 'digest', 'performance', 'you'] as const;

export type BoardSource = (typeof BOARD_SOURCES)[number];

/** Longest title the owner may type on a row of their own. Long enough for a
 *  real sentence, short enough that a board row stays a row — the same reason
 *  and the same length as a change marker's note. */
export const BOARD_TITLE_MAX = 200;

/** And the page it is on, when they name one. A path, not a URL. */
export const BOARD_PATH_MAX = 400;

export function isBoardStatus(value: unknown): value is BoardStatus {
  return typeof value === 'string' && (BOARD_STATUSES as readonly string[]).includes(value);
}

export function isBoardSource(value: unknown): value is BoardSource {
  return typeof value === 'string' && (BOARD_SOURCES as readonly string[]).includes(value);
}

export interface BoardItemRow {
  id: string;
  source: BoardSource;
  ref: string;
  title: string | null;
  path: string | null;
  status: BoardStatus;
  opened_at: string;
  status_changed_at: string;
}

const AT = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const COLUMNS =
  `id, source, ref, title, path, status, ` +
  `${AT('opened_at')} AS opened_at, ${AT('status_changed_at')} AS status_changed_at`;

/** Every stored row for ONE workspace — the statuses to overlay on the derived
 *  rows, and the owner's own rows, in a single read. */
export async function listBoardItems(
  db: PgDriver,
  workspaceId: string,
): Promise<BoardItemRow[]> {
  return db.query<BoardItemRow>(
    `SELECT ${COLUMNS} FROM board_items WHERE workspace_id = $1 ORDER BY opened_at DESC, id ASC`,
    [workspaceId],
  );
}

/**
 * Put a DERIVED row on a rung.
 *
 * Lazy by design: the row is created here, on the first status change, and
 * `opened_at` records when the board started tracking it — not when the
 * underlying error or finding first appeared, which the source itself knows
 * and the read path takes from there.
 *
 * `title` and `path` stay null: a derived row reads its words from the surface
 * that owns them, so a re-worded finding is re-worded on the board too.
 */
export async function setBoardStatus(
  db: PgDriver,
  workspaceId: string,
  source: Exclude<BoardSource, 'you'>,
  ref: string,
  status: BoardStatus,
  at: string,
): Promise<BoardItemRow> {
  const rows = await db.query<BoardItemRow>(
    `INSERT INTO board_items (workspace_id, source, ref, status, opened_at, status_changed_at)
     VALUES ($1, $2, $3, $4, $5::timestamptz, $5::timestamptz)
     ON CONFLICT (workspace_id, source, ref) DO UPDATE SET
       status = EXCLUDED.status,
       status_changed_at = EXCLUDED.status_changed_at
     RETURNING ${COLUMNS}`,
    [workspaceId, source, ref, status, at],
  );
  return rows[0]!;
}

/**
 * Move one of the owner's OWN rows along the ladder.
 *
 * Scoped by workspace and by `source = 'you'`, and it returns null rather than
 * throwing when nothing matched: a ref copied from another tenant is a miss,
 * never a cross-tenant write. The `you` guard matters on its own — this table
 * also holds derived rows, and without it a caller could reach one through the
 * path meant for typed ones, where no source is checked.
 *
 * The ref is compared as TEXT and never cast: a caller who sends nonsense gets
 * a miss and a 404, rather than a cast error and a 500.
 */
export async function setUserItemStatus(
  db: PgDriver,
  workspaceId: string,
  ref: string,
  status: BoardStatus,
  at: string,
): Promise<BoardItemRow | null> {
  const rows = await db.query<BoardItemRow>(
    `UPDATE board_items SET status = $3, status_changed_at = $4::timestamptz
     WHERE workspace_id = $1 AND source = 'you' AND ref = $2
     RETURNING ${COLUMNS}`,
    [workspaceId, ref, status, at],
  );
  return rows[0] ?? null;
}

/**
 * A row the owner typed.
 *
 * `ref` is minted here rather than taken from the caller, for the same reason
 * the change-marker route does not accept an id: a ref is what the one write
 * path addresses a row by, and a client that chooses it chooses which row it
 * is talking about.
 */
export async function createUserBoardItem(
  db: PgDriver,
  workspaceId: string,
  input: { title: string; path: string | null; at: string },
): Promise<BoardItemRow> {
  const rows = await db.query<BoardItemRow>(
    `INSERT INTO board_items
       (workspace_id, source, ref, title, path, status, opened_at, status_changed_at)
     VALUES ($1, 'you', gen_random_uuid()::text, $2, $3, 'open', $4::timestamptz, $4::timestamptz)
     RETURNING ${COLUMNS}`,
    [workspaceId, input.title, input.path, input.at],
  );
  return rows[0]!;
}
