/**
 * D13a — THE THREE THINGS THIS PRODUCT RECORDS ABOUT ITS OWN USE.
 *
 * Where a question started, which days the app was opened, and which feed
 * cards were approved. All three live in our own database (migration
 * 0158): no tag on the dashboard, first-party or third-party, so an owner's
 * behaviour is never sent to another company.
 *
 * WHY THE LABEL IS NOT A FIGURE. `entry` is one of seven fixed words. The rule
 * that the browser never supplies a number is untouched — a label off the list
 * is a 400 like any other invalid field, and the server, not the browser, sets
 * `mcp`.
 */
import type { PgDriver } from './connections-store.ts';

/**
 * Where a question started. Published so the route, the turn engine and the
 * tests all read one list — a label added here and nowhere else is a label the
 * CHECK constraint in 0158 will refuse, which is the failure we want.
 *
 * `mcp` is set by the SERVER, on the MCP door, and refused from a browser. It
 * is on the list so that NULL keeps exactly one meaning: saved before
 * recording began.
 */
export const ASK_ENTRIES = ['nav', 'home', 'feed', 'pane', 'pin', 'project', 'mcp'] as const;

export type AskEntry = (typeof ASK_ENTRIES)[number];

/** A label off the list, or null. Null for absent, wrong type and unknown
 *  alike: the caller decides whether "not said" is allowed, and this only
 *  decides whether what was said is a label. */
export function askEntryFrom(value: unknown): AskEntry | null {
  return typeof value === 'string' && (ASK_ENTRIES as readonly string[]).includes(value)
    ? (value as AskEntry)
    : null;
}

/**
 * Today's open, recorded once.
 *
 * Returns whether THIS call wrote the row. The dashboard records an open on
 * every load, so the second call of a day must be free and must not pretend it
 * recorded something — the denominator of the share is days, and a day counted
 * twice is a share that can exceed 1.
 */
export async function recordAppOpen(db: PgDriver, workspaceId: string, day: string): Promise<boolean> {
  const rows = await db.query<{ day: string }>(
    `insert into app_open_days (workspace_id, day) values ($1, $2::date)
     on conflict (workspace_id, day) do nothing
     returning day`,
    [workspaceId, day],
  );
  return rows.length > 0;
}

/** The days this workspace opened the app, as plain UTC dates. */
export async function readAppOpenDays(db: PgDriver, workspaceId: string): Promise<string[]> {
  const rows = await db.query<{ day: string }>(
    `select to_char(day, 'YYYY-MM-DD') as day from app_open_days
      where workspace_id = $1 order by day asc`,
    [workspaceId],
  );
  return rows.map((r) => r.day);
}

export interface FeedApproval {
  card: string;
  action: string;
  created_at: string;
}

/**
 * One approval made from a feed card, written only after the action succeeded.
 *
 * `card` is the id of the row the card was built from — `insight:<uuid>` or
 * `trip:<uuid>` — and the CHECK in 0158 throws on anything else rather than
 * storing an approval nobody can trace back to what was approved. The throw is
 * deliberate: a caller that has invented a card id has a bug, and a silent 0
 * rows would hide it.
 */
export async function recordFeedApproval(
  db: PgDriver,
  workspaceId: string,
  card: string,
  action: string,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `insert into ask_feed_approvals (workspace_id, card, action) values ($1, $2, $3) returning id`,
    [workspaceId, card, action],
  );
  return rows.length > 0;
}

export async function readFeedApprovals(db: PgDriver, workspaceId: string): Promise<FeedApproval[]> {
  return db.query<FeedApproval>(
    `select card, action,
            to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at
       from ask_feed_approvals
      where workspace_id = $1
      order by created_at desc`,
    [workspaceId],
  );
}
