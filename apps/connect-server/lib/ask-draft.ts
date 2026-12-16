/**
 * THE DRAFT, THROUGH THE GATE — and the one rewrite a refused draft gets.
 *
 * Split out of `ask-turn.ts` at the 500-line ceiling (2026-09-01), by domain:
 * `ask-turn.ts` is the turn — refuse, route, read, record — and this is the
 * narration half of it: one streamed model call, every token through the
 * citation gate, and the decision to try once more.
 *
 * WHY THE REWRITE EXISTS (docs/design/JARVIS-BASELINE.md §1, class 5). Five
 * of 147 production turns were refused by the gate — a stray numeral, a
 * "because" beside a figure — and every one threw the whole answer away:
 * about $0.10 spent, nothing shown, the person handed a refusal. The gate was
 * right each time. What was missing was the step a colleague takes: told
 * exactly what was wrong, write it again. So the first draft HOLDS its
 * refusal off the wire, the page is told the draft is being rewritten, and
 * the model gets the reason and the exact token that tripped it. A second
 * refusal is final and goes out as it always did — nothing follows it. Both
 * drafts are paid for and both costs are recorded.
 *
 * NOTHING ABOUT THE GATE CHANGES. Same arithmetic on every token of both
 * drafts; the rewrite is a second chance to satisfy it, never a way round it.
 */
import type { CitationPayload } from './ask-gate.ts';
import { createAskGate } from './ask-gate.ts';
import { narrateAsk, type Exchange, type NarrationResult } from './ask-narrate.ts';
import { createRelatedSplitter, type ParsedNote } from './ask-related.ts';
import { applyGate, type TurnResult, type sink } from './ask-stream.ts';
import { REWRITE_STEP, WRITE_STEP, repairNote } from './ask-copy.ts';
import type { AskStep } from './ask-store.ts';
import type { VendorCallHook } from '../../../packages/db/src/vendor-calls.ts';
import { PlatformBlocked, narrateAskWorstUsd, withPlatformHold } from './ask-ledger.ts';
import type { PgDriver } from './connections-store.ts';

export interface DraftDeps {
  /** CVL-654: each draft's model call holds its worst case on this workspace's platform day (withPlatformHold). */
  store: PgDriver;
  ws: string;
  key: string;
  fetchImpl: typeof fetch;
  spine: string;
  brief: string;
  question: string;
  history: readonly Exchange[];
  citations: CitationPayload;
  state: TurnResult;
  out: ReturnType<typeof sink>;
  smallTalk: boolean;
  step: (step: AskStep) => void;
  record: (step: AskStep) => void;
  /** 0265: the ledger hook, passed through to every draft's model call. */
  onVendorCall?: VendorCallHook;
}

export interface DraftOutcome {
  narration: NarrationResult;
  live: boolean;
  tail: { items: string[]; rest: string; notes: ParsedNote[] };
  /** What the FIRST draft cost when a second was written; zero otherwise. */
  repairCost: number;
}

/**
 * ONE NARRATION, THROUGH THE GATE. The gate, the RELATED splitter and the
 * painted state are fresh for each call — a rewrite starts from nothing, on
 * the wire and in the row.
 *
 * THE RELATED TAIL IS SPLIT OFF BEFORE THE GATE (D5): every token the model
 * writes passes through the splitter, which holds back the RELATED: suffix
 * and forwards only the answer. The follow-ups may carry digits and are
 * never gated, because they are never claimed.
 *
 * THE WRITING STEP CLOSES ON THE FIRST WORD, not when the stream ends. Its
 * `ms` IS the time to first token — the figure `first_token_ms` stores — so
 * closing it after the last chunk stated a fact about a moment long past,
 * with the checklist unfinished beside a half-written answer. The token that
 * counts is the first to reach the GATE: the RELATED splitter may hold a
 * prefix back, and the answer has not begun on text nobody will see.
 */
async function attempt(
  d: DraftDeps,
  stepId: 'write' | 'rewrite',
  stepLabel: string,
  note: string | null,
  holdRefusal: boolean,
): Promise<Omit<DraftOutcome, 'repairCost'>> {
  const { state, out, smallTalk, step, record } = d;
  const gate = createAskGate(d.citations);
  const splitter = createRelatedSplitter();
  state.status = 'streaming';
  state.answer = '';
  state.citations = [];
  state.parts = [];
  state.refusal = null;
  state.refusalDetail = undefined;
  let live = true;
  let firstWord: number | null = null;
  const writeStarted = Date.now();
  if (!smallTalk) step({ id: stepId, label: stepLabel, state: 'running' });
  const feed = (text: string): void => {
    if (!live) return;
    const safe = splitter.push(text);
    if (!safe) return;
    if (firstWord === null && !smallTalk) {
      firstWord = Date.now() - writeStarted;
      step({ id: stepId, label: stepLabel, state: 'done', ms: firstWord });
    }
    live = applyGate(gate.push(safe), state, out, { holdRefusal });
  };
  // CVL-654: HELD on the platform day for the call's worst case, let go once its vendor_calls row is written; a
  // refused hold throws PlatformBlocked before the vendor is asked, and the turn refuses with the platform sentence.
  const ask: Parameters<typeof narrateAsk>[0] =
    // THE SPINE PLUS WHATEVER EXPERTISE THE ROUTER LOADED. The skill text
    // changes how the answer reasons, never what it may claim — the gate
    // holds the same arithmetic on every token either way.
    {
      key: d.key,
      fetchImpl: d.fetchImpl,
      spine: d.spine,
      brief: note ? `${d.brief}\n\n${note}` : d.brief,
      question: d.question,
      history: d.history,
      // WORKING NOTES, LIVE AND EPHEMERAL. Streamed to the thinking state
      // and discarded: they are the model deducing, not the answer, and the
      // stored turn carries none of them. The client labels them as working
      // notes; the citations below remain the only figures that CLAIM.
      onReasoning: (text) => {
        if (live) out.send('reasoning', { text });
      },
      onVendorCall: d.onVendorCall,
    };
  const held = await withPlatformHold(d.store, d.ws, narrateAskWorstUsd(ask), () => narrateAsk(ask, feed));
  if ('blocked' in held) throw new PlatformBlocked(held.blocked);
  const narration = held.value;
  // A held partial prefix that never became the marker is answer text, and
  // it goes through the gate like every other token before the gate closes.
  const tail = splitter.end();
  if (live && tail.rest) live = applyGate(gate.push(tail.rest), state, out, { holdRefusal });
  if (live) live = applyGate(gate.end(), state, out, { holdRefusal });
  // THE ROW TAKES THE CANONICAL FIGURE — `narration.firstTokenMs`, the one
  // `first_token_ms` stores — rather than the live measurement the frame
  // carried a millisecond earlier. A stream that produced no token has no
  // such figure, reports the elapsed time, and is SENT here because no frame
  // went out for it.
  if (!smallTalk) {
    const ms = narration.firstTokenMs ?? firstWord ?? Date.now() - writeStarted;
    if (!live) record({ id: stepId, label: stepLabel, state: 'failed', ms });
    else if (firstWord === null) step({ id: stepId, label: stepLabel, state: 'done', ms });
    else record({ id: stepId, label: stepLabel, state: 'done', ms });
  }
  return { narration, live, tail };
}

/** The exact problem, in the words the second draft is told. */
function problemOf(state: TurnResult): string {
  const d = state.refusalDetail;
  if (!d) return 'the gate refused the draft';
  switch (d.kind) {
    case 'numeral':
      return `you wrote "${d.word}", which is not in any reading`;
    case 'change':
      return `you wrote "${d.word}" next to ${d.label.toLowerCase()}, which is a claim of change`;
    case 'unknown_ref':
      return `you referred to {{${d.id}}}, which is not a reading id`;
    default:
      return 'a citation was left unfinished';
  }
}

/**
 * Write the answer; on a refusal, write it once more with the reason. May
 * throw what `narrateAsk` throws — the turn turns that into its failed path.
 */
export async function draftAnswer(d: DraftDeps): Promise<DraftOutcome> {
  // THE FIRST DRAFT HOLDS ITS REFUSAL. A substantive turn gets one rewrite; a
  // conversational one does not, and its refusal — rare, since small talk
  // carries no figures — goes out at once as it always did.
  const first = await attempt(d, 'write', WRITE_STEP, null, !d.smallTalk);
  if (first.live || d.smallTalk || !d.state.refusalDetail) {
    if (!first.live) {
      // No rewrite for this one: the held refusal is final, and it goes out
      // now — the last frame before `done`, as the wire's rule requires.
      d.out.send('refused', { reason: d.state.refusal });
    }
    return { ...first, repairCost: 0 };
  }
  const repairCost = first.narration.costUsd ?? 0;
  const note = repairNote(d.state.refusal ?? '', problemOf(d.state));
  d.out.send('rewrite', { reason: d.state.refusal });
  const second = await attempt(d, 'rewrite', REWRITE_STEP, note, false);
  return { ...second, repairCost };
}
