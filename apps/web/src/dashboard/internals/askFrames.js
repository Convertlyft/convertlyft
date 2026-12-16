// Ask's SSE frames, reduced onto one turn.
//
// EXTRACTED FROM THE RUNTIME HOOK so the protocol has a pure seam
// (apps/web/tests/ask-frames.test.ts). Every frame the connect service sends
// (DESIGN v2 §2) lands here as `(turn, event, data) → patch`; the hook only
// applies the patch to the turn it belongs to.
//
// TWO ENGINES, ONE REDUCER. The service that is live today sends `status`,
// `meta`, `text`, `citation`, `note`, `refused`, `done`. The extended one adds
// `step`, `related`, and `parts`/`steps`/`related`/`share_token`/`feedback`
// on `done`. A `done` without the new fields keeps what the stream built —
// the parts assembled live from text and citation frames, no steps, no
// related — so the current production service renders through this client
// unchanged.
//
// WHAT THIS SITE CANNOT PRODUCE A NUMBER FOR arrives on the `meta` frame and
// again on the `done` frame, because a response a proxy buffered arrives as
// one JSON body and `done` is the only frame that client ever sees. Read off
// both; the digest prints the list, the chat body does not (owner, 08-29).
//
// THE READINGS ARE DONE LONG BEFORE THE FIRST WORD IS. Measured on staging
// over ten turns (2026-08-31): readings finished ~4s, first token ~9.4s. The
// `meta` frame is sent the moment the readings are done and carries the whole
// citation sheet on `readings` — the same shape the in-sentence `citation`
// frames carry. It lands on the turn's citations HERE, so the page has real
// measured figures to show while the model is still writing. An engine that
// sends no `readings` leaves the sheet empty exactly as before.

import { ASK_PANE } from '../../../../../packages/db/src/owner-words';

/** A fresh pending turn, before any frame has arrived for it. */
export function pendingTurn(key, question) {
  return {
    applied: [],
    execute: [],
    id: key,
    question,
    answer: '',
    status: 'streaming',
    mode: 'model',
    modeLine: null,
    citations: [],
    // The ordered runs the answer is made of — text, and the figures the
    // server rendered — built live and replaced by `done.parts` at the end.
    parts: [],
    steps: [],
    related: [],
    refusal: null,
    costUsd: null,
    firstTokenMs: null,
    spend: null,
    couldNotRead: [],
    toolsUsed: [],
    skills: [],
    proposals: [],
    cannotMeasure: [],
    feedback: null,
    shareToken: null,
    statusLine: null,
    // The one question this turn may end on (T5.2). Null until an `ask`
    // frame — or `done` carrying one — says otherwise.
    asked: null,
  };
}

/** Text appended to the run list, coalesced onto a trailing text run. */
function appendText(parts, s) {
  if (!s) return parts;
  const last = parts[parts.length - 1];
  if (last && last.t === 'text') return [...parts.slice(0, -1), { t: 'text', s: last.s + s }];
  return [...parts, { t: 'text', s }];
}

/** The question an `ask` frame (or `done.ask`) carries, or null. */
function askedFrom(frame) {
  if (!frame || typeof frame.question !== 'string') return null;
  return {
    turnId: frame.turn_id ?? null,
    question: frame.question,
    options: Array.isArray(frame.options) ? frame.options : [],
    answer: null,
  };
}

/** A step upserted by id, in first-arrival order. */
function upsertStep(steps, frame) {
  const next = {
    id: frame.id,
    label: frame.label,
    state: frame.state,
    ...(typeof frame.ms === 'number' ? { ms: frame.ms } : {}),
  };
  const at = steps.findIndex((s) => s.id === frame.id);
  if (at === -1) return [...steps, next];
  return steps.map((s, i) => (i === at ? next : s));
}

/** Nothing spins after the turn has ended. */
function closeSteps(steps) {
  return steps.map((s) => (s.state === 'running' ? { ...s, state: 'done' } : s));
}

/**
 * The citation sheet, folded in by id — a row already on the turn is REFRESHED
 * IN PLACE, a new one is appended in arrival order.
 *
 * MERGED, NOT REPLACED, and that is the whole subtlety. The `meta` frame's
 * rows carry `value` and `unit`; the gate's in-sentence `citation` frames
 * carry the value AS RENDERED in the sentence and neither of those fields. A
 * blind overwrite would therefore blank the figure the ledger is already
 * showing, mid-answer, in front of the reader.
 */
function upsertReadings(citations, rows) {
  if (!Array.isArray(rows) || rows.length === 0) return citations;
  const out = [...citations];
  for (const row of rows) {
    if (!row || typeof row.id !== 'string') continue;
    const at = out.findIndex((c) => c.id === row.id);
    if (at === -1) out.push(row);
    else out[at] = { ...out[at], ...row };
  }
  return out;
}

/**
 * The patch one frame makes to the turn it belongs to. Returns `{}` for a
 * frame this client does not read.
 */
export function reduceFrame(t, event, frame) {
  switch (event) {
    case 'status':
      return { statusLine: frame.text };
    case 'step':
      return { steps: upsertStep(t.steps ?? [], frame) };
    case 'reasoning':
      // WORKING NOTES — live only. Appended while the model deduces, shown in
      // the thinking state, and never stored: a reopened thread carries the
      // answer and its citations, not the scratch.
      return { reasoning: (t.reasoning ?? '') + frame.text };
    case 'meta':
      return {
        mode: frame.mode,
        modeLine: frame.mode_line,
        toolsUsed: frame.tools ?? [],
        skills: frame.skills ?? [],
        // NOMINATED SERVER-SIDE off a fixed menu, with the card copy written
        // there. Ephemeral by design: a spend button that reappears days later
        // is worse than one that expired.
        proposals: frame.proposals ?? [],
        couldNotRead: frame.could_not_read ?? [],
        // The server withheld those figures rather than publishing a zero, and
        // sent the reason instead.
        cannotMeasure: frame.cannot_measure ?? [],
        // THE SHEET, SECONDS BEFORE THE FIRST TOKEN. Same store the `citation`
        // frames fill, so the ledger the finished turn shows is the ledger the
        // wait shows. The turn is still `streaming` and the answer is
        // untouched — nothing here says a word has been written.
        citations: upsertReadings(t.citations ?? [], frame.readings),
      };
    case 'text':
      return { answer: t.answer + frame.text, parts: appendText(t.parts ?? [], frame.text) };
    case 'citation':
      return {
        answer: t.answer + frame.text,
        // Upserted, so a reading the sheet already listed is refreshed rather
        // than listed a second time — and a figure the answer cites twice is
        // still one row. The PROSE keeps both runs; the fold is the evidence
        // sheet's, not the answer's.
        citations: upsertReadings(t.citations ?? [], [frame]),
        parts: [...(t.parts ?? []), { t: 'cite', id: frame.id, s: frame.text }],
      };
    /* SOMETHING CHANGED (D15). The turn keeps a list rather than one, because a
       turn may change up to three things, and each carries its own room and
       URL. `AskApplied` renders them; a page showing that room refetches. */
    case 'applied':
      return { applied: [...(t.applied ?? []), frame] };
    /* AN INSTRUCTION THE PAGE CARRIES OUT (§4.3). Held on the turn; the
       surface that mounted the thread performs it, because only the browser has
       the session `/seo/action` accepts. */
    case 'execute':
      return { execute: [...(t.execute ?? []), frame] };
    case 'note':
      return { refusal: frame.text };
    case 'related':
      return { related: Array.isArray(frame.items) ? frame.items : [] };
    case 'rewrite':
      // THE FIRST DRAFT WAS WITHHELD AND IS BEING WRITTEN AGAIN (2026-09-01).
      // The paint is cleared for the same reason a refusal clears it — a
      // half-answer with a figure in it is the thing being withheld — but the
      // turn stays live: the readings sheet stands, the status line says what
      // is happening, and the second draft streams into an empty box.
      return { answer: '', parts: [], status: 'streaming', refusal: null, statusLine: `${ASK_PANE.checkingFigures}…` }; // CVL-770: the owner's words (live check, 3 Nov)
    case 'refused':
      // THE PAINT IS CLEARED. Whatever was on screen is withdrawn rather than
      // left sitting above a refusal, because a half-answer with a
      // real-looking figure in it is the exact thing being withheld.
      return { answer: '', citations: [], parts: [], status: 'refused', refusal: frame.reason };
    case 'ask':
      // ONE QUESTION, RAW LABELS. "(Recommended)" stays in the label here; the
      // card parses it out. The turn id rides along so the answer can name it.
      return { asked: askedFrom(frame) };
    case 'done':
      return {
        id: frame.turn_id ?? t.id,
        answer: frame.answer ?? '',
        // The guide lane's done frame carries no status; a finished stream
        // with an answer is a ready turn.
        status: frame.status ?? 'ready',
        mode: frame.mode ?? 'model',
        modeLine: frame.mode_line ?? null,
        citations: frame.citations ?? [],
        parts: Array.isArray(frame.parts) ? frame.parts : (t.parts ?? []),
        steps: Array.isArray(frame.steps) ? frame.steps : closeSteps(t.steps ?? []),
        related: Array.isArray(frame.related) ? frame.related : (t.related ?? []),
        refusal: frame.refusal ?? null,
        costUsd: frame.cost_usd ?? null,
        firstTokenMs: frame.first_token_ms ?? null,
        spend: frame.spend ?? null,
        toolsUsed: frame.tools_used ?? [],
        skills: frame.skills ?? [],
        proposals: frame.proposals ?? [],
        couldNotRead: frame.could_not_read ?? [],
        // AGAIN ON THE FINAL FRAME — see the header.
        cannotMeasure: frame.cannot_measure ?? [],
        feedback: typeof frame.feedback === 'number' ? frame.feedback : (t.feedback ?? null),
        shareToken: frame.share_token ?? null,
        // AGAIN ON DONE, like cannot_measure: a buffered response fires only
        // this frame. Absent (an older engine) keeps what the stream built;
        // null means the turn asked nothing.
        asked: frame.ask === undefined ? (t.asked ?? null) : askedFrom(frame.ask),
        statusLine: null,
      };
    default:
      return {};
  }
}

/**
 * One stored turn, as the page renders it. Moved here from askRuntime.js at
 * the 500-line ceiling: a stored row and a live frame both become the view
 * `pendingTurn` defines, so both mappers belong on this seam.
 */
export function toView(row) {
  return {
    id: row.id,
    question: row.question,
    answer: row.answer,
    status: row.status,
    mode: row.mode,
    modeLine: null,
    citations: row.citations ?? [],
    // The ordered runs (text and server-rendered figures) the answer is made
    // of, the per-tool steps, the follow-ups, the thumb and the public link —
    // all read back off the row. An old row carries none of them and the
    // answer falls back to its flat text.
    parts: Array.isArray(row.parts) ? row.parts : [],
    steps: Array.isArray(row.steps) ? row.steps : [],
    related: Array.isArray(row.related) ? row.related : [],
    feedback: typeof row.feedback === 'number' ? row.feedback : null,
    shareToken: row.share_token ?? null,
    // THE CARDS (0153). What the writes changed comes back as it was painted.
    // The approval cards come back EXPIRED — a rendered state, not a silent
    // absence — because a spend button priced against another day's ceiling
    // is worse than one that says it expired. `execute` never comes back:
    // it is an instruction the browser carried out once.
    applied: Array.isArray(row.applied) ? row.applied : [],
    proposals: Array.isArray(row.proposals) ? row.proposals.map((p) => ({ ...p, expired: true })) : [],
    execute: [],
    refusal: row.refusal ?? null,
    costUsd: row.cost_usd,
    firstTokenMs: row.first_token_ms,
    spend: null,
    couldNotRead: [],
    toolsUsed: row.tools_used ?? [],
    skills: row.skills ?? [], // 0150 gave this a column; before it, nothing to read.
    // The question this turn ended on and the answer it got (0151). The same
    // shape the `ask` frame leaves, so the card reads one thing on reopen and live.
    asked:
      row.asked && typeof row.asked.question === 'string'
        ? { turnId: row.id, question: row.asked.question, options: row.asked.options ?? [], answer: row.asked.answer ?? null }
        : null,
    // STORED WITH THE TURN, and read back rather than recomputed. An answer
    // that carried "we cannot measure conversions here" the day it was
    // written, shown without it a day later, is a different and worse answer.
    cannotMeasure: row.cannot_measure ?? [],
    statusLine: null,
  };
}
