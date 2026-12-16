// THE SEND QUEUE — one turn at a time, and no send silently swallowed.
//
// The runtime used to hold `busy` from submit until the rail refresh after
// the `done` frame settled, and drop any send that arrived in between
// (`if (busy) return`). Measured on staging 2026-08-30: Stop stayed painted
// and Enter was dead for ~1.4 s AFTER the answer finished painting. `busy`
// now releases the moment the turn is settled from the person's point of
// view, which opens a window where the previous turn's tail work (the rail
// refresh, the settle-read) is still in flight — and this queue is what
// guards it:
//
//   - a send arriving while earlier work is still running is QUEUED behind
//     it, never dropped;
//   - a double-submit of the same text while that text is still WAITING to
//     start collapses to one send (two Enter presses in the same window are
//     one question, not two turns billed twice);
//   - the same text asked again once the earlier send has started is a real
//     repeat and goes through.

export function createSendQueue() {
  let chain = Promise.resolve();
  /** The text queued but not yet started, or null. One slot on purpose:
   *  the guard is against the double-press, not against asking twice. */
  let waiting = null;
  return {
    push(text, run) {
      if (waiting !== null && waiting === text) return chain;
      waiting = text;
      const start = () => {
        if (waiting === text) waiting = null;
        return run();
      };
      chain = chain.then(start, start);
      return chain;
    },
  };
}
