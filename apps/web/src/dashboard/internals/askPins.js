// D6 / D7 — THE PINNED GRID'S OWN RULES, decided without a DOM.
//
// A pin keeps the QUESTION. Pressing it re-runs the full turn, but only when
// there is new data to run it over — so the grid has to be able to say, from
// stored state alone, what state each pin is in and what its button does.

/**
 * What one pin card says under its question.
 *
 * `running`  a re-run is in flight; a second press must not start another
 * `fresh`    it ran and nothing has arrived since — the answer stands
 * `stale`    something arrived; pressing it will re-run
 * `new`      it has never run
 *
 * The LINE is what the owner reads. "as of ‹time› · nothing new since" is the
 * one that matters: it says both how old the answer is and why it was not
 * re-run, which is the difference between a cached answer and a stale one.
 */
/**
 * @param {{ running?: boolean, asOf?: string | null, hasNew?: boolean }} state
 * @returns {{ kind: string, line: string }}
 */
export function pinState({ running = false, asOf = null, hasNew = false }) {
  if (running) return { kind: 'running', line: 'Refreshing…' };
  if (!asOf) return { kind: 'new', line: 'Not run yet' };
  if (hasNew) return { kind: 'stale', line: `as of ${asOf} · new events since` };
  return { kind: 'fresh', line: `as of ${asOf} · nothing new since` };
}

/**
 * WHAT PRESSING PIN OFFERS TO SAVE.
 *
 * The question, editable, BEFORE it is saved — a follow-up ("and last week?")
 * means nothing without its thread, and pinning one verbatim would keep a
 * question that cannot answer itself. The owner sees what will be re-run and
 * can make it stand alone.
 */
export function pinDraft(turn) {
  const question = String(turn?.question ?? '').trim();
  return { prompt: question, canSave: question !== '' };
}
