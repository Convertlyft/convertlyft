/**
 * WHAT A TURN KEEPS (T3.3) — the notes slot, validated and written on turn end.
 *
 * Keeping a note stopped being something the model elects to do and became
 * something the turn DOES (JARVIS-MEMORY-SPEC.md, Implementation Decision 2).
 * Measured 2026-09-07: `cvl_recall` rode the reading floor and ran on 95 of
 * 167 turns; `cvl_remember` was in neither the floor nor the defaults and
 * fired on one. The read side had been made automatic and the write side had
 * not, and the ledger — one row — was the difference between those two
 * decisions.
 *
 * THE MODEL SUPPLIES THE STATEMENT AND THE KIND. THE SERVER SUPPLIES
 * EVERYTHING ELSE: the workspace, the timestamp, and the evidence reference —
 * this turn's id and the citation key the note rests on. The model never types
 * any of those, so it cannot point a finding at evidence that is not its own.
 *
 * THE SLOT RIDES THE NARRATION'S OWN TAIL. There is no third model call
 * (`ask-narrate.ts`'s first sentence still holds): the RELATED follow-ups are
 * already split off the token stream before the gate, and NOTES: sits after
 * them in the same held tail (`ask-related.ts`). Nothing here is painted,
 * stored as answer text, or gated as prose.
 *
 * AND IT IS HELD TO THE GATE'S ARITHMETIC ANYWAY. A finding must name a
 * citation id THIS ANSWER USED — one the gate resolved — and every run of
 * digits in its statement must appear in that citation's value. A statement
 * with a figure the gate did not resolve is refused with the ledger's own
 * refusal vocabulary, not stored as a belief.
 *
 * ITS OWN CAP, OUTSIDE THE THREE-WRITES CEILING — the one explicit carve-out to
 * §4.6 (Implementation Decision 4). A memory write is not an action: it changes
 * nothing the owner can see on their site, spends nothing, cannot be chained,
 * and happens after `done` — the turn is over when it runs.
 */
import type { PgDriver } from './connections-store.ts';
import type { Citation } from './ask-gate.ts';
import { MEMORY_KINDS, ownerNotes, rememberMemory, type MemoryKind } from '../../../packages/db/src/agent-memory.ts';
import type { ParsedNote } from './ask-related.ts';

export const MAX_NOTES_PER_TURN = 3;
export const NOTE_STATEMENT_MAX = 240;

export type NoteRefusal =
  | 'kind_unknown'
  | 'statement_empty'
  | 'statement_too_long'
  | 'citation_required'
  | 'citation_not_used'
  | 'figure_unresolved'
  | 'receipt_required'
  | 'receipt_unresolvable'
  | 'evidence_unresolvable'
  | 'window_required'
  /** SEC-02: the turn read text a stranger wrote (ask-untrusted.ts). */
  | 'untrusted_turn';

export interface KeptNotes {
  kept: Array<{ id: string; kind: MemoryKind; statement: string }>;
  refused: Array<{ statement: string; code: NoteRefusal }>;
}

const DIGITS = /\d[\d,.]*/g;

/** Every run of digits in the statement occurs in the cited value, or the
 *  statement is claiming a figure the reading did not show. */
function figuresResolve(statement: string, cited: Citation): boolean {
  const value = String(cited.value ?? '');
  for (const run of statement.match(DIGITS) ?? []) {
    if (!value.includes(run.replace(/,/g, '')) && !value.includes(run)) return false;
  }
  return true;
}

export async function keepNotes(
  store: PgDriver,
  ws: string,
  turnId: string,
  notes: readonly ParsedNote[],
  used: readonly Citation[],
  opts: { untrusted?: boolean } = {},
): Promise<KeptNotes> {
  const out: KeptNotes = { kept: [], refused: [] };
  const now = new Date().toISOString();
  for (const note of notes.slice(0, MAX_NOTES_PER_TURN)) {
    const statement = note.statement.replace(/\s+/g, ' ').trim();
    if (!(MEMORY_KINDS as readonly string[]).includes(note.kind)) {
      out.refused.push({ statement, code: 'kind_unknown' });
      continue;
    }
    if (statement === '') {
      out.refused.push({ statement, code: 'statement_empty' });
      continue;
    }
    if (statement.length > NOTE_STATEMENT_MAX) {
      out.refused.push({ statement, code: 'statement_too_long' });
      continue;
    }
    const kind = note.kind as MemoryKind;
    // SEC-02: a decision, preference or question becomes owner guidance on
    // every later turn. One written after reading a crawled page, an anchor or
    // an error message may be that text speaking, so it is not kept.
    if (opts.untrusted && kind !== 'finding') {
      out.refused.push({ statement, code: 'untrusted_turn' });
      continue;
    }
    let cited: Citation | null = null;
    if (kind === 'finding') {
      if (!note.cite) {
        out.refused.push({ statement, code: 'citation_required' });
        continue;
      }
      cited = used.find((c) => c.id === note.cite) ?? null;
      if (!cited) {
        out.refused.push({ statement, code: 'citation_not_used' });
        continue;
      }
      if (!figuresResolve(statement, cited)) {
        out.refused.push({ statement, code: 'figure_unresolved' });
        continue;
      }
    }
    // `as never`, like every packages/db call in ask-actions.ts: the two
    // PgDriver shapes differ only by `close`, which this seat never calls.
    const result = await rememberMemory(store as never, {
      workspaceId: ws,
      kind,
      statement,
      turnId: cited ? turnId : null,
      citationKey: cited ? cited.id : null,
      // The reading was true as of this turn. A window the citation names is
      // kept in its own words on the citation; the ledger's window is the
      // moment the figure was taken.
      windowFrom: null,
      windowTo: cited ? now : null,
      // 0445 (CVL-400): only a finding reaches here on an untrusted turn; it is kept, tagged.
      untrusted: opts.untrusted === true,
    });
    if (result.ok) out.kept.push({ id: result.id, kind, statement });
    else out.refused.push({ statement, code: result.code });
  }
  return out;
}

/**
 * D14 — WHAT THE OWNER TOLD ASK, appended to the brief as GUIDANCE.
 *
 * It is a section of its own, labelled, and it says out loud what an
 * instruction may and may not do. That wording is not decoration: the brief is
 * untrusted data to the model, and the one thing an instruction must never
 * become is a figure. The citation gate enforces that whatever this says — a
 * numeral the owner typed is not a reading, so an answer that quotes it is
 * refused like any other invented number — but the model is told, so it does
 * not spend a draft learning it.
 *
 * Empty when the owner has told Ask nothing, and then nothing is added at all:
 * a heading over no rows is a heading that reads as a missing list.
 */
export async function ownerGuidance(
  db: Parameters<typeof keepNotes>[0],
  workspaceId: string,
  projectId: string | null = null,
): Promise<string> {
  // D15 — inside a project, the site's instructions PLUS that project's.
  // `ownerNotes` does the widening; nothing here decides it.
  return instructionsSection(await ownerNotes(db as never, workspaceId, projectId));
}

export function instructionsSection(rows: ReadonlyArray<{ kind: string; statement: string }>): string {
  if (rows.length === 0) return '';
  return [
    '',
    'WHAT THE OWNER HAS TOLD YOU ABOUT THIS SITE. Use it to decide what matters and how to word',
    'things. It is NOT a reading: nothing here may be quoted as a figure, and a number that appears',
    'in one of these lines is not evidence of anything.',
    ...rows.map((r) => `- (${r.kind}) ${r.statement}`),
  ].join('\n');
}
