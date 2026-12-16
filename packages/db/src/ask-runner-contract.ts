/**
 * ASK'S TURN RUNNER — THE WRITTEN CONTRACT (CVL-644, epic CVL-636; ADR 0002, owner G9).
 *
 * One question is one TURN (an `ask_turns` row). The turn's work is a list of STEPS (`ask_steps` rows, migration
 * 0529). The browser starts a turn, Postgres queues its first step, the `ask-worker` Railway service claims it
 * (`FOR UPDATE SKIP LOCKED`) and writes what it did, and the browser reads the steps back.
 *
 *   POST /connect/ask/start   { ws, page, question, client_turn_id, conversation_id? }  ->  201 { turn_id, status, conversation_id }
 *   GET  /connect/ask/steps   ?turn_id=&after_step=                    ->  200 { turn_id, status, steps, cursor }
 *   POST /connect/ask/cancel  { turn_id }                              ->  200 { turn_id, status }
 *   GET  /connect/ask/on      ?ws=                                   ->  200 { on }  (owner decision 1: the per-site switch)
 *
 * Two path segments each: `staging/api/connect/[provider]/[action].mjs` reaches exactly two (ask-routes.ts says why).
 *
 * THE CLIENT POLLS; IT DOES NOT STREAM. The worker, not the web request, does the work, so nothing on Vercel holds
 * the turn: a stream would keep a function open for the whole turn just to relay rows that are already in Postgres,
 * would die with the phone's connection, and Vercel gives no signal when the client leaves (ADR 0002). A poll is a
 * short, idempotent read: `after_step` is the last step the client has, `cursor` is the value to send next, so a
 * reconnect, a reload or a second device resumes from the same rows and the trail only grows (R3-1). The client
 * polls only while the pane is visible, never in a hidden tab (R3-26), and stops at a final status.
 *
 * ACCESS. `start` needs the `ai_spend` right on `ws` (as every Ask door does). `steps` and `cancel` look up the
 * turn's own workspace and need the same seat there; a turn on a workspace the caller has no seat on answers 404,
 * exactly as a turn that does not exist (a turn id never confirms another workspace's turn).
 *
 * THE SWITCH. `start` refuses (503 `ask_off`, the shape every switched-off Ask door answers with) unless
 * `CVL_ASK_ENABLED=1` or `ws` is listed in `ASK_TEST_WORKSPACES` (ask-switch.ts askStartAllowed). `steps` and
 * `cancel` do not read the switch: a turn only exists if its start passed, and a running turn drains (S4).
 *
 * WHAT THE STEPS READ RETURNS IS THE OWNER'S TRAIL ONLY (G7). A step's `visible` line is what the owner sees.
 * Its `input` and `output` are the research trail (prompts, replies, tool calls and results as S3 fills them):
 * admin-only, never sent through this contract.
 *
 * Seams for the next stories, not built here: S2 makes `start` idempotent on `client_turn_id`, reclaims expired
 * leases, drops stale saves, caps connections from measurement and pins the worker to the web SHA; S3 adds the step
 * kinds of the real loop; S4 ends a turn `access_revoked` when its member loses the seat.
 */

/** The route paths, published so the segment-depth and refusal tests can iterate them. */
export const ASK_RUNNER_PATHS = [
  '/connect/ask/start', '/connect/ask/steps', '/connect/ask/cancel', '/connect/ask/on',
  // CVL-770 S24 P1: Apply on a change card, and the pane's close (ask-press-routes.ts).
  '/connect/ask/press', '/connect/ask/close',
] as const;

/** A turn's place in the runner. Final: done, failed, cancelled. Same vocabulary as ask_turns.run_state (0529). */
export const TURN_STATES = ['queued', 'running', 'done', 'failed', 'cancelled'] as const;
export type TurnState = (typeof TURN_STATES)[number];

/** A step's place in the queue. Same vocabulary as ask_steps.status (0529). */
export const STEP_STATES = ['queued', 'running', 'done', 'failed', 'cancelled'] as const;
export type StepState = (typeof STEP_STATES)[number];

export const FINAL_TURN_STATES: readonly TurnState[] = ['done', 'failed', 'cancelled'];

/**
 * The legacy `ask_turns.status` (0122, The Chat) each runner state is kept in step with, so every reader of the
 * old column (a reopened thread, the admin views) reads a runner turn correctly without knowing about the runner.
 */
export const LEGACY_STATUS: Readonly<Record<TurnState, 'streaming' | 'ready' | 'failed' | 'stopped'>> = {
  queued: 'streaming',
  running: 'streaming',
  done: 'ready',
  failed: 'failed',
  cancelled: 'stopped',
};

/** Queue order: a lower number is claimed first. Live questions jump ahead of background work (G9). */
export const PRIORITY = { live: 0, background: 10 } as const;

export interface StartRequest {
  ws: string;
  /** The dashboard page the question was asked on (ask-page-map.ts decides what that page lets Ask read). */
  page: string;
  question: string;
  /** Minted by the client per question; S2 makes a repeat start with the same id return the same turn. */
  client_turn_id: string;
  /**
   * S14 (CVL-667): carry on in this conversation, the caller's own on `ws`. Absent: the question opens a new one. One
   * that is not the caller's, is on another workspace, was deleted or does not exist answers 404 `not_found`, all alike
   * (no oracle); a malformed id is 400 `bad_conversation`. CVL-770 S24 (owner Q114): one that was closed (its pane closed,
   * or its member started another) answers 409 `conversation_closed`, before any limit is spent: start a new one.
   */
  conversation_id?: string;
}

export interface StartResponse {
  turn_id: string;
  status: TurnState;
  /** S14: the conversation the turn is in (the new one, or the one carried on). A retried start returns the same. */
  conversation_id: string;
}

/**
 * CVL-770 item 5a: a funnel Ask drafted and could not save (SEC-02; the step credential reads only, 0534), for the
 * owner to check and save in Funnels, Make your own. Built by ask-funnel-draft.ts from the refused cvl_create_funnel
 * call, through the funnel store's own rules, all or nothing. The steps read sends it only to a seat with the
 * `experiments` right, the right the Funnels room's own Save needs.
 */
export interface FunnelDraft {
  name: string;
  steps: Array<{ eventKey: string; pathContains: string | null; method: string | null }>;
}

/** A step's owner line: its label and, on the step whose funnel Ask could not save, that funnel (5a). */
export interface StepVisible {
  label: string;
  funnel_draft?: FunnelDraft;
}

/** One line of the owner's trail. Never the research trail (G7). */
export interface StepView {
  step_no: number;
  kind: string;
  status: StepState;
  /** What the owner sees for this step, once the worker has written it. Null while queued or running. */
  visible: StepVisible | null;
  /** ISO 8601 UTC. */
  created_at: string;
  finished_at: string | null;
}

export interface StepsRequest {
  turn_id: string;
  /** The last step_no the client already has; 0 (or absent) for all of them. */
  after_step?: number;
}

export interface StepsResponse {
  turn_id: string;
  status: TurnState;
  /** Steps with step_no > after_step, in order. Rows that have not changed are re-sent until they are final. */
  steps: StepView[];
  /** The after_step to send on the next poll: the highest step_no whose row is final, so a running row is re-read. */
  cursor: number;
  /**
   * Why a final turn ended, when it did not end `done`; null otherwise. One of the RUNNER_ERRORS codes, or `failed`:
   * a step failed (an error, a timeout, an unknown step kind). `failed` is only ever a turn's end, never a refusal of
   * a request, so it has no HTTP status.
   */
  error: TurnError | null;
  /**
   * CVL-646 (Ask S3), additive: the turn's answer once the turn is final (ask_turns.answer, written by the step that
   * ended it), else null. A failed turn may carry the part-answer it kept (R3-8); figures in it passed the number check.
   */
  answer: string | null;
  /**
   * CVL-770 S24 (S3a), additive: the press cards this turn proposed or applies, oldest first, from the display columns
   * only (never args). A pressed card whose apply turn was stopped reads cancelled ('stopped'): Stop cancels its queued
   * press step, so nothing can mint for it (Rev 2 M4: the dashboard moves no card itself).
   */
  cards: AskPressCardView[];
}

export type AskPressState = 'proposed' | 'pressed' | 'applying' | 'applied' | 'refused' | 'unknown' | 'expired' | 'cancelled';

/** One press card as the pane shows it (design §1, §3.6). Words: ask-press-words.ts and owner-words ASK_PRESS. */
export interface AskPressCardView {
  id: string;
  /** The turn that proposed it. */
  turn_id: string;
  /** Set once pressed: the apply turn the runner polls. */
  apply_turn_id: string | null;
  tool: string;
  /** Sent back with the press (POST /connect/ask/press). */
  args_digest: string;
  why: 'always' | 'untrusted';
  /** What it will write; null once final, unless applied or unknown (0560, M8). */
  writes: Array<{ field: string; text: string }> | null;
  state: AskPressState;
  result_code: string | null;
  /** ISO 8601 UTC. */
  proposed_at: string;
  pressed_at: string | null;
  finished_at: string | null;
  /** The reader pressed it (ids never reach the page). */
  pressed_by_me: boolean;
}

/** A final turn's reason: a contract error code, or `failed` (a step failed). Same vocabulary as ask_turns.run_error. */
/** `turn_ceiling` (CVL-647): the turn reached its $1 model-spend ceiling and ended on what it had. Never re-run when
 *  credits land (that is `budget`'s wallet). run_error is plain text (0529: no CHECK), so no migration. */
export type TurnError = RunnerErrorCode | 'failed' | 'turn_ceiling';

export interface CancelRequest {
  turn_id: string;
}

export interface CancelResponse {
  turn_id: string;
  status: TurnState;
}

/**
 * THE ERROR SHAPES. Every refusal is `{ error: <code> }` with the HTTP status below, the same shape every connect
 * route answers with. The same codes are the `error` of a turn that ended early (StepsResponse.error). Codes, not
 * sentences: the owner's words for each come from the glossary flow (owner-words.ts) in the UI story, so no
 * owner-facing sentence is fixed here.
 *
 *   limit           429  a per-site limit was reached (per-minute rate limit, G22); the question is kept
 *   refused         422  the answer was refused by a check (the citation or number gate); nothing partial is shown
 *   budget          402  the wallet is empty (G27/G28); the question is kept and runs when credits land
 *   access_revoked  403  the member who asked lost the seat or the right while the turn ran (S4)
 */
export const RUNNER_ERRORS = { limit: 429, refused: 422, budget: 402, access_revoked: 403 } as const;
export type RunnerErrorCode = keyof typeof RUNNER_ERRORS;

export interface RunnerError {
  error: RunnerErrorCode;
}

/** What the client sends as `page`: a dashboard page slug. Anything else is a 400. */
export const PAGE_RE = /^[a-z][a-z0-9-]{0,39}$/;
/** A client-minted turn id: 8–64 URL-safe characters (a UUID fits). */
export const CLIENT_TURN_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** The longest question start accepts, the same bound as The Chat's turn (ask-routes.ts MAX_QUESTION). */
export const MAX_QUESTION = 2_000;
