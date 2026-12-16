/**
 * THE WIRE — one writer for both transport shapes, and the gate applied to it.
 * Split from ask-turn.ts at the 500-line ceiling (2026-08-26). The comments
 * moved with the code they explain.
 */
import type http from 'node:http';
import type { Citation, CitationPayload, GateEvent, RefusalDetail } from './ask-gate.ts';
import type { AskPart, AskStep, AskTurnStatus } from './ask-store.ts';
export interface Frame {
  event: string;
  data: unknown;
}

/** One writer for both shapes: a live SSE stream, or the same frames collected
 *  and answered as one JSON body. The client falls back to JSON on a
 *  first-frame timeout, so the worst case in production is "not streaming",
 *  never "hangs". */
export function sink(res: http.ServerResponse, streaming: boolean) {
  const collected: Frame[] = [];
  if (streaming) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    // AND THE HEADERS GO NOW, NOT WITH THE FIRST FRAME. `writeHead` only stores
    // them; without this they sit in the response buffer until something is
    // written, so the browser has no response at all — and no `X-Accel-Buffering:
    // no` telling the proxy in front of us to stop holding bytes — until the
    // first `send`. The turn's opening frame leaves before the database is
    // touched (`ask-turn.ts`), and this is what makes that visible on the wire
    // rather than true only inside the process.
    res.flushHeaders?.();
  }
  const open = (): boolean => streaming && !res.writableEnded && !res.destroyed;
  return {
    frames: collected,
    send(event: string, data: unknown): void {
      // COLLECTED EITHER WAY. The frame is part of the turn whether or not
      // anybody is still on the other end of the socket, and the turn is what
      // gets stored.
      collected.push({ event, data });
      if (open()) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    close(): void {
      if (open()) res.end();
    },
  };
}

export interface TurnResult {
  status: AskTurnStatus;
  answer: string;
  /** The citations this answer actually used, in the order it used them. */
  citations: Citation[];
  /** Everything the readings produced, so a used id can be resolved to the
   *  full citation without re-deriving it. Never stored. */
  available: CitationPayload;
  refusal: string | null;
  /** What the gate caught, when it refused — the input to the one rewrite. */
  refusalDetail?: RefusalDetail;
  /** The answer again, with each citation anchored where the model placed it
   *  (D3). `answer` stays flat and is still the truth for every reader that
   *  wants a string; joined, the parts ARE the answer. */
  parts: AskPart[];
  /** What ran while the answer was written, as the page showed it (D4). */
  steps: AskStep[];
  /** The follow-ups the model suggested, once slice B1 strips them from the
   *  stream (D5). Empty until then. */
  related: string[];
}

/**
 * Apply the gate's events to the running answer, and to the wire.
 *
 * The citations kept on the turn are the ones the answer ACTUALLY resolved, in
 * the order it used them — recorded here rather than reconstructed afterwards
 * by looking for each rendered value inside the finished text. That search
 * reads as equivalent and is not: a citation whose value is `0` matches any
 * answer containing a zero, so the evidence table under a reopened thread would
 * list readings the sentence never cited.
 */
export function applyGate(
  events: GateEvent[],
  state: TurnResult,
  out: ReturnType<typeof sink>,
  opts: { holdRefusal?: boolean } = {},
): boolean {
  for (const event of events) {
    if (event.type === 'refused') {
      // THE PAINT IS CLEARED. Everything already sent is withdrawn, because a
      // half-answer with a real-looking figure in it is the exact thing being
      // withheld.
      state.status = 'refused';
      state.answer = '';
      state.citations = [];
      state.parts = [];
      state.refusal = event.reason;
      state.refusalDetail = event.detail;
      // HELD, NOT SENT, when the turn may still rewrite (`ask-turn.ts`): the
      // wire's rule that nothing follows `refused` is kept by not sending it
      // until the turn knows this refusal is final.
      if (!opts.holdRefusal) out.send('refused', { reason: event.reason });
      return false;
    }
    if (event.type === 'text') {
      state.answer += event.text;
      // Consecutive text runs coalesce, so the parts are as few as the
      // citations make them rather than one per token.
      const last = state.parts[state.parts.length - 1];
      if (last && last.t === 'text') last.s += event.text;
      else state.parts.push({ t: 'text', s: event.text });
      out.send('text', { text: event.text });
      continue;
    }
    state.answer += event.text;
    // `s` is the value AS RENDERED here, so a reopened thread shows the same
    // figure the stream painted rather than re-resolving the id.
    state.parts.push({ t: 'cite', id: event.id, s: event.text });
    if (!state.citations.some((c) => c.id === event.id)) {
      const resolved = state.available[event.id];
      if (resolved) state.citations.push(resolved);
    }
    out.send('citation', {
      id: event.id,
      text: event.text,
      label: event.label,
      evidence: event.evidence,
      tool: event.tool,
      window: event.window,
    });
  }
  return true;
}

