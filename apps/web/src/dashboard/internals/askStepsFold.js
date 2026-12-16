// Whether a finished turn's steps fold behind one line — decided here, as a
// pure function, so the four rules can be tested without a DOM.
//
// THE FOUR RULES (T5.5, JARVIS-MEMORY-SPEC stories 31–34):
//   1. Fold only on success. A turn that failed, refused, stopped or was cut
//      short keeps every step visible — the steps ARE the explanation of what
//      went wrong, and hiding them behind "Finished · 4 steps" is the page
//      saying it finished when it did not.
//   2. Never reorder existing rows. The list a person watched grow is the list
//      they open afterwards, in the order it grew.
//   3. Never fold over keyboard focus. If focus is inside the block when the
//      turn ends, the block stays open; a fold that moves focus is a reflow
//      under the person's hands.
//   4. Hide a metric rather than show a partial total. A total of the ms is
//      shown only when every step reported one; a sum over some of them is a
//      number that looks whole and is not — the exact class of figure this
//      product refuses to print.

/** Every step carries a numeric ms, or there is no total to show. */
export function totalMs(steps) {
  let sum = 0;
  for (const s of steps) {
    if (typeof s?.ms !== 'number' || !Number.isFinite(s.ms)) return null;
    sum += s.ms;
  }
  return steps.length > 0 ? sum : null;
}

/**
 * HOW THE TURN WORKED IS NOT WHAT IT READ (R2).
 *
 * The router and the writer are the machinery of a turn; the readings are the
 * things it went and looked at. "Read 8 things" over a list that counts the
 * router and the writer twice is a bigger number describing less. Reading
 * steps carry a tool's own name as their id, so these two are the exceptions
 * and everything else is a reading.
 */
const MACHINERY = new Set(['route', 'write', 'rewrite']);

/**
 * The one line a finished turn collapses to: "Read 3 things · 20 seconds".
 *
 * NO MILLISECONDS. The per-step ms were the loudest thing on the page and told
 * a non-technical owner nothing; the whole time does, and it is said in whole
 * seconds. Never "0 seconds" for a turn that really ran — a turn that took
 * 120ms took a moment, not no time — so the floor is one second.
 *
 * THE TIME IS DROPPED RATHER THAN GUESSED. If any step reported no ms, there
 * is no whole total to state, and a sum over some of them is a number that
 * looks whole and is not (`totalMs` rule 4). The line then says only what was
 * read, which is still true.
 *
 * @param {{ status?: string, steps?: Array<{id:string,state:string,ms?:number}> }} input
 * @returns {string | null} null when there is nothing to show a line about.
 */
export function traceLine({ status, steps }) {
  const rows = Array.isArray(steps) ? steps : [];
  if (rows.length === 0) return null;
  void status;
  const read = rows.filter((s) => !MACHINERY.has(s?.id)).length;
  const things = `Read ${read} ${read === 1 ? 'thing' : 'things'}`;
  const ms = totalMs(rows);
  if (ms === null) return things;
  const seconds = Math.max(1, Math.round(ms / 1000));
  return `${things} · ${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
}

/**
 * @param {{ status?: string, steps?: Array<{id:string,label:string,state:string,ms?:number}>, hasFocus?: boolean }} input
 * @returns {{ open: boolean, totalMs: number | null, steps: Array }}
 */
export function foldDecision({ status, steps, hasFocus = false }) {
  const rows = Array.isArray(steps) ? steps : [];
  const succeeded = status === 'ready';
  const anyFailed = rows.some((s) => s?.state === 'failed');
  // Rule 1 and rule 3. `anyFailed` is belt and braces: a turn can end `ready`
  // with one floor reading failed (the answer stands on the readings that did
  // work), and that failed row is still the thing the person needs to see.
  const open = !succeeded || anyFailed || Boolean(hasFocus);
  return { open, totalMs: totalMs(rows), steps: rows };
}
