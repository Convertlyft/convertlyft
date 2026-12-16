/**
 * THE LEDGER, AS THE MODEL SEES IT (T3.4).
 *
 * Recall rows used to arrive in the brief as ordinary citations — a
 * `recall.0_statement` line indistinguishable in shape from a metric. The model
 * could quote them, and could not tell a decision the owner made from a
 * measurement that was taken, nor how old either was, nor whether the
 * evidence behind a finding still existed. Three facts it was never shown.
 *
 * THE CITATIONS STAY EXACTLY AS THEY ARE, because the gate needs an id to
 * resolve a quoted statement. What changes is that they are ALSO rendered as
 * one section, grouped by kind, each row carrying the age and evidence words
 * the tool now publishes (`apps/mcp-server/lib/tools/work.ts`). The section is
 * read; the ids are quoted. Nothing here adds a claim the reading did not make.
 */
import type { CitationPayload } from './ask-gate.ts';

const PREFIX = 'recall.';
const ORDER = ['a finding', 'a decision', 'a preference', 'an open question'];

interface RecallRow {
  index: number;
  kind: string;
  statement: string;
  age: string | null;
  evidence: string | null;
}

function rowsOf(citations: CitationPayload): RecallRow[] {
  const byIndex = new Map<number, RecallRow>();
  for (const c of Object.values(citations)) {
    if (!c.id.startsWith(PREFIX)) continue;
    const m = c.id.match(/^recall\.(\d+)_(statement|kind|age|evidence)$/);
    if (!m) continue;
    const index = Number(m[1]);
    const row = byIndex.get(index) ?? { index, kind: '', statement: '', age: null, evidence: null };
    if (m[2] === 'statement') row.statement = c.value;
    else if (m[2] === 'kind') row.kind = c.value;
    else if (m[2] === 'age') row.age = c.value;
    else row.evidence = c.value;
    byIndex.set(index, row);
  }
  return [...byIndex.values()].filter((r) => r.statement !== '').sort((a, b) => a.index - b.index);
}

/** The section's lines, or none when the turn recalled nothing. */
export function recallSection(citations: CitationPayload): string[] {
  const rows = rowsOf(citations);
  if (rows.length === 0) return [];
  const lines = ['', 'WHAT THIS WORKSPACE ALREADY KNOWS — kept by earlier turns. Cite each one by its id like any figure;'];
  lines.push('say when a fresh figure disagrees with it, and say when you answered from here rather than fresh:');
  const kinds = [...new Set(rows.map((r) => r.kind))].sort((a, b) => {
    const ia = ORDER.indexOf(a);
    const ib = ORDER.indexOf(b);
    return (ia === -1 ? ORDER.length : ia) - (ib === -1 ? ORDER.length : ib);
  });
  for (const kind of kinds) {
    lines.push(`${kind.toUpperCase()}:`);
    for (const r of rows.filter((row) => row.kind === kind)) {
      const meta = [r.age, r.evidence].filter(Boolean).join('; ');
      lines.push(`- {{recall.${r.index}_statement}}${meta ? ` (${meta})` : ''}`);
    }
  }
  return lines;
}
