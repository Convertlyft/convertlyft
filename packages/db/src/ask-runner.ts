/**
 * ASK'S TURN RUNNER — THE QUEUE (CVL-644, Ask S1; ADR 0002; the contract is ask-runner-contract.ts).
 *
 * Who calls what, and as which database role (migration 0529 grants exactly this):
 *   connect-server (cvl_dashboard)  enqueueTurn · turnSeat · readSteps · cancelTurn
 *   ask-worker     (cvl_ask_worker) claimNextStep · settleStep
 *
 * THE POOLER RULE (CVA-60). Production reaches Postgres through the 6543 pooler, where a session's state can stick to
 * a backend another client then uses. So nothing here sets a session variable or takes an advisory lock: the claim is
 * ONE statement (its row lock ends with it), and a settle is one short transaction that holds no lock across a model
 * or tool call — the work happens between the claim and the settle, outside any transaction.
 *
 * WHAT S1 DOES NOT DO (seams, see the contract header): reclaim a lease that expired (S2), make start idempotent on
 * client_turn_id (S2), take a step timeout per lane (S2: LEASE_SECONDS is a fixed tracer value until then).
 */
import type { PgDriver } from './driver';
import { carryFor } from './ask-conversations';
import {
  LEGACY_STATUS,
  PRIORITY,
  type TurnError,
  type AskPressCardView,
  type StepsResponse,
  type StepView,
  type StepVisible,
  type TurnState,
} from './ask-runner-contract';

/** How long a claim holds its step. A fixed tracer value; S2 replaces it with the lane's measured step timeout. */
export const LEASE_SECONDS = 300;
/**
 * How many times a step is claimed before its turn fails (review-1984 M1). A step whose lease ran out this many times
 * (it outran its lease, or killed its worker) is never claimed again: it ends failed, and its turn with it, so a
 * poison step neither loops forever nor pays for model calls forever.
 */
export const MAX_ATTEMPTS = 3;

export interface EnqueueInput {
  workspaceId: string;
  /** CVL-648: the member who asked (auth user id). Each step's credential is minted for this member only (0534). */
  memberId: string;
  page: string;
  question: string;
  clientTurnId: string;
  /** The new conversation's title (connect-server's ask-store titleFor, so the rail names it as The Chat does). */
  title: string;
  /**
   * S14 (CVL-667): carry on in this conversation instead of opening one. The caller has checked it is the asker's own
   * (ask-conversations.ts ownConversation); here it is locked, the turn takes the next place, and the first step carries
   * the earlier turns' short summary and the conversation's untrusted mark.
   */
  conversationId?: string | null;
  /**
   * CVL-770 S24 (design §9, Rev 2 M7): Apply was on for the site as the turn was queued. Carried as `press: true` in the
   * first step's input (every later step inherits it); the loop makes cards only for such a turn. Unset otherwise.
   */
  press?: boolean;
  /**
   * CVL-874 PR 2: the site's backup switch was on as the turn was queued (askBackupOnFor, read by the start route, never
   * from the body). Carried as `backup: true` in the first step's input; the loop runs the turn on its lanes' backups.
   */
  backup?: boolean;
}

/** A started turn, and the conversation it is in. */
export interface EnqueuedTurn { turnId: string; status: TurnState; conversationId: string }

/**
 * Open a conversation, its queued turn, and the turn's first step, in one transaction. IDEMPOTENT ON client_turn_id
 * (S2, 0544's unique index): a start the workspace already made with that id returns its turn and writes nothing.
 */
export async function enqueueTurn(db: PgDriver, input: EnqueueInput): Promise<EnqueuedTurn> {
  const turn = await enqueue(db, input, null);
  if (turn === 'taken') throw new Error(`enqueueTurn: client id ${input.clientTurnId} is another member's on this workspace`);
  if (turn === null || turn === 'not_found' || turn === 'closed') throw new Error(`enqueueTurn: conversation ${input.conversationId} not found or closed`);
  return turn;
}

/**
 * enqueueTurn under the workspace's open-turn cap (review-1984 M4): null when `openLimit` turns are already queued or
 * running. The count is taken inside the start's transaction after locking the workspace's row, so parallel starts
 * count one after another and never pass the cap together. A retried start returns its turn even at the cap.
 */
export async function enqueueTurnCapped(db: PgDriver, input: EnqueueInput, openLimit: number): Promise<EnqueuedTurn | null | 'not_found' | 'taken' | 'closed'> {
  return enqueue(db, input, openLimit);
}

/**
 * null: the open-turn cap. 'not_found': the conversation is not the member's own live one on the workspace (checked here
 * too, under its lock, not only by the caller: review-2085). 'taken': this client id is another member's start on the
 * workspace; its turn and conversation are never handed back (review-2085).
 */
async function enqueue(db: PgDriver, input: EnqueueInput, openLimit: number | null): Promise<EnqueuedTurn | null | 'not_found' | 'taken' | 'closed'> {
  // A retried start is the same member's: the client id is looked up with the member who sent it.
  const existing = async (tx: PgDriver) => (await tx.query<{ id: string; run_state: TurnState; conversation_id: string }>(
    `select id, run_state, conversation_id from ask_turns where workspace_id = $1 and client_turn_id = $2 and member_id = $3`,
    [input.workspaceId, input.clientTurnId, input.memberId],
  ))[0];
  const was = (row: { id: string; run_state: TurnState; conversation_id: string }): EnqueuedTurn =>
    ({ turnId: row.id, status: row.run_state, conversationId: row.conversation_id });
  return db.transaction(async (tx) => {
    // CVL-758 (owner Q107): the site's own days (its report zone), carried in the first step's input so the worker,
    // which holds no grant on workspaces, says today and every window in them.
    const [site] = await tx.query<{ zone: string | null }>(`select report_timezone as zone from workspaces where id = $1`, [input.workspaceId]);
    const siteZone = site?.zone ?? 'UTC';
    if (openLimit !== null) {
      // A short row lock for this transaction only (no advisory lock: the pooler rule). NO KEY UPDATE, never UPDATE
      // (review-1984 M5): it still serialises starts, and it never blocks the KEY SHARE lock every foreign-key insert
      // takes on workspaces (sessions, heatmap points, replays, errors), so ingest and Ask starts never wait on each other.
      await tx.query(`select 1 from workspaces where id = $1 for no key update`, [input.workspaceId]);
      const replay = await existing(tx);
      if (replay) return was(replay);
      const [open] = await tx.query<{ n: number }>(
        `select count(*)::int as n from ask_turns where workspace_id = $1 and run_state in ('queued', 'running')`, [input.workspaceId]);
      if ((open?.n ?? 0) >= openLimit) return null;
    }
    let convId: string;
    let position = 0;
    let carry: { earlier: string; untrusted: boolean } | null = null;
    if (input.conversationId) {
      // S14: the conversation's row lock (NO KEY UPDATE, as the workspace's above) puts parallel follow-ups in one
      // order, so each takes its own next place; the carry is read under it.
      const [conv] = await tx.query<{ id: string; closed: boolean }>(
        `select c.id, c.closed_at is not null as closed from ask_conversations c
          where c.id = $1 and c.workspace_id = $2 and not c.archived
            and exists (select 1 from ask_turns f where f.conversation_id = c.id and f.position = 0 and f.member_id = $3)
          for no key update of c`,
        [input.conversationId, input.workspaceId, input.memberId],
      );
      if (!conv) return 'not_found';
      // CVL-770 S24 (Q114): a closed conversation takes no follow-up; its cards could never be pressed.
      if (conv.closed) return 'closed';
      convId = conv.id;
      const [next] = await tx.query<{ n: number }>(
        `select coalesce(max(position) + 1, 0)::int as n from ask_turns where conversation_id = $1`, [convId]);
      position = next?.n ?? 0;
      carry = await carryFor(tx, convId);
      await tx.query(`update ask_conversations set updated_at = now() where id = $1`, [convId]);
    } else {
      const [conv] = await tx.query<{ id: string }>(
        `insert into ask_conversations (workspace_id, title) values ($1, $2) returning id`,
        [input.workspaceId, input.title],
      );
      convId = conv!.id;
    }
    const [turn] = await tx.query<{ id: string }>(
      `insert into ask_turns (conversation_id, workspace_id, position, question, client_turn_id, page, run_state, status, member_id, untrusted)
       values ($1, $2, $8, $3, $4, $5, 'queued', $6, $7, $9)
       on conflict (workspace_id, client_turn_id) where client_turn_id is not null do nothing
       returning id`,
      [convId, input.workspaceId, input.question, input.clientTurnId, input.page, LEGACY_STATUS.queued, input.memberId,
        position, carry?.untrusted ? true : null],
    );
    if (!turn) {
      // A start with this id already exists (a retried send, or a parallel one that committed first): that is the turn,
      // when it is this member's. A conversation opened for this one goes again; one carried on stays (it holds earlier
      // turns). Another member's start with the same id is never handed back (review-2085).
      if (!input.conversationId) await tx.query(`delete from ask_conversations where id = $1`, [convId]);
      const mine = await existing(tx);
      return mine ? was(mine) : 'taken';
    }
    // The first step's input: the question and page, and (S14) a follow-up's carried summary and untrusted mark.
    // CVL-758: a site not on UTC adds its zone; a UTC site's input is as before.
    const firstInput = { question: input.question, page: input.page, ...(siteZone !== 'UTC' ? { zone: siteZone } : {}), ...(carry ? { ...(carry.earlier ? { earlier: carry.earlier } : {}), untrusted: carry.untrusted } : {}), ...(input.press ? { press: true } : {}), ...(input.backup ? { backup: true } : {}) };
    await tx.query(
      `insert into ask_steps (turn_id, workspace_id, step_no, kind, priority, input)
       values ($1, $2, 1, 'question', $3, $4::jsonb)`,
      [turn!.id, input.workspaceId, PRIORITY.live, JSON.stringify(firstInput)],
    );
    return { turnId: turn!.id, status: 'queued' as const, conversationId: convId };
  });
}

/** S2: the turn this member already started on this workspace with this client id (a retried send), or null. Keyed on
 *  the member too (review-2085): another member's start is never handed back, nor its conversation. */
export async function turnByClientId(db: PgDriver, workspaceId: string, clientTurnId: string, memberId: string): Promise<EnqueuedTurn | null> {
  const [row] = await db.query<{ id: string; run_state: TurnState; conversation_id: string }>(
    `select id, run_state, conversation_id from ask_turns where workspace_id = $1 and client_turn_id = $2 and member_id = $3`,
    [workspaceId, clientTurnId, memberId]);
  return row ? { turnId: row.id, status: row.run_state, conversationId: row.conversation_id } : null;
}

/**
 * The workspace a runner turn belongs to and the member who asked it, or null (no such turn, or a turn The Chat wrote).
 * CVL-770: the routes serve a turn's steps and its cancel to its asker only (ask-runner-routes.ts seatOnTurn).
 */
export async function turnSeat(db: PgDriver, turnId: string): Promise<{ workspaceId: string; memberId: string | null } | null> {
  const [row] = await db.query<{ workspace_id: string; member_id: string | null }>(
    `select workspace_id, member_id from ask_turns where id = $1 and run_state is not null`,
    [turnId],
  );
  return row ? { workspaceId: row.workspace_id, memberId: row.member_id } : null;
}

export interface ClaimedStep {
  id: string;
  turn_id: string;
  workspace_id: string;
  step_no: number;
  kind: string;
  attempt: number;
  input: Record<string, unknown>;
}

/**
 * Claim the next queued step: live before background, then oldest, never one whose run_after (DB now()) is ahead, and
 * never one whose turn is no longer queued or running (a cancel that overlapped a settle can leave a queued step on a
 * cancelled turn; it is never run). One statement, so the row lock FOR UPDATE SKIP LOCKED takes lasts only as long as
 * the claim: two workers never get the same step, and neither waits on the other. It locks the STEP only (`of s`; the
 * turn's state is read, not locked), then moves the turn: the one lock order of this module, steps before the turn.
 */
export async function claimNextStep(db: PgDriver, workerId: string): Promise<ClaimedStep | null> {
  await failSpentSteps(db);
  const [step] = await db.query<ClaimedStep>(
    `with next as (
       select s.id from ask_steps s
        where ((s.status = 'queued' and s.run_after <= now())
               -- S2: a lease that ran out (its worker died, or was killed mid-step) is claimed again, attempt + 1, so
               -- every step runs at least once; settleStep drops the old holder's late save by (lease_owner, attempt).
               or (s.status = 'running' and s.lease_until < now() and s.attempt < $4))
          and exists (select 1 from ask_turns t where t.id = s.turn_id and t.run_state in ('queued', 'running'))
        order by s.priority, s.created_at, s.step_no
        limit 1
        for update of s skip locked
     ), claimed as (
       update ask_steps s
          set status = 'running', lease_owner = $1, lease_until = now() + make_interval(secs => $2),
              attempt = s.attempt + 1, started_at = now()
         from next where s.id = next.id
       returning s.id, s.turn_id, s.workspace_id, s.step_no, s.kind, s.attempt, s.input
     ), turn as (
       update ask_turns t set run_state = 'running', status = $3
         from claimed where t.id = claimed.turn_id and t.run_state = 'queued'
       returning t.id
     )
     select claimed.*, (select count(*) from turn) as moved from claimed`,
    [workerId, LEASE_SECONDS, LEGACY_STATUS.running, MAX_ATTEMPTS],
  );
  if (!step) return null;
  const { id, turn_id, workspace_id, step_no, kind, attempt, input } = step;
  return { id, turn_id, workspace_id, step_no, kind, attempt, input };
}

/**
 * Review-1984 M1: steps whose lease ran out on their last attempt end failed, with their turns (run_error 'failed'), a
 * few per claim. One statement; it locks the steps (SKIP LOCKED) before their turns, the module's one lock order.
 */
async function failSpentSteps(db: PgDriver): Promise<void> {
  await db.query(
    `with spent as (
       select s.id from ask_steps s
        where s.status = 'running' and s.lease_until < now() and s.attempt >= $1
        order by s.lease_until
        limit 16
        for update of s skip locked
     ), failed as (
       update ask_steps s set status = 'failed', outcome = 'failed', finished_at = now(),
              output = jsonb_build_object('error', 'attempts_exhausted', 'attempts', s.attempt)
         from spent where s.id = spent.id
       returning s.turn_id
     )
     update ask_turns t set run_state = 'failed', status = $2, run_error = 'failed'
       from failed where t.id = failed.turn_id and t.run_state in ('queued', 'running')`,
    [MAX_ATTEMPTS, LEGACY_STATUS.failed],
  );
}

export interface StepResult {
  /**
   * G6. `retried`: the step's reply was empty or failed a check, and the next step tries again (CVL-646); `stepped_up`:
   * it was tried again one lane up (CVL-650). Both finish the step (status done), like `ok`. Only `failed` fails the step
   * and its turn.
   */
  outcome: 'ok' | 'empty' | 'failed' | 'retried' | 'stepped_up';
  /**
   * The turn's answer, on the step that ends the turn (no `next`): written to ask_turns.answer (0533), where The Chat
   * keeps its answers and the steps read finds it. A failed turn may carry its part-answer (R3-8). Ignored on a step
   * that queues another.
   */
  answer?: string;
  /** The owner's one line for this step (G7: the visible trail); a 5a funnel draft rides on it (StepVisible). */
  visible: StepVisible | null;
  /** The research trail for this step (admin only). */
  output: unknown;
  /** Queue another step of the same turn (S3's loop). Absent: this step ends the turn. */
  next?: { kind: string; input: Record<string, unknown> };
  /** Why the turn ends early, when outcome is 'failed'. Defaults to 'failed'. */
  error?: TurnError;
}

/**
 * Save what a claimed step did, in one short transaction. Only the worker holding the lease, on the attempt it
 * claimed, can save it (false otherwise, and nothing changes). Then either the next step is queued — unless the turn
 * was cancelled meanwhile — or the turn is finished, unless it already was.
 */
/**
 * CVL-770 (owner, 3 Nov: "an interstitial is missing"): a reading step's line, written as it starts reading, in the words
 * settleStep will write when it ends, so the pane shows what Ask is doing for those 3-6 s. Only on the step's own lease,
 * while it runs; a failure here never stops the step.
 */
export async function noteStep(db: PgDriver, lease: { stepId: string; leaseOwner: string; attempt: number }, label: string): Promise<void> {
  await db.query(
    `update ask_steps set visible = $4::jsonb where id = $1 and lease_owner = $2 and attempt = $3 and status = 'running'`,
    [lease.stepId, lease.leaseOwner, lease.attempt, JSON.stringify({ label })],
  ).catch(() => undefined);
}

export async function settleStep(db: PgDriver, workerId: string, step: ClaimedStep, result: StepResult): Promise<boolean> {
  return db.transaction(async (tx) => {
    const status = result.outcome === 'failed' ? 'failed' : 'done';
    const saved = await tx.query<{ priority: number }>(
      `update ask_steps
          set status = $4, outcome = $5, visible = $6::jsonb, output = $7::jsonb, finished_at = now()
        where id = $1 and status = 'running' and lease_owner = $2 and attempt = $3
      returning priority`,
      [step.id, workerId, step.attempt, status, result.outcome,
        result.visible === null ? null : JSON.stringify(result.visible), JSON.stringify(result.output ?? null)],
    );
    if (saved.length === 0) return false;
    if (result.next && status === 'done') {
      await tx.query(
        `insert into ask_steps (turn_id, workspace_id, step_no, kind, priority, input)
         select $1, $2, $3, $4, $5, $6::jsonb
          where exists (select 1 from ask_turns where id = $1 and run_state = 'running')`,
        [step.turn_id, step.workspace_id, step.step_no + 1, result.next.kind, saved[0]!.priority, JSON.stringify(result.next.input)],
      );
      return true;
    }
    const final: TurnState = status === 'failed' ? 'failed' : 'done';
    // The answer rides the same statement that ends the turn: one write of the turn row, still after the step's. Named
    // only when there is one: the worker may write `answer` (0533) but not read it, so the SET never refers to it.
    const answer = typeof result.answer === 'string';
    await tx.query(
      `update ask_turns set run_state = $2, status = $3, run_error = $4${answer ? ', answer = $5' : ''}
        where id = $1 and run_state in ('queued', 'running')`,
      [step.turn_id, final, LEGACY_STATUS[final], final === 'failed' ? (result.error ?? 'failed') : null,
        ...(answer ? [result.answer] : [])],
    );
    return true;
  });
}

/**
 * Cancel a runner turn: the turn and every step still queued end `cancelled`. A step already running finishes, but
 * its save queues nothing after it (settleStep) and cannot reopen the turn. Returns the turn's state after the call
 * (unchanged when it was already final), or null when there is no such runner turn.
 *
 * LOCK ORDER: the queued steps first, then the turn — the order claimNextStep and settleStep take them, so a cancel
 * that meets a claim or a settle waits for it instead of deadlocking against it. A step a claim has locked makes the
 * cancel wait for that claim; once it commits the step is running, so the cancel leaves it to finish.
 */
export async function cancelTurn(db: PgDriver, turnId: string): Promise<TurnState | null> {
  return db.transaction(async (tx) => {
    await tx.query(
      `update ask_steps set status = 'cancelled', finished_at = now()
        where turn_id = $1 and status = 'queued'
          and exists (select 1 from ask_turns where id = $1 and run_state in ('queued', 'running'))`,
      [turnId],
    );
    const [turn] = await tx.query<{ run_state: TurnState }>(
      `update ask_turns set run_state = 'cancelled', status = $2
        where id = $1 and run_state in ('queued', 'running')
      returning run_state`,
      [turnId, LEGACY_STATUS.cancelled],
    );
    if (turn) return turn.run_state;
    const [now] = await tx.query<{ run_state: TurnState }>(
      `select run_state from ask_turns where id = $1 and run_state is not null`,
      [turnId],
    );
    return now?.run_state ?? null;
  });
}

const FINAL_STEP = new Set(['done', 'failed', 'cancelled']);

/** The owner's trail of one runner turn after `afterStep`, or null when there is no such runner turn. */
export async function readSteps(db: PgDriver, turnId: string, afterStep: number, reader: string | null = null): Promise<StepsResponse | null> {
  // run_error is written only by settleStep, from a typed TurnError.
  const [turn] = await db.query<{ run_state: TurnState; run_error: TurnError | null; answer: string | null }>(
    `select run_state, run_error, answer from ask_turns where id = $1 and run_state is not null`,
    [turnId],
  );
  if (!turn) return null;
  const iso = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  // The owner's columns only. input and output are the research trail and never leave through this read (G7).
  const steps = await db.query<StepView>(
    `select step_no, kind, status, visible, ${iso('created_at')} as created_at, ${iso('finished_at')} as finished_at
       from ask_steps where turn_id = $1 and step_no > $2 order by step_no`,
    [turnId, afterStep],
  );
  // CVL-770 S24 (S3a): the turn's press cards, display columns only. Stop leaves a pressed card `pressed` with its press
  // step cancelled (no mint can follow), and it reads as stopped here. A card still pressed or applying under a failed apply
  // turn (a worker that could not even settle it) reads unknown: never "Applying…" forever, never "not applied".
  const cards = await db.query<AskPressCardView>(
    `select p.id, p.turn_id, p.apply_turn_id, p.tool, p.args_digest,
            -- Orch's pass on #2159 (MEDIUM 2): a stranger's text read after the card was made still warns on it.
            case when p.why = 'untrusted' or exists (
                   select 1 from ask_turns x where x.conversation_id = p.conversation_id
                      and ((x.untrusted_at is not null and x.untrusted_at > p.proposed_at) or (x.untrusted is true and x.untrusted_at is null)))
                 then 'untrusted' else p.why end as why,
            p.writes,
            case when p.state = 'pressed' and a.run_state = 'cancelled' then 'cancelled'
                 when p.state in ('pressed', 'applying') and a.run_state = 'failed' then 'unknown' else p.state end as state,
            case when p.state = 'pressed' and a.run_state = 'cancelled' then 'stopped'
                 when p.state in ('pressed', 'applying') and a.run_state = 'failed' then 'worker_error' else p.result_code end as result_code,
            ${iso('p.proposed_at')} as proposed_at, ${iso('p.pressed_at')} as pressed_at, ${iso('p.finished_at')} as finished_at,
            coalesce(p.pressed_by = $2, false) as pressed_by_me
       from ask_presses p left join ask_turns a on a.id = p.apply_turn_id
      where p.turn_id = $1 or p.apply_turn_id = $1
      order by p.proposed_at, p.id`,
    [turnId, reader],
  );
  let cursor = afterStep;
  for (const s of steps) {
    if (s.step_no !== cursor + 1 || !FINAL_STEP.has(s.status)) break;
    cursor = s.step_no;
  }
  return {
    turn_id: turnId,
    status: turn.run_state,
    steps,
    cursor,
    error: turn.run_error ?? null,
    // CVL-646: written only by the step that ends the turn (settleStep); null until then, and for a turn that ended
    // with none ('' is the column's default, 0122).
    answer: turn.answer || null,
    cards,
  };
}
