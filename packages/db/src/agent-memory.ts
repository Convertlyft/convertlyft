import type { PgDriver } from './driver';

/**
 * CVL-199 / S23 — the per-workspace decision ledger.
 *
 * Every analytics MCP on the market is stateless. A fresh session — a new
 * account, a new machine, a new chat — re-derives the same workspace from zero:
 * the same orientation calls, the same tokens, the same conclusions. Worse than
 * the cost is the drift: the same data reasoned over twice can produce two
 * different answers, and nothing anchors the second to the first.
 *
 * A LEDGER, NOT A CHAT LOG. One row per finding, decision, preference or open
 * question. Storing raw conversation would be cheaper and would recreate the
 * problem one layer down, because the model would then have to read and
 * summarise the log — which is the digging this exists to remove.
 *
 * A FINDING NAMES ITS RECEIPT OR IT IS NOT WRITTEN. That is the line between a
 * ledger and a pile of opinions, and it is enforced twice: by a check
 * constraint that a `finding` carries a `receipt_id` at all, and here by
 * resolving that id against `api_receipts` FOR THE SAME WORKSPACE. The
 * constraint alone would accept another tenant's receipt id, which would let a
 * finding cite evidence its own workspace cannot read.
 *
 * AND A STALE RECEIPT IS NOT A MISSING ONE. Receipts expire and are swept
 * (CVL-204). A finding whose receipt is gone was still true when it was
 * written, so it comes back with `receipt_stale: true` rather than being
 * dropped — dropping it would quietly rewrite the workspace's own history, and
 * a ledger that edits itself is worth less than no ledger.
 */

export const MEMORY_KINDS = ['finding', 'decision', 'preference', 'question'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/**
 * The cap on one recall.
 *
 * Named rather than inlined, and reported in every response beside the total,
 * because a silent truncation is how a model concludes "that is everything the
 * workspace knows" from a page. `recallMemory` never returns more than this and
 * always says how many exist.
 */
export const RECALL_LIMIT = 50;

export interface RememberInput {
  workspaceId: string;
  kind: MemoryKind;
  statement: string;
  /** Required for `finding` UNLESS a turn reference is given, and must resolve
   *  to a receipt of the SAME workspace. Ignored — stored as given — for the
   *  other three kinds. */
  receiptId?: string | null;
  /** ASK'S EVIDENCE REFERENCE (0152): the turn that produced the reading and
   *  the citation key within it. The same discipline as a receipt over a
   *  different chain — resolved for the SAME workspace, strictly earlier than
   *  this write, and the key must be among that turn's stored citations. */
  turnId?: string | null;
  citationKey?: string | null;
  /** 0445 (CVL-400): kept on an Ask turn that read a stranger's text. */
  untrusted?: boolean;
  /** null means all time, matching every report window in this codebase. */
  windowFrom?: string | null;
  /** Required for `finding`: a figure that cannot state its window cannot be
   *  quoted later without inventing the range it came from. */
  windowTo?: string | null;
}

export interface MemoryRow {
  id: string;
  kind: MemoryKind;
  /** The project it applies to (D15, 0164). NULL is site-wide. */
  project_id?: string | null;
  /** Who wrote it (D14, 0160). Absent on reads that predate the column being
   *  selected; the panel groups by it and the brief reads only `owner`. */
  author?: 'owner' | 'ask';
  statement: string;
  /** 0445 (CVL-400): kept on an Ask turn that read a stranger's text; a recall returning it taints the turn. */
  untrusted?: boolean;
  receipt_id: string | null;
  /** True when the row names a receipt that no longer exists — expired and
   *  swept, or deleted with its workspace's data. */
  receipt_stale: boolean;
  turn_id: string | null;
  citation_key: string | null;
  /** True when the row names an Ask turn that no longer exists. Turns are
   *  swept like receipts; the note was true when it was written. */
  turn_stale: boolean;
  window_from: string | null;
  window_to: string | null;
  created_at: string;
}

export type RememberResult =
  | { ok: true; id: string }
  | {
      ok: false;
      /** Stable strings; software branches on these, not on the sentence. */
      code: 'receipt_required' | 'receipt_unresolvable' | 'evidence_unresolvable' | 'window_required' | 'statement_empty';
      error: string;
    };

/**
 * THE THREE KINDS AN OWNER MAY WRITE (D14).
 *
 * `finding` is not among them, and that is the point: a finding is a
 * measurement and must carry a receipt, so an owner typing one would be typing
 * a figure — exactly what the citation gate exists to refuse. Instructions
 * shape what Ask looks at and how it words things, never what it counts.
 */
export const OWNER_KINDS = ['decision', 'preference', 'question'] as const;

export type OwnerKind = (typeof OWNER_KINDS)[number];

export interface OwnerNoteInput {
  /** Present to EDIT one in place; absent to add. */
  id?: string;
  kind: MemoryKind;
  statement: string;
  /** D15 — the project this applies to. NULL/absent is site-wide, which is
   *  where an instruction lives unless the owner said otherwise. */
  projectId?: string | null;
}

export type OwnerNoteResult =
  | { ok: true; id: string }
  | { ok: false; code: 'kind_not_an_instruction' | 'statement_empty' | 'no_such_note'; error: string };

/**
 * The owner writes, edits — and the author is OURS, not the body's.
 *
 * `author = 'owner'` is written here and nowhere a caller can reach. A caller
 * that could name its own author could put words in the owner's mouth and have
 * the brief carry them as instructions, which is the one thing the brief is
 * trusted not to do.
 *
 * The edit is scoped by workspace IN the statement, not by a check above it:
 * an update that takes an id and trusts the caller to have matched the
 * workspace is one refactor away from writing into another tenant's ledger.
 */
export async function writeOwnerNote(
  db: PgDriver,
  workspaceId: string,
  input: OwnerNoteInput,
): Promise<OwnerNoteResult> {
  if (!(OWNER_KINDS as readonly string[]).includes(input.kind)) {
    return {
      ok: false,
      code: 'kind_not_an_instruction',
      error: 'An instruction is a decision, a preference or an open question. A finding is a measurement and needs its evidence (receipt_id).',
    };
  }
  const statement = String(input.statement ?? '').trim();
  if (statement === '') {
    return { ok: false, code: 'statement_empty', error: 'An instruction with no words in it is not an instruction.' };
  }

  if (input.id) {
    const rows = await db.query<{ id: string }>(
      `UPDATE agent_memory SET kind = $3, statement = $4
        WHERE id = $1 AND workspace_id = $2 AND author = 'owner'
        RETURNING id`,
      [input.id, workspaceId, input.kind, statement],
    );
    const id = rows[0]?.id;
    return id
      ? { ok: true, id }
      : { ok: false, code: 'no_such_note', error: 'No instruction of yours with that id.' };
  }

  const rows = await db.query<{ id: string }>(
    `INSERT INTO agent_memory (workspace_id, kind, statement, author, project_id)
     SELECT $1, $2, $3, 'owner', $4
      -- THE PROJECT IS CHECKED AGAINST THE SAME WORKSPACE, in the statement.
      -- An instruction filed under somebody else's project would be an owner's
      -- words reaching a brief they have nothing to do with.
      WHERE $4::uuid IS NULL
         OR EXISTS (SELECT 1 FROM ask_projects p WHERE p.id = $4 AND p.workspace_id = $1)
     RETURNING id`,
    [workspaceId, input.kind, statement, input.projectId ?? null],
  );
  const id = rows[0]?.id;
  return id ? { ok: true, id } : { ok: false, code: 'no_such_note', error: 'No project of yours with that id.' };
}

/**
 * What the owner told Ask, newest first — the brief reads these as guidance.
 *
 * `projectId` NARROWS NOTHING AWAY: inside a project the answer is the site's
 * instructions PLUS that project's, because a project's habits are additional
 * to the site's rather than instead of them. Outside one it is the site's
 * alone, so a project's wording never leaks into the whole site's answers.
 */
export async function ownerNotes(
  db: PgDriver,
  workspaceId: string,
  projectId: string | null = null,
): Promise<MemoryRow[]> {
  return db.query<MemoryRow>(
    `SELECT id, kind, statement, receipt_id, false AS receipt_stale, turn_id, citation_key,
            false AS turn_stale,
            to_char(window_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_from,
            to_char(window_to   AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_to,
            to_char(created_at  AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            project_id
       FROM agent_memory
      WHERE workspace_id = $1 AND author = 'owner'
        AND (project_id IS NULL OR project_id = $2)
      ORDER BY created_at DESC, id DESC`,
    [workspaceId, projectId],
  );
}

export interface RecallResult {
  rows: MemoryRow[];
  /** How many rows exist for this workspace under this filter. */
  total: number;
  /** How many are in `rows`. Never inferred from `rows.length` by the caller —
   *  stated, so a truncation is visible without counting. */
  returned: number;
  /** The cap that produced `returned`, so a caller can tell a short page from
   *  a full one without knowing this module's constant. */
  limit: number;
}

/**
 * Append one row, or refuse and say which rule refused it.
 *
 * REFUSALS ARE RETURNED, NOT THROWN. The caller is a route or a tool that has
 * to turn this into a message for a model, and an exception carrying a database
 * constraint name is not that message. The check constraints stay in the
 * migration anyway: they are what stops a row written by any other path — a
 * script, a future writer — from being an opinion.
 */
export async function rememberMemory(db: PgDriver, input: RememberInput): Promise<RememberResult> {
  const checked = await checkMemory(db, input);
  if (!checked.ok) return checked;
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO agent_memory (workspace_id, kind, statement, receipt_id, window_from, window_to, turn_id, citation_key, untrusted)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING id`,
    checked.values,
  );
  return { ok: true, id: inserted[0]!.id };
}

/**
 * Every rule `rememberMemory` applies, and no write: the row's values when it would be kept, or the refusal it would get.
 * A preview that shows a person the note before it is saved (cvl_remember without confirm) runs this, so a note that
 * previews is a note that saves.
 */
export async function checkMemory(db: PgDriver, input: RememberInput): Promise<Exclude<RememberResult, { ok: true }> | { ok: true; values: unknown[] }> {
  const statement = input.statement.trim();
  if (statement.length === 0) {
    return { ok: false, code: 'statement_empty', error: 'A memory row needs a statement.' };
  }

  const receiptId = input.receiptId ?? null;
  const windowTo = input.windowTo ?? null;
  // A turn reference is whole or absent: half of one is not evidence.
  const turnId = input.turnId ?? null;
  const citationKey = input.citationKey ?? null;
  const turnRef = turnId !== null && citationKey !== null;

  if (input.kind === 'finding') {
    if (receiptId === null && !turnRef) {
      return {
        ok: false,
        code: 'receipt_required',
        // NAMES THE FIELDS, not just the idea. A model reads this sentence and
        // has to act on it, so it says which parameters to pass — the way the
        // `window_required` refusal below already does. Saying "the receipt
        // from a report tool" describes the evidence without telling the caller
        // what to put where; `.archive/web/tests/236-agent-memory.test.ts` pins
        // the field name for exactly that reason.
        error:
          'A finding is a claim about this workspace’s data and must name the evidence that produced it: pass receipt_id from a report tool, or turn_id and citation_key from the Ask turn that proved it. Otherwise record this as a decision or a preference instead.',
      };
    }
    if (windowTo === null) {
      return {
        ok: false,
        code: 'window_required',
        error:
          'A finding must name the window it was computed over. Pass to (and from, or omit it for all time) from the report its evidence came from.',
      };
    }
  }

  // ANY CITED RECEIPT IS CHECKED, WHATEVER THE KIND — and this gate used to sit
  // inside the `finding` branch above.
  //
  // THE LEAK THAT MOVED IT. Only a finding is REQUIRED to cite a receipt, so
  // only a finding was checked. But nothing stopped a decision, a preference or
  // a question carrying a `receipt_id` too — those kinds simply stored whatever
  // was passed. So workspace B could record a decision citing a receipt id
  // belonging to workspace A, and `recallMemory` would then report
  // `receipt_stale: false` on it. That single boolean is a cross-tenant
  // existence oracle: it confirms a row exists in another tenant's data.
  //
  // It leaks one bit and costs a guessed v4 UUID, so it is small. It is fixed
  // anyway because the agent surface now hands this to third-party models, and
  // "cross-tenant is airtight" has to be true without an asterisk. The
  // workspace check was always the point of this query — the existence check
  // was never the point — so it belongs wherever a receipt is cited at all.
  if (receiptId !== null) {
    const rows = await db.query<{ workspace_id: string }>(
      'SELECT workspace_id FROM api_receipts WHERE id = $1',
      [receiptId],
    );
    if (rows[0]?.workspace_id !== input.workspaceId) {
      return {
        ok: false,
        code: 'receipt_unresolvable',
        error:
          'That receipt_id does not resolve to evidence this workspace can read. A memory row cannot cite evidence that is missing, expired, or another workspace’s.',
      };
    }
  }

  // THE TURN REFERENCE IS RESOLVED THE WAY THE RECEIPT IS, and for the same
  // reason (0152): same workspace, or it did not happen. One query answers
  // existence, ownership, precedence and whether the key is among the turn's
  // stored citations — so a foreign turn, a missing turn and an unknown key all
  // come back as the same refusal, and none of them is an existence oracle.
  if (turnRef) {
    const rows = await db.query<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM ask_turns t
          -- No time predicate. A turn's row exists from startTurn, before any
          -- note could cite it, so precedence holds by construction — and
          -- created_at < now() ties at millisecond resolution for a note
          -- written in the same instant, refusing real evidence for nothing.
          WHERE t.id = $1 AND t.workspace_id = $2
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(t.citations, '[]'::jsonb)) c WHERE c->>'id' = $3)
       ) AS ok`,
      [turnId, input.workspaceId, citationKey],
    );
    if (!rows[0]?.ok) {
      return {
        ok: false,
        code: 'evidence_unresolvable',
        error:
          'That turn and citation do not resolve to a reading this workspace can read. A memory row cannot cite evidence that is missing, swept, or another workspace’s.',
      };
    }
  }

  return {
    ok: true,
    values: [input.workspaceId, input.kind, statement, receiptId, input.windowFrom ?? null, windowTo, turnRef ? turnId : null, turnRef ? citationKey : null, input.untrusted === true],
  };
}

/**
 * The workspace's ledger, newest first, bounded and honest about the bound.
 *
 * `receipt_stale` comes from a LEFT JOIN rather than a second round trip, so
 * the staleness a caller reads is the staleness at the moment the rows were
 * read. Asking afterwards would report a different instant from the one the
 * rows describe.
 */
export async function recallMemory(
  db: PgDriver,
  workspaceId: string,
  opts: { kind?: MemoryKind; since?: string | null; limit?: number } = {},
): Promise<RecallResult> {
  // A caller may ask for fewer, never for more: the cap is the product's, not
  // the caller's, and a tool argument that could raise it is a tool argument
  // that will be raised.
  const limit = Math.max(1, Math.min(opts.limit ?? RECALL_LIMIT, RECALL_LIMIT));
  const where: string[] = ['m.workspace_id = $1'];
  const args: unknown[] = [workspaceId];
  if (opts.kind) {
    args.push(opts.kind);
    where.push(`m.kind = $${args.length}`);
  }
  if (opts.since) {
    args.push(opts.since);
    where.push(`m.created_at >= $${args.length}`);
  }
  const clause = where.join(' AND ');

  const totals = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM agent_memory m WHERE ${clause}`,
    args,
  );

  const rows = await db.query<MemoryRow>(
    `SELECT m.id,
            m.kind,
            m.author,
            m.statement,
            m.untrusted,
            m.receipt_id,
            (m.receipt_id IS NOT NULL AND r.id IS NULL) AS receipt_stale,
            m.turn_id,
            m.citation_key,
            (m.turn_id IS NOT NULL AND t.id IS NULL) AS turn_stale,
            to_char(m.window_from AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_from,
            to_char(m.window_to   AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS window_to,
            to_char(m.created_at  AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
       FROM agent_memory m
       -- THE WORKSPACE PREDICATE IS LOAD-BEARING, not redundant with the write
       -- gate above. receipt_stale is computed from whether this join found a
       -- row, so a join that can see EVERY tenant's receipts turns that boolean
       -- into a cross-tenant existence oracle. Belt and braces on purpose: rows
       -- written before the write gate was widened are still in the table, and
       -- this is what makes them read as stale rather than as confirmed.
       LEFT JOIN api_receipts r ON r.id = m.receipt_id AND r.workspace_id = m.workspace_id
       -- The same predicate for the turn chain (0152), for the same reason.
       LEFT JOIN ask_turns t ON t.id = m.turn_id AND t.workspace_id = m.workspace_id
      WHERE ${clause}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ${limit}`,
    args,
  );

  return { rows, total: totals[0]?.total ?? 0, returned: rows.length, limit };
}

/**
 * Delete one row, or the whole ledger.
 *
 * Scoped by workspace in the statement itself rather than by a check above it:
 * a delete that takes an id and trusts the caller to have matched the workspace
 * is one refactor away from cross-tenant deletion.
 */
export async function forgetMemory(
  db: PgDriver,
  workspaceId: string,
  id?: string,
): Promise<number> {
  // CVL-462 row 13: only an ABSENT id forgets everything. An id that is there but empty must never fall
  // through to the whole ledger, whichever caller passed it.
  if (id !== undefined && id.trim() === '') throw new Error('forgetMemory: an empty id names no row');
  const rows = id !== undefined
    ? await db.query<{ id: string }>(
        'DELETE FROM agent_memory WHERE workspace_id = $1 AND id = $2 RETURNING id',
        [workspaceId, id],
      )
    : await db.query<{ id: string }>('DELETE FROM agent_memory WHERE workspace_id = $1 RETURNING id', [
        workspaceId,
      ]);
  return rows.length;
}
