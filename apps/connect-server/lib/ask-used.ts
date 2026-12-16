/**
 * D17 — "USED N NOTES", AND WHY IT IS A RECEIPT RATHER THAN A QUOTE.
 *
 * An answer that used a note used to QUOTE it, word for word, inside the
 * prose. Two things followed: the answer got longer without getting more
 * informative, and an old note's numbers were re-published as though this turn
 * had just read them — which is the one thing this product refuses to do.
 *
 * So the turn records WHICH rows it drew on, by id, and the page says "Used N
 * notes" with them listed. The owner sees what carried forward without reading
 * it back, and every figure in the answer is still something this turn
 * measured.
 *
 * SPLIT THREE WAYS, because they are three different claims:
 *   what you told Ask   — the owner's instructions (author `owner`)
 *   what Ask noted      — the agent's own decisions, preferences, questions
 *   what was concluded  — findings, which carry a receipt and a window
 */

import type { PgDriver } from './connections-store.ts';

export interface UsedNotes {
  /** Memory ids, whatever kind. */
  notes: string[];
  /** Memory ids of `finding` kind — conclusions with evidence behind them. */
  findings: string[];
}

export interface UsedGroup {
  label: string;
  statements: string[];
}

/** Nothing on file is a real answer, and it is said as one. The alternative —
 *  saying nothing — reads as a step that was skipped rather than a step that
 *  found nothing. */
export const NOTHING_ON_FILE = 'Checked what this site already concluded — nothing on file yet';

interface Row {
  id: string;
  kind: string;
  statement: string;
  author?: 'owner' | 'ask';
}

/** What the turn drew on, as ids, from the rows the recall floor returned. */
export function usedFrom(rows: ReadonlyArray<Row>): UsedNotes {
  return {
    notes: rows.map((r) => r.id),
    findings: rows.filter((r) => r.kind === 'finding').map((r) => r.id),
  };
}

/**
 * The receipt the frames carry, grouped.
 *
 * A group with nothing in it is DROPPED rather than shown empty: "what you
 * told Ask: none" is a sentence about an absence nobody asked about.
 */
export function usedReceipt(rows: ReadonlyArray<Row>): { count: number; line: string; groups: UsedGroup[] } {
  if (rows.length === 0) return { count: 0, line: NOTHING_ON_FILE, groups: [] };
  const pick = (test: (r: Row) => boolean, label: string): UsedGroup | null => {
    const statements = rows.filter(test).map((r) => r.statement);
    return statements.length > 0 ? { label, statements } : null;
  };
  const groups = [
    pick((r) => r.author === 'owner', 'What you told Ask'),
    pick((r) => r.author !== 'owner' && r.kind !== 'finding', 'What Ask noted'),
    pick((r) => r.kind === 'finding', 'What this site already concluded'),
  ].filter((g): g is UsedGroup => g !== null);
  return {
    count: rows.length,
    line: `Used ${rows.length} ${rows.length === 1 ? 'note' : 'notes'}`,
    groups,
  };
}

/**
 * Record what this turn drew on.
 *
 * WRITTEN FROM HERE RATHER THAN THROUGH `finishTurn`, deliberately: the turn
 * outcome is a contract every lane has to fill, and a lane that computed no
 * recall would have to pass an empty object to satisfy it. One column, one
 * writer, and a turn that never called `cvl_recall` simply leaves it NULL —
 * which is what "no record" means everywhere else on this row.
 */
export async function recordUsed(db: PgDriver, turnId: string, used: UsedNotes): Promise<void> {
  await db.query(`update ask_turns set used_notes = $2::jsonb where id = $1`, [
    turnId,
    JSON.stringify(used),
  ]);
}

/** The rows a `cvl_recall` outcome carried, if it ran and succeeded. */
export function recallRows(outcomes: ReadonlyArray<{ ok: boolean; name: string; payload?: unknown }>): Row[] {
  const found = outcomes.find((o) => o.ok && o.name === 'cvl_recall');
  const rows = (found?.payload as { rows?: unknown })?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.filter(
    (r): r is Row =>
      typeof r === 'object' && r !== null && typeof (r as Row).id === 'string' && typeof (r as Row).statement === 'string',
  );
}
