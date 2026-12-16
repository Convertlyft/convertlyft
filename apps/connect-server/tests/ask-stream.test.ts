import type http from 'node:http';
import { describe, expect, it } from 'vitest';
import type { GateEvent } from '../lib/ask-gate.ts';
import { applyGate, sink, type TurnResult } from '../lib/ask-stream.ts';

/**
 * THE ANSWER, WITH ITS CITATIONS ANCHORED (D3).
 *
 * `answer` stays the flat string every existing reader depends on — Telegram,
 * cvl_ask, the thread tests. `parts` is the same text with each citation held
 * where the model placed it, and `s` on a cite is the value the server
 * rendered, so a reopened thread paints the figure the stream painted. The
 * invariant is mechanical: the parts joined ARE the answer.
 */

/** A response nobody is listening to. `sink` collects either way. */
function silent(): http.ServerResponse {
  return { writableEnded: true, destroyed: false, writeHead() {}, write() {}, end() {} } as unknown as http.ServerResponse;
}

function fresh(): TurnResult {
  return {
    status: 'streaming',
    answer: '',
    citations: [],
    available: {
      'kpi.sessions': { id: 'kpi.sessions', value: '1,204', unit: 'count', label: 'Sessions', evidence: 'measured', tool: 'cvl_kpi' },
    },
    refusal: null,
    parts: [],
    steps: [],
    related: [],
  };
}

const cite = (id: string, text: string): GateEvent => ({
  type: 'citation',
  id,
  text,
  label: 'Sessions',
  evidence: 'measured',
  tool: 'cvl_kpi',
  window: null,
});

describe('applyGate keeps the parts beside the flat answer', () => {
  it('coalesces text runs and anchors a citation with its rendered value', () => {
    const state = fresh();
    const out = sink(silent(), false);
    const live = applyGate(
      [
        { type: 'text', text: 'You had ' },
        { type: 'text', text: 'about ' },
        cite('kpi.sessions', '1,204'),
        { type: 'text', text: ' sessions' },
        { type: 'text', text: '.' },
      ],
      state,
      out,
    );
    expect(live).toBe(true);
    expect(state.parts).toEqual([
      { t: 'text', s: 'You had about ' },
      { t: 'cite', id: 'kpi.sessions', s: '1,204' },
      { t: 'text', s: ' sessions.' },
    ]);
    // The invariant: joined, the parts are the answer, and the answer is unchanged.
    expect(state.parts.map((p) => p.s).join('')).toBe(state.answer);
    expect(state.answer).toBe('You had about 1,204 sessions.');
    expect(state.citations.map((c) => c.id)).toEqual(['kpi.sessions']);
  });

  it('keeps two citations in a row as two parts', () => {
    const state = fresh();
    applyGate([cite('kpi.sessions', '1,204'), cite('kpi.sessions', '1,204')], state, sink(silent(), false));
    expect(state.parts).toEqual([
      { t: 'cite', id: 'kpi.sessions', s: '1,204' },
      { t: 'cite', id: 'kpi.sessions', s: '1,204' },
    ]);
  });

  it('clears the parts with the paint when the gate refuses', () => {
    const state = fresh();
    const out = sink(silent(), false);
    const live = applyGate(
      [{ type: 'text', text: 'You had ' }, cite('kpi.sessions', '1,204'), { type: 'refused', reason: 'a numeral' }],
      state,
      out,
    );
    expect(live).toBe(false);
    expect(state.status).toBe('refused');
    expect(state.answer).toBe('');
    expect(state.parts).toEqual([]);
    expect(state.citations).toEqual([]);
  });
});

/**
 * THE HEADERS LEAVE WITH THE STREAM, NOT WITH THE FIRST FRAME.
 *
 * `writeHead` only stores them. Until something is written, the browser has no
 * response and no `X-Accel-Buffering: no` for the proxy in front of us — so the
 * turn's opening frame, which now leaves before the database is touched, would
 * still land behind a buffer.
 */
describe('the stream opens on the wire, not in a buffer', () => {
  const spy = () => {
    const calls: string[] = [];
    const res = {
      writableEnded: false,
      destroyed: false,
      writeHead() {
        calls.push('writeHead');
      },
      flushHeaders() {
        calls.push('flushHeaders');
      },
      write() {
        calls.push('write');
      },
      end() {
        calls.push('end');
      },
    } as unknown as http.ServerResponse;
    return { calls, res };
  };

  it('flushes the headers as the stream is opened, before any frame', () => {
    const { calls, res } = spy();
    const out = sink(res, true);
    expect(calls).toEqual(['writeHead', 'flushHeaders']);
    out.send('status', { text: 'Working out which readings answer this…' });
    expect(calls).toEqual(['writeHead', 'flushHeaders', 'write']);
  });

  it('writes no header at all on the JSON door', () => {
    const { calls, res } = spy();
    sink(res, false).send('status', { text: 'anything' });
    expect(calls).toEqual([]);
  });
});
