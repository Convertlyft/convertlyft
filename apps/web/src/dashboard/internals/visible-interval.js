// C2 (docs/design/SPEED-SCALE-BUILD.md): POLLING PAUSES WHILE THE TAB IS HIDDEN.
//
// A dashboard left open in a background tab kept every live read going —
// Live's two reads every 10 s, the sidebar badge, the header's /live — for
// nobody. Ticks are skipped while hidden, and one read runs the moment the tab
// is visible again, so what comes back on screen is fresh, not a minute old.

/** setInterval that skips ticks while `doc` is hidden and runs once on return. Returns stop. */
export function visibleInterval(fn, ms, doc = globalThis.document) {
  const hidden = () => doc?.visibilityState === 'hidden';
  const tick = () => {
    if (!hidden()) fn();
  };
  const timer = setInterval(tick, ms);
  doc?.addEventListener?.('visibilitychange', tick);
  return () => {
    clearInterval(timer);
    doc?.removeEventListener?.('visibilitychange', tick);
  };
}
