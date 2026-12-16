/**
 * WHERE ASK'S CONVERSATIONS LIVE.
 *
 * Before this, Ask held its transcript in React state: a reload lost it and a
 * workspace switch wiped it deliberately. Saved threads are the first thing
 * anybody expects of a chat surface, and the reason is not nostalgia — the
 * value of asking a site a question is being able to come back to the answer.
 *
 * EVERY READ IS WORKSPACE-SCOPED IN SQL, not by a check above it. A thread id
 * is a uuid somebody could hold from another workspace, and the predicate is
 * what makes that a miss rather than a leak.
 *
 * Schema: supabase/migrations/0122_ask_conversations.sql, plus the chat
 * columns in 0142_ask_chat.sql (parts, steps, related, feedback, share_token).
 */
import type { PgDriver } from './connections-store.ts';
import type { Citation } from './ask-gate.ts';
import type { AskEntry } from './ask-events.ts';

/** Re-exported so a caller that stores a turn takes the label's type from the
 *  same import as the turn itself. `ask-turn.ts` sits on the repo's 500-line
 *  ceiling and cannot afford a second import line for one type. */
export type { AskEntry } from './ask-events.ts';

/** One run of the answer: plain text, or a citation anchored where the model
 *  placed it. `s` on a cite is the SERVER-rendered value, so a reopened thread
 *  shows the figure the stream painted. Joined in order, the parts ARE the
 *  flat `answer`. */
export type AskPart = { t: 'text'; s: string } | { t: 'cite'; id: string; s: string };

/** One thing that ran while the answer was written, as the page showed it. */
export interface AskStep {
  id: string;
  label: string;
  state: 'running' | 'done' | 'failed';
  ms?: number;
}

/** Published, and matched to the CHECK constraint on the table. */
export const ASK_TURN_STATUSES = [
  'streaming',
  'ready',
  'stopped',
  'refused',
  'truncated',
  'failed',
] as const;

export type AskTurnStatus = (typeof ASK_TURN_STATUSES)[number];
export type AskMode = 'model' | 'router';

export interface AskConversation {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

/** The one question a turn put to the owner, as stored (0151). */
export interface AskedQuestion {
  question: string;
  options: string[];
  answer: string | null;
  answered_at: string | null;
}

export interface AskTurn {
  id: string;
  position: number;
  question: string;
  answer: string;
  status: AskTurnStatus;
  mode: AskMode;
  citations: Citation[];
  tools_used: string[];
  /** The expertise packs loaded for this turn (0150). Empty both for a turn
   *  that loaded none AND for a row written before the column existed — the
   *  second is unrecoverable, which the migration says in full. */
  skills: string[];
  /** The question this turn asked and the answer it got (0151). NULL both for
   *  a turn that asked nothing and for a row that predates the column. */
  asked: AskedQuestion | null;
  /** What this turn's writes changed, as painted (0153). Empty for a row that
   *  predates the column. */
  applied: Array<Record<string, unknown>>;
  /** The approval cards this turn offered (0153). A reopened thread renders
   *  them expired — the reader does not decide that, the page does. */
  proposals: Array<Record<string, unknown>>;
  refusal: string | null;
  cost_usd: number | null;
  first_token_ms: number | null;
  /** What could NOT be measured for this turn, in the words the page showed at
   *  the time. Empty for a turn that had no limits AND for a row written before
   *  the column existed — neither has a sentence to show. */
  cannot_measure: string[];
  /** The answer with its citations anchored (0142). Empty for a row written
   *  before the column existed — the reader falls back to the flat answer. */
  parts: AskPart[];
  steps: AskStep[];
  related: string[];
  /** 1 up, -1 down, null no thumb. */
  feedback: 1 | -1 | null;
  share_token: string | null;
  /** Where this question started (D13a, 0158). NULL means only that the turn
   *  was saved before recording began — every door sets it now. */
  entry: AskEntry | null;
  created_at: string;
}

export interface TurnOutcome {
  status: AskTurnStatus;
  answer: string;
  citations: Citation[];
  toolsUsed: string[];
  /** The expertise packs this turn loaded. Optional, unlike `cannotMeasure`:
   *  a lane that never reaches the router — the ceiling refusal, the no-key
   *  defer — chose nothing, and `[]` is the truth for it. */
  skills?: string[];
  /** The question this turn is ending on, if any (T5.2). Written with
   *  `answer: null`; the answer arrives on a later turn via `answerAsked`. */
  asked?: AskedQuestion | null;
  applied?: Array<Record<string, unknown>>;
  proposals?: Array<Record<string, unknown>>;
  /** NULL, never 0, when the stream did not finish — see the migration. */
  costUsd: number | null;
  firstTokenMs: number | null;
  refusal: string | null;
  mode: AskMode;
  /**
   * The coverage limits this turn was written under, saved as written.
   *
   * REQUIRED, so no writer can forget it. A lane that genuinely computed no
   * coverage — the router, a refusal that lands before any reading runs —
   * passes `[]` deliberately, which is the truth for it. The alternative, an
   * optional field, is a caller that silently drops the sentence explaining
   * why a figure is absent, which is the bug this exists to close.
   */
  cannotMeasure: string[];
  /** Optional, unlike `cannotMeasure`: a lane that has no anchored parts —
   *  the router, a refusal — writes `[]`, which is what it showed. */
  parts?: AskPart[];
  steps?: AskStep[];
  related?: string[];
}

/** A thread's name. The first question, trimmed to something a rail can show —
 *  renaming is one call away, and an untitled row is a row nobody can find. */
export const TITLE_MAX = 80;

export function titleFor(question: string): string {
  const clean = question.replace(/\s+/g, ' ').trim();
  if (clean === '') return 'Untitled';
  return clean.length <= TITLE_MAX ? clean : `${clean.slice(0, TITLE_MAX - 1)}…`;
}

export async function openConversation(
  db: PgDriver,
  workspaceId: string,
  question: string,
): Promise<string> {
  const rows = await db.query<{ id: string }>(
    `insert into ask_conversations (workspace_id, title) values ($1, $2) returning id`,
    [workspaceId, titleFor(question)],
  );
  return rows[0]?.id ?? '';
}

export async function listConversations(
  db: PgDriver,
  workspaceId: string,
  limit = 50,
): Promise<AskConversation[]> {
  return db.query<AskConversation>(
    `select id, title,
            to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
            to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as updated_at
       from ask_conversations
      -- D6 - not is_pin: a pin's thread holds re-runs, not a conversation.
      where workspace_id = $1 and not archived and not is_pin
      -- QUALIFIED, and that is load-bearing. Postgres resolves an ORDER BY name
      -- against the OUTPUT ALIAS first, and the select list renders both
      -- timestamps to second-precision text under those exact names — so an
      -- unqualified ORDER BY sorts the STRING, every thread touched in the same
      -- second ties, and the rail lists in whatever order the heap gives.
      -- Measured: four threads came back oldest-first. The table qualifier is
      -- what makes this the timestamp again.
      order by ask_conversations.updated_at desc, ask_conversations.created_at desc
      limit $2`,
    [workspaceId, Math.max(1, Math.min(limit, 200))],
  );
}

export async function readThread(
  db: PgDriver,
  workspaceId: string,
  conversationId: string,
  viewerId: string | null = null, // CVL-664: whose Helpful / Not helpful to show; null shows none
): Promise<Array<AskTurn & { untrusted: boolean | null }>> { // SEC-02 (0339): read through to_jsonb, so a deploy that lands before the column reads NULL, not a 500
  const rows = await db.query<AskTurn & { cost_usd: string | null; untrusted: boolean | null }>(
    `select t.id, t.position, t.question, t.answer, t.status, t.mode, t.citations,
            t.tools_used, t.skills, t.asked, t.applied, t.proposals, t.refusal, t.cost_usd::text as cost_usd, t.first_token_ms,
            t.cannot_measure, t.parts, t.steps, t.related, case f.helpful when true then 1 when false then -1 end as feedback, t.share_token, t.entry, (to_jsonb(t) ->> 'untrusted')::boolean as untrusted,
            to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at
       from ask_turns t
       join ask_conversations c on c.id = t.conversation_id
       left join ask_turn_feedback f on f.turn_id = t.id and f.user_id = $3::uuid
      where t.conversation_id = $1 and c.workspace_id = $2
      order by t.position asc`,
    [conversationId, workspaceId, viewerId],
  );
  return rows.map((r) => ({
    ...r,
    // NULL stays NULL. A stopped turn cost an unknown amount and 0 is a lie the
    // budget gate would believe.
    cost_usd: r.cost_usd === null ? null : Number(r.cost_usd),
    citations: Array.isArray(r.citations) ? r.citations : [],
    tools_used: Array.isArray(r.tools_used) ? r.tools_used : [],
    // NULL is a row that predates 0150. It reads as empty because there is no
    // honest alternative: those turns cannot be backfilled.
    skills: Array.isArray(r.skills) ? r.skills : [],
    asked: r.asked && typeof r.asked === 'object' && typeof (r.asked as AskedQuestion).question === 'string' ? r.asked : null,
    // 0153 — NULL predates the column and reads as "nothing to show".
    applied: Array.isArray(r.applied) ? r.applied : [],
    proposals: Array.isArray(r.proposals) ? r.proposals : [],
    // NULL is a row written before the column existed. It has no record of what
    // it could not measure, so it shows nothing — the same as a turn that had
    // no limits. Neither is given a sentence nobody wrote.
    cannot_measure: Array.isArray(r.cannot_measure) ? r.cannot_measure : [],
    // The same rule for the chat columns (0142): NULL is a row that predates
    // them, and it reads as empty so the page falls back to the flat answer.
    parts: Array.isArray(r.parts) ? r.parts : [],
    steps: Array.isArray(r.steps) ? r.steps : [],
    related: Array.isArray(r.related) ? r.related : [],
    feedback: r.feedback === 1 || r.feedback === -1 ? r.feedback : null,
    share_token: typeof r.share_token === 'string' ? r.share_token : null,
    // Read back as stored. An unrecognised value cannot reach here — the CHECK
    // in 0158 is what makes that true — so this only narrows NULL.
    entry: (r.entry ?? null) as AskEntry | null,
  }));
}

/**
 * A turn, recorded BEFORE the model is called.
 *
 * The row exists as `streaming` from the first moment, so a browser that closed
 * mid-answer leaves a visible half-turn rather than nothing — "I asked that and
 * it vanished" is the failure a chat surface cannot have.
 */
export async function startTurn(
  db: PgDriver,
  workspaceId: string,
  conversationId: string,
  question: string,
  /** D13a: where this question started, or null when the door did not say.
   *  Validated before it reaches here — the CHECK in 0158 is the backstop. */
  entry: AskEntry | null = null,
): Promise<string> {
  const rows = await db.query<{ id: string }>(
    `insert into ask_turns (conversation_id, workspace_id, position, question, entry)
     select $1, $2,
            coalesce((select max(position) + 1 from ask_turns where conversation_id = $1), 0),
            $3, $4
      where exists (select 1 from ask_conversations where id = $1 and workspace_id = $2)
     returning id`,
    [conversationId, workspaceId, question, entry],
  );
  return rows[0]?.id ?? '';
}

export async function finishTurn(db: PgDriver, turnId: string, outcome: TurnOutcome): Promise<void> {
  await db.query(
    `update ask_turns
        set status = $2, answer = $3, citations = $4::jsonb, tools_used = $5::text[],
            refusal = $6, cost_usd = $7, first_token_ms = $8, mode = $9,
            cannot_measure = $10::jsonb, parts = $11::jsonb, steps = $12::jsonb,
            related = $13::jsonb, skills = $14::text[], asked = $15::jsonb,
            applied = $16::jsonb, proposals = $17::jsonb
      where id = $1`,
    [
      turnId,
      outcome.status,
      outcome.answer,
      JSON.stringify(outcome.citations ?? []),
      outcome.toolsUsed ?? [],
      outcome.refusal,
      outcome.costUsd,
      outcome.firstTokenMs,
      outcome.mode,
      // Written even when empty. An answer stored with no limits recorded and
      // one stored as having none are different facts, and only the second is
      // one this turn is entitled to state.
      JSON.stringify(outcome.cannotMeasure ?? []),
      JSON.stringify(outcome.parts ?? []),
      JSON.stringify(outcome.steps ?? []),
      JSON.stringify(outcome.related ?? []),
      outcome.skills ?? [],
      outcome.asked ? JSON.stringify(outcome.asked) : null,
      JSON.stringify(outcome.applied ?? []),
      JSON.stringify(outcome.proposals ?? []),
    ],
  );
  await db.query(`update ask_conversations set updated_at = now() where id = (select conversation_id from ask_turns where id = $1)`, [
    turnId,
  ]);
}

/**
 * THE OWNER'S ANSWER, WRITTEN ONTO THE TURN THAT ASKED (T5.2).
 *
 * Scoped in SQL to the workspace, the conversation, a row that actually asked
 * and has not been answered — so a stale, foreign, or repeated answer writes
 * nothing, and the caller learns that from the row count rather than from an
 * exception. A turn that asked nothing is not an error to answer; it is a
 * no-op, because the turn the answer rides on still has a question to run.
 */
export async function answerAsked(
  db: PgDriver,
  workspaceId: string,
  conversationId: string,
  turnId: string,
  answer: string,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `update ask_turns t
        set asked = t.asked || jsonb_build_object(
              'answer', $4::text,
              'answered_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       from ask_conversations c
      where t.id = $3 and t.conversation_id = c.id and c.id = $2 and c.workspace_id = $1
        and t.asked is not null and (t.asked->>'answer') is null
      returning t.id`,
    [workspaceId, conversationId, turnId, answer],
  );
  return rows.length > 0;
}

export async function renameConversation(
  db: PgDriver,
  workspaceId: string,
  conversationId: string,
  title: string,
): Promise<void> {
  await db.query(`update ask_conversations set title = $3 where id = $1 and workspace_id = $2`, [
    conversationId,
    workspaceId,
    titleFor(title),
  ]);
}

/** Archived IN PLACE, never deleted. The rail stops showing it; the turns and
 *  their spend stay where the ledger can still see them. */
export async function archiveConversation(
  db: PgDriver,
  workspaceId: string,
  conversationId: string,
): Promise<void> {
  await db.query(`update ask_conversations set archived = true where id = $1 and workspace_id = $2`, [
    conversationId,
    workspaceId,
  ]);
}

/** Helpful (1) / Not helpful (-1) / taken back (0, NULL) on a finished answer of THIS workspace: the member's own
 *  row (CVL-664, 0571), and a press equal to the stored one writes nothing. False = no such finished turn here. */
export async function setFeedback(db: PgDriver, workspaceId: string, turnId: string, userId: string, value: 1 | -1 | 0): Promise<boolean> {
  const [row] = await db.query<{ found: boolean }>(
    `with t as (select id from ask_turns where id = $1 and workspace_id = $2 and status in ('ready', 'truncated')),
          w as (insert into ask_turn_feedback (turn_id, workspace_id, user_id, helpful) select t.id, $2::uuid, $3::uuid, $4::boolean from t
                on conflict (turn_id, user_id) do update set helpful = excluded.helpful, updated_at = now()
                 where ask_turn_feedback.helpful is distinct from excluded.helpful returning 1)
     select exists (select 1 from t) as found`,
    [turnId, workspaceId, userId, value === 0 ? null : value === 1],
  );
  return row?.found === true;
}

/**
 * Share or revoke one turn. `null` revokes.
 *
 * SCOPED IN SQL to the workspace AND to a finished status: a streaming,
 * refused, stopped or failed turn has no answer worth a link, and the
 * predicate is what makes that a 0 here rather than a page that renders a
 * refusal to a stranger. The CHECK and UNIQUE on the column throw on a
 * malformed or colliding token; the caller mints and, on a collision, mints
 * again.
 */
export async function setShareToken(
  db: PgDriver,
  workspaceId: string,
  turnId: string,
  token: string | null,
): Promise<number> {
  const rows = await db.query<{ id: string }>(
    `update ask_turns set share_token = $3
      where id = $1 and workspace_id = $2 and status in ('ready', 'truncated')
      returning id`,
    [turnId, workspaceId, token],
  );
  return rows.length;
}

/** What the share route needs to know before it touches a turn: that it is
 *  THIS workspace's, whether it is finished, and whether it is already
 *  shared — so a second "create" hands back the same link. */
export async function findTurnShare(
  db: PgDriver,
  workspaceId: string,
  turnId: string,
): Promise<{ status: AskTurnStatus; share_token: string | null } | null> {
  const rows = await db.query<{ status: AskTurnStatus; share_token: string | null }>(
    `select status, share_token from ask_turns where id = $1 and workspace_id = $2`,
    [turnId, workspaceId],
  );
  return rows[0] ?? null;
}

/** What the public /s/<token> page renders. One SELECT across the turn, its
 *  thread and the workspace name; nothing about cost, spend or the owner. */
export interface SharedTurn {
  question: string;
  answer: string;
  parts: AskPart[];
  citations: Citation[];
  created_at: string;
  workspace_name: string;
  site_url: string | null;
  conversation_id: string;
  position: number;
}

export async function findSharedTurn(db: PgDriver, token: string): Promise<SharedTurn | null> {
  const rows = await db.query<SharedTurn>(
    `select t.question, t.answer, t.parts, t.citations, t.conversation_id, t.position,
            to_char(t.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at,
            w.name as workspace_name, w.site_url
       from ask_turns t
       join ask_conversations c on c.id = t.conversation_id
       join workspaces w on w.id = c.workspace_id
      where t.share_token = $1`,
    [token],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    ...row,
    parts: Array.isArray(row.parts) ? row.parts : [],
    citations: Array.isArray(row.citations) ? row.citations : [],
    site_url: typeof row.site_url === 'string' ? row.site_url : null,
  };
}

/** The questions asked in a thread before one position — the collapsed list
 *  the public page shows above a shared answer. Questions only; the answers
 *  before it were not shared. */
export async function priorQuestions(
  db: PgDriver,
  conversationId: string,
  beforePosition: number,
): Promise<string[]> {
  const rows = await db.query<{ question: string }>(
    `select question from ask_turns
      where conversation_id = $1 and position < $2
      order by position asc`,
    [conversationId, beforePosition],
  );
  return rows.map((r) => r.question);
}

/**
 * What ASK has spent on this workspace today.
 *
 * Half of one ledger. The other half is `dailyOperatorSpend` over
 * `operator_runs`; both are judged against the same
 * `workspaces.operator_daily_cost_cap_usd`, and a gate that read only one of
 * them would silently double the ceiling.
 *
 * A NULL cost is skipped rather than counted as zero, which means a day of
 * stopped turns UNDER-reports. That is the honest direction: the alternative is
 * a figure nobody measured.
 */
export async function askSpendToday(
  db: PgDriver,
  workspaceId: string,
  day: string,
): Promise<number> {
  // Ask's turns AND the content drafts (2026-09-01): the content lane spends
  // on the same run class through the same narration call, and a lane that
  // spent outside this sum would be one the ceiling never saw.
  const rows = await db.query<{ spend: string }>(
    `select (
       (select coalesce(sum(cost_usd), 0) from ask_turns
         where workspace_id = $1 and created_at::date = $2::date)
     + (select coalesce(sum(cost_usd), 0) from content_drafts
         where workspace_id = $1 and created_at::date = $2::date)
     )::text as spend`,
    [workspaceId, day],
  );
  return Number(rows[0]?.spend ?? 0);
}
