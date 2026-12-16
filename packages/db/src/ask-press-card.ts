/**
 * CVL-770 item 5 (S24) P1 — THE PRESS AND CLOSE ROUTES' DATABASE SIDE (design final 3 Nov: Rev 2 M4, owner Q114). The
 * connect pool (cvl_dashboard) never writes `ask_presses`: it reads the card's display columns only (0560's column
 * grant: never `args`, `session_ref`, `token_id`, `apply_step_id` or `sent_at`) and moves it only through 0560's
 * SECURITY DEFINER functions, `ask_press_card` and `ask_close_conversation`.
 */
import type { PgDriver } from './driver';

/** A card as the press route reads it first: whose, which site, which tool, what was shown, where it stands. */
export interface PressCardRow {
  workspace_id: string;
  member_id: string | null;
  tool: string;
  args_digest: string;
  state: string;
  pressed_by: string | null;
  apply_turn_id: string | null;
}

/** ask_press_card's answers (0560, review of #2141), plus `limit`: the site's open-turn cap, checked first. */
export type PressCode =
  | 'ok' | 'replay' | 'expired' | 'not_pressable' | 'conversation_closed' | 'digest_mismatch'
  | 'not_found' | 'seat_removed' | 'right_removed' | 'account_suspended' | 'bad_request' | 'limit';

export async function readPressCard(db: PgDriver, cardId: string): Promise<PressCardRow | null> {
  const [row] = await db.query<PressCardRow>(
    `select workspace_id, member_id, tool, args_digest, state, pressed_by, apply_turn_id from ask_presses where id = $1`,
    [cardId],
  );
  return row ?? null;
}

/**
 * The press, under the site's open-turn cap: the apply turn it queues counts like any question (OPEN_TURNS_PER_WORKSPACE).
 * One transaction, in start's lock order (the workspace row, then ask_press_card's conversation, then its card), so a
 * press never deadlocks with a start or a close (probe on a real Postgres, CVL-770, 3 Nov).
 */
export async function pressCardCapped(db: PgDriver, input: {
  workspaceId: string; cardId: string; memberId: string; digest: string; question: string; sessionRef: string | null; openLimit: number;
}): Promise<{ code: PressCode; applyTurnId: string | null }> {
  return db.transaction(async (tx) => {
    await tx.query(`select 1 from workspaces where id = $1 for no key update`, [input.workspaceId]);
    const [open] = await tx.query<{ n: number }>(
      `select count(*)::int as n from ask_turns where workspace_id = $1 and run_state in ('queued', 'running')`, [input.workspaceId]);
    if ((open?.n ?? 0) >= input.openLimit) return { code: 'limit' as const, applyTurnId: null };
    const [row] = await tx.query<{ code: PressCode; apply_turn_id: string | null }>(
      `select code, apply_turn_id from ask_press_card($1, $2, $3, $4, $5)`,
      [input.cardId, input.memberId, input.digest, input.question, input.sessionRef],
    );
    return { code: row?.code ?? 'not_found', applyTurnId: row?.apply_turn_id ?? null };
  });
}

/** The pane closed (owner Q114 (b)): the asker's own conversation closes and its open cards expire. */
export async function closeConversation(db: PgDriver, conversationId: string, memberId: string): Promise<'closed' | 'not_found'> {
  const [row] = await db.query<{ code: string }>(`select ask_close_conversation($1, $2) as code`, [conversationId, memberId]);
  return row?.code === 'closed' ? 'closed' : 'not_found';
}
