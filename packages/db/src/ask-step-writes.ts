/**
 * WRITE KEYS (CVL-645, Ask S2; ask_step_writes, 0544). Steps run at least once, so a write must go at most once: its
 * key is claimed BEFORE it leaves. Worker-side only (cvl_ask_worker); the dashboard pools never name this table.
 */
import type { PgDriver } from './driver';

/** S2: the idempotency key of one write a step sends (ask_step_writes, 0544). call_no counts the step's calls from 1. */
export interface WriteKey {
  turnId: string;
  workspaceId: string;
  stepNo: number;
  callNo: number;
  tool: string;
  attempt: number;
}

/**
 * Claim a write's key BEFORE the write leaves. 'send': the first time anyone claimed it, so send it. 'sent': an earlier
 * attempt of this step already claimed it (it was killed after, or while, sending), so the write must NOT go again; the
 * caller reads the target's state instead (S24's press cards check it). One statement, so a key claimed by a worker
 * that dies a moment later still counts: steps run at least once, writes at most once.
 */
export async function claimWriteKey(db: PgDriver, key: WriteKey): Promise<'send' | 'sent'> {
  const rows = await db.query<{ call_no: number }>(
    `insert into ask_step_writes (turn_id, workspace_id, step_no, call_no, tool, attempt)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (turn_id, step_no, call_no) do nothing
     returning call_no`,
    [key.turnId, key.workspaceId, key.stepNo, key.callNo, key.tool, key.attempt],
  );
  return rows.length > 0 ? 'send' : 'sent';
}

