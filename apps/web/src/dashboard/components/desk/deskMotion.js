// CVL-924 — "AI at work", the motion the approved mockup has (agent-desk/engine.js), as plain DOM helpers the room
// calls. Each acts on what is on the page already: the room decides WHAT is pointed at, from what a read returned;
// these only move things. With reduced motion asked for, nothing travels: the caller skips them.

/** The element a job step points at: rows and figures carry `data-t`. */
export const targetIn = (root, t) => (t ? root?.querySelector(`[data-t="${CSS.escape(t)}"]`) ?? null : null);

/**
 * Where the pointer goes for a target: a point inside it (ax, ay as shares of its box), kept inside its pane, in the
 * pointer layer's own coordinates. Null when the target is not on the desk (its pane is off, or another pane fills it).
 */
export function pointerSpot(layer, el, ax = 0.5, ay = 0.5) {
  const pane = el?.closest('.pane');
  if (!layer || !el || !pane || pane.hidden) return null;
  const full = layer.parentElement?.querySelector('.pane.max');
  if (full && full !== pane) return null;
  const w = layer.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const pr = pane.getBoundingClientRect();
  const x = Math.min(Math.max(r.left + r.width * ax, pr.left + 6), pr.right - 30) - w.left;
  const y = Math.min(Math.max(r.top + r.height * ay, pr.top + 6), pr.bottom - 24) - w.top;
  return { x, y, flip: x + w.left > pr.right - 170 }; // near the pane's right edge the name tag goes left of the arrow
}

/** A row just read: its flash plays again each time. */
export function flashRead(el) {
  if (!el) return;
  el.classList.remove('read');
  void el.offsetWidth;
  el.classList.add('read');
}

/** A pane brought forward ("Show me"). */
export function flashPane(el) {
  if (!el) return;
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}

/**
 * What was found, on its way from the row it came from to its card in the stream. Resolves when it has landed (at
 * once where the browser cannot animate it).
 */
export function fly(fromEl, toEl, label, tone) {
  if (!fromEl || !toEl || typeof document === 'undefined') return Promise.resolve();
  const host = toEl.closest('.cvl-desk') ?? document.body;
  const chip = document.createElement('div');
  chip.className = `flychip ${tone}`;
  chip.textContent = label;
  host.append(chip);
  if (!chip.animate) { chip.remove(); return Promise.resolve(); }
  const a = fromEl.getBoundingClientRect();
  const b = toEl.getBoundingClientRect();
  const x0 = a.left + a.width / 2 - chip.offsetWidth / 2;
  const y0 = a.top - chip.offsetHeight - 6;
  const x1 = b.left + 12;
  const y1 = Math.min(b.top + 14, window.innerHeight - 60);
  const from = `translate(${x0}px,${y0}px)`;
  const to = `translate(${x1}px,${y1}px)`;
  return chip.animate([
    { transform: `${from} scale(.5)`, opacity: 0 },
    { transform: `${from} scale(1)`, opacity: 1, offset: 0.2 },
    { transform: `${from} scale(1)`, opacity: 1, offset: 0.4 },
    { transform: `${to} scale(1)`, opacity: 1, offset: 0.92 },
    { transform: `${to} scale(.9)`, opacity: 0 },
  ], { duration: 1150, easing: 'cubic-bezier(.3,.7,.2,1)' }).finished.then(() => chip.remove(), () => chip.remove());
}

/** The browser animates each pane from its old place to its new one, where it can. */
export function withViewTransition(fn, reduce) {
  if (!reduce && typeof document !== 'undefined' && document.startViewTransition) {
    const t = document.startViewTransition(fn);
    // pu2-7: a move the browser skips (another came at once) rejects these; nothing is lost, so nothing is left unhandled
    for (const p of [t?.ready, t?.finished, t?.updateCallbackDone]) p?.catch?.(() => {});
  } else fn();
}
