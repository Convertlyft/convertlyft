/**
 * THE QUEUE ASK PUTS OUTWARD-FACING WORK INTO (migration 0144, design D3).
 *
 * A proposal card lives on the turn that offered it and is gone when the thread
 * reopens — deliberately, so a spend button cannot surface days later priced
 * against a different day's ceiling. That is right for an OFFER. It is wrong
 * for a request the owner has already made: "open the pull request", said on
 * Tuesday, should still be runnable on Wednesday, and asking again is the
 * product forgetting rather than being careful.
 *
 * THE ROW RECORDS INTENT, NEVER A CREDENTIAL. Running one calls the same
 * owner-gated route the product's own button calls, from the owner's own
 * session. The queue changes WHEN the press happens; it never changes who is
 * pressing. A queue that executed by itself would have to hold an authority
 * this seat deliberately does not have.
 */
import type { PgDriver } from './driver';

/**
 * WHAT MAY BE QUEUED — a fixed menu, for the same reason the proposal card has
 * one. The model picks a NAME; the server owns what the name does. A queue that
 * accepted free text would be a queue that accepted instructions.
 */
export const QUEUEABLE_ACTIONS = ['push-snippet'] as const;
export type QueueableAction = (typeof QUEUEABLE_ACTIONS)[number];

export function isQueueableAction(value: unknown): value is QueueableAction {
  return typeof value === 'string' && (QUEUEABLE_ACTIONS as readonly string[]).includes(value);
}

export interface QueuedActionRow {
  id: string;
  action: string;
  args: Record<string, unknown>;
  status: 'queued' | 'done' | 'failed' | 'cancelled';
  summary: string | null;
  outcome: string | null;
  created_at: string;
}

const COLUMNS = `id, action, args, status, summary, outcome,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at`;

/**
 * Queue one, or return the one already waiting.
 *
 * IDEMPOTENT ON (workspace, action) WHILE QUEUED, because a turn that asks
 * twice — or an owner who asks on Tuesday and again on Wednesday — means one
 * pull request, not two. Without this the queue grows a row per mention and the
 * owner is handed a list of duplicates to sort out.
 */
export async function queueAction(
  db: PgDriver,
  workspaceId: string,
  action: QueueableAction,
  args: Record<string, unknown>,
  summary: string,
): Promise<{ id: string; alreadyQueued: boolean }> {
  const existing = await db.query<{ id: string }>(
    `SELECT id FROM queued_actions
      WHERE workspace_id = $1 AND action = $2 AND status = 'queued'
      ORDER BY created_at ASC LIMIT 1`,
    [workspaceId, action],
  );
  if (existing[0]) return { id: existing[0].id, alreadyQueued: true };

  const rows = await db.query<{ id: string }>(
    `INSERT INTO queued_actions (workspace_id, action, args, summary)
     VALUES ($1, $2, $3::jsonb, $4) RETURNING id`,
    [workspaceId, action, JSON.stringify(args ?? {}), summary],
  );
  return { id: rows[0]!.id, alreadyQueued: false };
}

/** What is still waiting. */
export async function listQueued(db: PgDriver, workspaceId: string): Promise<QueuedActionRow[]> {
  return db.query<QueuedActionRow>(
    `SELECT ${COLUMNS} FROM queued_actions
      WHERE workspace_id = $1 AND status = 'queued'
      ORDER BY created_at ASC`,
    [workspaceId],
  );
}

/**
 * Record what happened after the owner ran one.
 *
 * SCOPED BY WORKSPACE AND BY `status = 'queued'`. The workspace predicate is
 * the usual tenancy rule; the status predicate stops a double-submit marking a
 * row twice and overwriting the first outcome with the second.
 */
export async function settleQueued(
  db: PgDriver,
  workspaceId: string,
  id: string,
  status: 'done' | 'failed' | 'cancelled',
  outcome: string,
): Promise<QueuedActionRow | null> {
  const rows = await db.query<QueuedActionRow>(
    `UPDATE queued_actions
        SET status = $3, outcome = $4, executed_at = now()
      WHERE workspace_id = $1 AND id = $2 AND status = 'queued'
      RETURNING ${COLUMNS}`,
    [workspaceId, id, status, outcome],
  );
  return rows[0] ?? null;
}
