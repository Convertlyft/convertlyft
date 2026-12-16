import * as React from 'react';
import PropTypes from 'prop-types';
import { DESK } from '../../../../../../packages/db/src/owner-words';

// Persona round 2, 17 Nov: what sits at the foot of the worksheet, over the panes, so the title row never moves.
// ui2-2 / ux2-2: Convertlyft worked on panes scrolled out of sight, and the owner read it as "the animation stopped";
// a chip now says where it is, or how many panes it put on out of view, and a press brings that pane in.
// ui2-4 / ss2-1: the Undo after a take-off or a close squeezed into the title row; it shows here instead.
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

/** Which of the panes showing are out of view, and which way: { id: 'up' | 'down' }. */
export function useOutOfView(rootRef, ids) {
  const [out, setOut] = React.useState({});
  const key = ids.join(',');
  React.useEffect(() => {
    const wrap = rootRef.current?.querySelector('.desk-wrap');
    if (!wrap || typeof IntersectionObserver === 'undefined') return undefined;
    const seen = new IntersectionObserver((entries) => setOut((m) => {
      const top = Math.max(wrap.getBoundingClientRect().top, 0);
      const next = { ...m };
      for (const e of entries) {
        const id = e.target.getAttribute('data-pane');
        // ponytail: in view once a quarter of it, or 160px, shows
        if (e.intersectionRatio >= 0.25 || e.intersectionRect.height >= 160) delete next[id];
        else next[id] = e.boundingClientRect.bottom <= top ? 'up' : 'down';
      }
      return next;
    }), { threshold: [0, 0.25] });
    for (const el of wrap.querySelectorAll('[data-pane]')) seen.observe(el);
    return () => { seen.disconnect(); setOut({}); };
  }, [rootRef, key]);
  return out;
}

/** ui2-3: each worksheet keeps its own place on the page; a new one starts at the top. */
export function useSheetPlace(rootRef, active) {
  const at = React.useRef({});
  const now = React.useRef(active);
  React.useEffect(() => {
    // Caught on the way down (scroll does not bubble), so it holds even when the worksheet area is drawn after this.
    const on = (e) => { if (e.target?.classList?.contains('desk-wrap') && rootRef.current?.contains(e.target)) at.current[now.current] = e.target.scrollTop; };
    document.addEventListener('scroll', on, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', on, { capture: true });
  }, [rootRef]);
  React.useLayoutEffect(() => {
    if (now.current === active) return;
    now.current = active;
    const wrap = rootRef.current?.querySelector('.desk-wrap');
    if (wrap) wrap.scrollTop = at.current[active] ?? 0;
  }, [rootRef, active]);
}

/**
 * A pane brought into view (ux3 minor 2: the page itself scrolled, and the title row slid up): a worksheet that scrolls
 * is scrolled alone, the least that shows the pane; on a phone, where the page scrolls, the page does.
 */
export function bringPane(root, id, reduce) {
  const el = root?.querySelector(`[data-pane="${id}"]`) ?? null;
  const wrap = el?.closest('.desk-wrap');
  const behavior = reduce ? 'auto' : 'smooth';
  if (!wrap || wrap.scrollHeight <= wrap.clientHeight + 1) { el?.scrollIntoView?.({ block: 'nearest', behavior }); return el; }
  const r = el.getBoundingClientRect();
  const w = wrap.getBoundingClientRect();
  const by = r.top < w.top ? r.top - w.top - 8 : r.bottom > w.bottom ? Math.min(r.bottom - w.bottom + 8, r.top - w.top - 8) : 0;
  if (by) wrap.scrollTo?.({ top: wrap.scrollTop + by, behavior });
  return el;
}

/**
 * ui3 M5: the AI's pointer was out of sight in nearly every sample, so the worksheet follows the pane the AI works on.
 * Calmly (round-4 check: it ping-ponged five times an answer, and threw a phone's page around): only a pane the AI
 * stays on for a second, only when that pane does not show already (the chip's own rule), at most once in two seconds,
 * never while the owner's hand is on the page (a wheel or a touch anywhere, a press or a key in the worksheet, in the
 * last 8 s), and never on a page that scrolls as a whole (a phone), where the chip says where instead.
 */
const OWNER_MS = 8000;
const DWELL_MS = 1000;
const GAP_MS = 2000;
export function useFollow(rootRef, reduce) {
  const touched = React.useRef(0);
  const last = React.useRef(0);
  const pending = React.useRef({ id: null, timer: null });
  React.useEffect(() => {
    const mark = (e) => {
      if (e.type === 'wheel' || e.type === 'touchmove' || (e.target?.closest?.('.desk-wrap') && rootRef.current?.contains(e.target))) touched.current = Date.now();
    };
    const kinds = ['wheel', 'touchmove', 'pointerdown', 'keydown'];
    for (const k of kinds) document.addEventListener(k, mark, { capture: true, passive: true });
    return () => { for (const k of kinds) document.removeEventListener(k, mark, { capture: true }); clearTimeout(pending.current.timer); };
  }, [rootRef]);
  return (id) => {
    if (pending.current.id === id) return; // the same pane again: its second is already counting
    clearTimeout(pending.current.timer);
    pending.current = { id, timer: setTimeout(() => {
      pending.current = { id: null, timer: null };
      const now = Date.now();
      if (now - touched.current < OWNER_MS || now - last.current < GAP_MS) return;
      const root = rootRef.current;
      const wrap = root?.querySelector('.desk-wrap');
      const el = root?.querySelector(`[data-pane="${id}"]`);
      if (!wrap || !el || wrap.scrollHeight <= wrap.clientHeight + 1) return;
      const r = el.getBoundingClientRect();
      const w = wrap.getBoundingClientRect();
      const shown = Math.min(r.bottom, w.bottom) - Math.max(r.top, w.top);
      if (shown >= 160 || shown >= r.height / 4) return;
      last.current = now;
      bringPane(root, id, reduce);
    }, DWELL_MS) };
  };
}

export default function DeskDock({ rootRef, ids, here, added, titleOf, bring, undo = null, undoRef = null }) {
  const out = useOutOfView(rootRef, ids);
  const ai = ids.find((p) => here[p] === 'here' && out[p]) ?? null;
  const fresh = added.filter((p) => out[p]);
  const edge = ai
    ? { id: ai, text: fill(DESK.edge.ai, { title: titleOf(ai) }) }
    : fresh.length ? { id: fresh[0], text: fresh.length === 1 ? DESK.edge.newOne : fill(DESK.edge.newMany, { n: fresh.length }) } : null;
  if (!edge && !undo) return null;
  const up = edge && out[edge.id] === 'up';
  return (
    <div className="dock">
      {edge ? (
        <div className="edge">
          <button type="button" aria-label={`${edge.text}. ${up ? DESK.edge.up : DESK.edge.down}`} onClick={() => { bring(edge.id); rootRef.current?.querySelector(`[data-pane="${edge.id}"]`)?.focus({ preventScroll: true }); }}>
            {edge.text}<span aria-hidden="true">{up ? '↑' : '↓'}</span>
          </button>
        </div>
      ) : null}
      {undo ? (
        <div className="toast">
          <p className="undo" role="status">{undo.text}<button ref={undoRef} type="button" className="lnk" onClick={undo.onUndo}>{DESK.sheet.undo}</button></p>
        </div>
      ) : null}
    </div>
  );
}

DeskDock.propTypes = {
  rootRef: PropTypes.object.isRequired, ids: PropTypes.arrayOf(PropTypes.string).isRequired, here: PropTypes.object.isRequired,
  added: PropTypes.arrayOf(PropTypes.string).isRequired, titleOf: PropTypes.func.isRequired, bring: PropTypes.func.isRequired,
  undo: PropTypes.shape({ text: PropTypes.string, onUndo: PropTypes.func }), undoRef: PropTypes.object,
};
