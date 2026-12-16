// CVL-661 Ask S10 (epic CVL-636) — THE PANE'S SEND SEAM, on the S1 runner contract (CVL-644, ADR 0002;
// packages/db/src/ask-runner-contract.ts, PR #1863):
//
//   POST /connect/ask/start   { ws, page, question, client_turn_id, conversation_id? }  ->  201 { turn_id, status, conversation_id }
//   GET  /connect/ask/steps   ?turn_id=&after_step=                    ->  200 { turn_id, status, steps, cursor, error, cards?, feedback? }
//   POST /connect/ask/cancel  { turn_id }                              ->  200 { turn_id, status }
//
// THE CLIENT POLLS; IT DOES NOT STREAM (the contract says why). It polls only while the pane is visible and the tab is
// shown (R3-26), resumes from step 0 after a reload so the trail is rebuilt from the same rows (R2-9), and a line once
// shown is never rewritten (R3-1, G13 rule 3). This module is the wire only; S11 (visible thinking) draws the trail,
// the fold and the answer from what it holds.

/** How often a running turn's steps are read while the pane is visible. Not measured yet: S11 sets it from the
 *  measured step times (G13 rule 4's first step before first word), and S2 from the worker's real load. */
export const POLL_MS = 1000;

const FINAL = ['done', 'failed', 'cancelled'];
const WORKING = ['starting', 'queued', 'running'];

/** Whether the turn is still working (Stop shows the whole time it is: G17). */
export const isWorking = (status) => WORKING.includes(status);

/**
 * One line's mark, as a word (screen readers hear "Working", never "●"): working · done · failed · stopped. A line
 * still open when the turn has ended was cut short by Stop or by the end of the turn.
 */
export function lineMark(step, turnStatus) {
  if (step.status === 'done') return 'done';
  if (step.status === 'failed') return 'failed';
  if (step.status === 'cancelled' || FINAL.includes(turnStatus)) return 'stopped';
  return 'working';
}

/** Steps merged by number. A row is replaced by its newer copy, but a label already shown is kept (text only grows). */
function merge(have, incoming) {
  const byNo = new Map(have.map((s) => [s.step_no, s]));
  for (const s of incoming ?? []) {
    if (!s || !Number.isInteger(s.step_no)) continue;
    const old = byNo.get(s.step_no);
    // CVL-770 S24 (#2159): an apply step ends with no line unless its change was applied (the card says how it ended), so
    // the line it showed while running goes with it: the trail never ticks Done on a change that did not happen.
    const gone = s.kind === 'press' && FINAL.includes(s.status) && !s.visible;
    byNo.set(s.step_no, { ...s, visible: gone ? null : old?.visible ?? s.visible ?? null });
  }
  return [...byNo.values()].sort((a, b) => a.step_no - b.step_no);
}

/**
 * One question's run. `call` is connect-call.js connectCall's shape (resolves `{ status, body }`, 0 when nothing
 * answered); `schedule`/`cancelSchedule` are setTimeout's, so a test drives the clock.
 * @param {{ call: (path: string, opts?: { method?: string, body?: unknown }) => Promise<{ status: number, body: any }>,
 *   schedule?: (fn: () => void, ms: number) => any, cancelSchedule?: (t: any) => void, onChange?: (s: any) => void }} opts
 */
export function createTurnRunner({ call, schedule = (fn, ms) => setTimeout(fn, ms), cancelSchedule = clearTimeout, onChange = () => {} }) {
  let state = { status: 'idle', turnId: null, conversationId: /** @type {string | null} */ (null), steps: [], cursor: 0, error: null, answer: /** @type {string | null} */ (null), cards: [], feedback: /** @type {1 | -1 | null} */ (null) };
  let active = false;
  let timer = null;
  let inFlight = false;
  let cancelAsked = false;
  let applies = false; // CVL-770 S24: this turn applies a pressed card

  const set = (patch) => {
    state = { ...state, ...patch };
    onChange(state);
  };
  const stopTimer = () => {
    if (timer !== null) cancelSchedule(timer);
    timer = null;
  };
  const later = () => {
    stopTimer();
    if (active && state.turnId && !FINAL.includes(state.status)) timer = schedule(() => { timer = null; void poll(); }, POLL_MS);
  };

  async function poll() {
    if (!active || !state.turnId || FINAL.includes(state.status) || inFlight) return;
    inFlight = true;
    const res = await call(`/connect/ask/steps?turn_id=${encodeURIComponent(state.turnId)}&after_step=${state.cursor}`);
    inFlight = false;
    if (FINAL.includes(state.status)) return; // Stop was pressed while the read was out: the local word stands
    if (res.status === 200 && res.body && Array.isArray(res.body.steps)) {
      set({
        steps: merge(state.steps, res.body.steps),
        status: typeof res.body.status === 'string' ? res.body.status : state.status,
        cursor: Number.isInteger(res.body.cursor) ? res.body.cursor : state.cursor,
        error: res.body.error ?? null,
        // The turn's answer as the server wrote it (ask_turns.answer, 0533), shown once the turn is done.
        answer: typeof res.body.answer === 'string' ? res.body.answer : state.answer,
        // CVL-770 S24: the changes this turn proposed or applies, as they stand now (each read sends them whole).
        cards: Array.isArray(res.body.cards) ? res.body.cards : state.cards,
        // CVL-664: the member's own Helpful / Not helpful, sent with a finished turn (ask-runner-routes.ts steps).
        feedback: res.body.feedback === 1 || res.body.feedback === -1 ? res.body.feedback : state.feedback,
      });
    }
    later();
  }

  async function sendCancel() {
    stopTimer();
    if (state.turnId) await call('/connect/ask/cancel', { method: 'POST', body: { turn_id: state.turnId } });
  }

  return {
    get: () => state,
    /** Starts the question. A second start on the same runner is ignored (R2-2). S14: `conversationId` carries on in
     *  that conversation; the conversation the server answers with is kept (state.conversationId).
     *  @param {{ ws: string, page: string, question: string, clientTurnId: string, conversationId?: string | null }} args */
    async start({ ws, page, question, clientTurnId, conversationId = null }) {
      if (state.status !== 'idle') return;
      set({ status: 'starting' });
      const body = { ws, page, question, client_turn_id: clientTurnId, ...(conversationId ? { conversation_id: conversationId } : {}) };
      const res = await call('/connect/ask/start', { method: 'POST', body });
      const ok = (res.status === 201 || res.status === 200) && typeof res.body?.turn_id === 'string';
      if (!ok) {
        set({ status: 'not_started', error: typeof res.body?.error === 'string' ? res.body.error : null });
        return;
      }
      if (cancelAsked) {
        set({ turnId: res.body.turn_id, status: 'cancelled' });
        await sendCancel();
        return;
      }
      set({
        turnId: res.body.turn_id,
        conversationId: typeof res.body.conversation_id === 'string' ? res.body.conversation_id : conversationId,
        status: typeof res.body.status === 'string' ? res.body.status : 'queued',
      });
      later();
    },
    /** A turn kept across a reload: read its rows again from the start. `apply`: the turn a press just queued (S24). */
    resume(turnId, { apply = false } = {}) {
      applies = apply;
      set({ status: 'queued', turnId, steps: [], cursor: 0, error: null, answer: null, cards: [], feedback: null });
      void poll();
    },
    /** Stop: says so at once, ends the polling, asks the server to cancel. */
    async cancel() {
      if (!isWorking(state.status)) return;
      cancelAsked = true;
      set({ status: 'cancelled' });
      await sendCancel();
      // CVL-770 S24: an apply turn's card says how Stop ended it (cancelled, or what had already happened): one last
      // read, for its cards only. Any other turn reads nothing after Stop.
      if (applies || state.cards.some((c) => c.apply_turn_id === state.turnId)) {
        const res = await call(`/connect/ask/steps?turn_id=${encodeURIComponent(state.turnId)}&after_step=${state.cursor}`);
        if (res.status === 200 && Array.isArray(res.body?.cards)) set({ cards: res.body.cards });
      }
    },
    /** The pane is visible and the tab is shown: poll; otherwise not. */
    setActive(on) {
      const was = active;
      active = Boolean(on);
      if (!active) stopTimer();
      else if (!was) void poll();
    },
    dispose() {
      active = false;
      stopTimer();
    },
  };
}
