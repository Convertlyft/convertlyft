/**
 * D6 / D7 — AN ANSWER WORTH KEEPING, AND WHEN IT IS WORTH RUNNING AGAIN.
 *
 * A pin keeps the QUESTION. The numbers under it are worth re-reading rather
 * than remembering, so the full turn runs again — but only when there is new
 * data to run it over. Paying twice for an identical answer is exactly what
 * this exists to avoid, and the Emberline workspace (silent for 27 days) is
 * why: every press of every pin there would have bought the same sentence.
 *
 * FRESHNESS IS READ FROM STORED ROWS AND NOTHING ELSE. The workspace's newest
 * event `received_at` against this pin's own `last_run_at`, both out of the
 * database. Not a caller's clock, not the model's opinion — a turn that
 * decides whether to spend money has to decide it on facts it can re-read.
 */
import type { PgDriver } from './connections-store.ts';

/**
 * HOW LONG A CLAIM LIVES.
 *
 * A re-run takes the pin by stamping `run_started_at`; a second press while
 * one is in flight sees the claim and starts nothing. Five minutes because a
 * turn that has not finished in five minutes is not going to — and a claim
 * that never expired would wedge a pin forever the first time a process died
 * mid-run, which is a worse failure than one duplicate turn.
 */
export const CLAIM_MINUTES = 5;

export interface PinRow {
  id: string;
  project_id: string | null;
  prompt: string;
  page: string | null;
  range_key: string | null;
  conversation_id: string;
  last_turn_id: string | null;
  last_run_at: string | null;
  run_started_at: string | null;
  created_at: string;
}

export interface NewPin {
  prompt: string;
  page?: string | null;
  rangeKey?: string | null;
  projectId?: string | null;
}

const SELECT = `id, project_id, prompt, page, range_key, conversation_id, last_turn_id,
  to_char(last_run_at    at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as last_run_at,
  to_char(run_started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as run_started_at,
  to_char(created_at     at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at`;

/**
 * Keep a question, with its own thread.
 *
 * The thread is created `is_pin`, which is what keeps it out of history and
 * out of "Jump back in": a pin pressed weekly would otherwise fill the rail
 * with conversations the owner never had.
 *
 * The CHECK on `prompt` does the refusing, not a branch here — a pin with no
 * question in it is not a pin, and the table is the right place to say so.
 */
export async function createPin(db: PgDriver, workspaceId: string, pin: NewPin): Promise<PinRow> {
  // D15 — THE PIN'S THREAD CARRIES THE PROJECT TOO, not just the pin row. The
  // re-run reads which instructions apply from the THREAD (`threadProject`),
  // so a pin made inside a project would otherwise re-run with the site's
  // instructions and quietly answer differently from the conversation it came
  // out of. The project is checked against this workspace in the statement.
  const threads = await db.query<{ id: string }>(
    `insert into ask_conversations (workspace_id, title, is_pin, project_id)
     select $1, $2, true, $3
      where $3::uuid is null
         or exists (select 1 from ask_projects p where p.id = $3 and p.workspace_id = $1)
     returning id`,
    [workspaceId, pin.prompt.trim().slice(0, 80) || 'Pinned', pin.projectId ?? null],
  );
  const conversationId = threads[0]?.id ?? '';
  const rows = await db.query<PinRow>(
    `insert into ask_pins (workspace_id, project_id, prompt, page, range_key, conversation_id)
     values ($1, $2, $3, $4, $5, $6)
     returning ${SELECT}`,
    [workspaceId, pin.projectId ?? null, pin.prompt, pin.page ?? null, pin.rangeKey ?? null, conversationId],
  );
  return rows[0]!;
}

export async function listPins(db: PgDriver, workspaceId: string): Promise<PinRow[]> {
  return db.query<PinRow>(
    `select ${SELECT} from ask_pins where workspace_id = $1 order by created_at desc`,
    [workspaceId],
  );
}

/** One pin, or null. Scoped in SQL, so a pin from another workspace is a miss
 *  here and a 404 above — never a leak. */
export async function readPin(db: PgDriver, workspaceId: string, id: string): Promise<PinRow | null> {
  const rows = await db.query<PinRow>(
    `select ${SELECT} from ask_pins where id = $1 and workspace_id = $2`,
    [id, workspaceId],
  );
  return rows[0] ?? null;
}

export async function deletePin(db: PgDriver, workspaceId: string, id: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `delete from ask_pins where id = $1 and workspace_id = $2 returning id`,
    [id, workspaceId],
  );
  return rows.length > 0;
}

export interface Freshness {
  hasNew: boolean;
  lastRunAt: string | null;
  /** The newest event this workspace has received, as stored. */
  newestEventAt: string | null;
}

/**
 * Is there anything new to run this over?
 *
 * A pin that has NEVER run always has something to run: there is no previous
 * answer to show instead, and refusing to run would leave the owner a pin that
 * does nothing.
 */
export async function pinFreshness(db: PgDriver, workspaceId: string, id: string): Promise<Freshness> {
  const rows = await db.query<{ last_run_at: string | null; newest: string | null }>(
    `select to_char(p.last_run_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as last_run_at,
            (select to_char(max(e.received_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
               from events_v2 e where e.workspace_id = $2) as newest
       from ask_pins p
      where p.id = $1 and p.workspace_id = $2`,
    [id, workspaceId],
  );
  const row = rows[0];
  if (!row) return { hasNew: false, lastRunAt: null, newestEventAt: null };
  return {
    hasNew: row.last_run_at === null || (row.newest !== null && row.newest > row.last_run_at),
    lastRunAt: row.last_run_at,
    newestEventAt: row.newest,
  };
}

/**
 * Take the pin for one re-run.
 *
 * The claim is taken IN THE UPDATE'S OWN PREDICATE, not by reading and then
 * writing: two presses arriving together both read "no claim" under READ
 * COMMITTED, and the product would buy the same answer twice. Here the second
 * one updates zero rows and is told so.
 */
export async function claimPin(db: PgDriver, workspaceId: string, id: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `update ask_pins set run_started_at = now()
      where id = $1 and workspace_id = $2
        and (run_started_at is null or run_started_at < now() - interval '${CLAIM_MINUTES} minutes')
      returning id`,
    [id, workspaceId],
  );
  return rows.length > 0;
}

/** Let go without recording a run. A failed, refused or cut-short re-run ends
 *  here: the owner keeps the answer they had, and the page says it could not
 *  refresh rather than showing them nothing. */
export async function releasePin(db: PgDriver, workspaceId: string, id: string): Promise<void> {
  await db.query(`update ask_pins set run_started_at = null where id = $1 and workspace_id = $2`, [
    id,
    workspaceId,
  ]);
}

/** A run that produced an answer: record which turn, and when, and let go. */
export async function finishPinRun(
  db: PgDriver,
  workspaceId: string,
  id: string,
  turnId: string | null,
  at?: string,
): Promise<void> {
  await db.query(
    `update ask_pins
        set last_turn_id = coalesce($3, last_turn_id),
            last_run_at = coalesce($4::timestamptz, now()),
            run_started_at = null
      where id = $1 and workspace_id = $2`,
    [id, workspaceId, turnId, at ?? null],
  );
}
