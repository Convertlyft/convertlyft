/**
 * THE RELATED TAIL, STRIPPED BEFORE THE GATE (DESIGN.md D5).
 *
 * The narration spine asks the model to end every answer with a line reading
 * `RELATED:` and three `- ` lines — the follow-ups a person might type next.
 * Those lines are NOT the answer: they are not painted, not stored as text,
 * and — the part that matters — not gated. A follow-up like "Which three
 * pages lost rank?" carries a digit on purpose, and the citation gate would
 * withhold the whole answer for it if the tail reached the gate.
 *
 * So the tail is split off HERE, on the token stream, before `gate.push`.
 * Same technique the gate uses for a trailing `{`: a suffix that could still
 * become the marker is HELD until the next chunk decides it. Trailing
 * whitespace before the marker is held with it, so an answer ending
 * "…first.\n\nRELATED:" is stored as "…first." rather than with two stray
 * newlines.
 *
 * Pure. No I/O. Seam-tested in tests/ask-related.test.ts.
 */

export const RELATED_MARKER = 'RELATED:';

/**
 * THE NOTES SLOT (T3.3) rides the same held tail, after the follow-ups. Each
 * line is `- kind | statement | cite: id` (the cite only for a finding). Like
 * RELATED it is never painted, stored as answer text, or gated as prose — it
 * is validated and written by `ask-notes.ts` after the turn is over.
 */
export const NOTES_MARKER = 'NOTES:';
export const MAX_NOTES = 3;
export const MAX_NOTE_CHARS = 300;

export interface ParsedNote {
  kind: string;
  statement: string;
  cite: string | null;
}

/** How many follow-ups ride out, and how long one may be. */
export const MAX_RELATED = 3;
export const MAX_RELATED_CHARS = 160;

export interface RelatedSplitter {
  /** Feed one chunk; returns the text that is safe to forward to the gate. */
  push(text: string): string;
  /** Flush. `rest` is a held partial prefix that turned out not to be the
   *  marker — forward it to the gate as text. `items` are the follow-ups;
   *  `notes` is what the turn may keep, still unvalidated. */
  end(): { rest: string; items: string[]; notes: ParsedNote[] };
}

/** The length of the longest suffix of `text` that is whitespace followed by
 *  a PROPER prefix of the marker — the part that might still become it. */
function holdable(text: string): number {
  for (let n = Math.min(text.length, RELATED_MARKER.length - 1); n > 0; n -= 1) {
    if (RELATED_MARKER.startsWith(text.slice(text.length - n))) {
      let start = text.length - n;
      while (start > 0 && /\s/.test(text[start - 1] as string)) start -= 1;
      return text.length - start;
    }
  }
  let start = text.length;
  while (start > 0 && /\s/.test(text[start - 1] as string)) start -= 1;
  return text.length - start;
}

/** The follow-ups stop where the notes begin. */
function beforeNotes(tail: string): string {
  const at = tail.indexOf(NOTES_MARKER);
  return at === -1 ? tail : tail.slice(0, at);
}

export function parseNotes(tail: string): ParsedNote[] {
  const at = tail.indexOf(NOTES_MARKER);
  if (at === -1) return [];
  const out: ParsedNote[] = [];
  for (const raw of tail.slice(at + NOTES_MARKER.length).split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('- ') || line.length > MAX_NOTE_CHARS) continue;
    const [kind = '', statement = '', ...rest] = line.slice(2).split('|').map((p) => p.trim());
    const citePart = rest.find((p) => /^cite:/i.test(p)) ?? '';
    const cite = citePart.replace(/^cite:\s*/i, '').replace(/^\{\{|\}\}$/g, '').trim() || null;
    if (kind === '' || statement === '') continue;
    out.push({ kind: kind.toLowerCase(), statement, cite });
    if (out.length >= MAX_NOTES) break;
  }
  return out;
}

export function parseRelated(tail: string): string[] {
  return beforeNotes(tail)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2).trim())
    .filter((line) => line.length > 0 && line.length <= MAX_RELATED_CHARS)
    .slice(0, MAX_RELATED);
}

export function createRelatedSplitter(): RelatedSplitter {
  let held = '';
  /** Null until the marker has been seen; everything after it lands here. */
  let tail: string | null = null;

  return {
    push(text: string): string {
      if (tail !== null) {
        tail += text;
        return '';
      }
      const buffer = held + text;
      const at = buffer.indexOf(RELATED_MARKER);
      if (at !== -1) {
        held = '';
        tail = buffer.slice(at + RELATED_MARKER.length);
        // The whitespace the model put before the marker is not answer either.
        return buffer.slice(0, at).replace(/\s+$/, '');
      }
      const keep = holdable(buffer);
      held = buffer.slice(buffer.length - keep);
      return buffer.slice(0, buffer.length - keep);
    },
    end(): { rest: string; items: string[]; notes: ParsedNote[] } {
      if (tail === null) {
        const rest = held;
        held = '';
        return { rest, items: [], notes: [] };
      }
      return { rest: '', items: parseRelated(tail), notes: parseNotes(tail) };
    },
  };
}
