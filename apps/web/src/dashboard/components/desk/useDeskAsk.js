import * as React from 'react';
import { DESK } from '../../../../../../packages/db/src/owner-words';
import { deskEngine } from '../../internals/deskEngine';
import { loadThreads, saveAsking, saveThreads, takeAsking, windowId } from '../../internals/deskStore';

/** ux3 major 3: an answer another window keeps alive (it says so every few seconds) is that window's to report. */
const BEAT_MS = 5000;
const QUIET_MS = 20000;

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));

/**
 * Typed words to the AI engine, when one is plugged in (internals/deskEngine.js): from the side column's box, and
 * (owner, 17 Nov: "each pane should have its own chat") from a pane's own box. One answer at a time, whichever box asks.
 * A pane's question goes with the pane ({ id, title }); its answer and notes come back to that pane's thread, while its
 * steps play on the desk as any answer's do, and What they did lists that it was asked. Owner, 17 Nov ("Do it all"): a
 * change the engine made comes as an `act` step; its Undo runs here and says how it went.
 */
export function useDeskAsk({ ws, player, openSheet, aiSheet, activeSheet, setAnswering, titleOf, onEnd = () => {} }) {
  const [threads, setThreads] = React.useState(() => loadThreads(ws));
  React.useEffect(() => { saveThreads(ws, threads); }, [ws, threads]);
  // ux-3 / pu-2 / sam-5: a question asked while one runs waits here and runs next, as the desk says it will.
  const queue = React.useRef([]);
  // a11y-5: what a screen reader hears: "working" once, then the answer's first sentence (the list is not read out).
  const [announce, setAnnounce] = React.useState('');
  // ui3 M3 / m7: the headline is the last answer's first sentence, the one the announcer says; no "working" swap
  const [headline, setHeadline] = React.useState(null);
  const first = (t) => (String(t ?? '').replace(/\*\*/g, '').replace(/^#+\s*/gm, '').trim().match(/^[\s\S]*?[.!?](?=\s|$)/)?.[0] ?? String(t ?? '').slice(0, 160)).trim();
  /** True while an engine answer runs (the desk holds back what it would say between the reads). */
  const running = React.useRef(false);
  const [open, setOpen] = React.useState({});
  const canAsk = Boolean(deskEngine());

  // pu-6: the answer running now, so Stop can end it at once; whatever it sends after Stop is dropped.
  const current = React.useRef(null);
  // pu2-2 / ui2-5: what runs and what waits, kept so the next load can say what was cut short (never re-sent on its
  // own: an answer can change the site).
  const asking = React.useRef(null);
  const keep = () => saveAsking(ws, asking.current && { ...asking.current, waiting: queue.current.map((q) => ({ text: q.text, pane: q.pane ?? null })), window: windowId(), at: Date.now() });
  // ux3 major 2: on F5 the cut stream ends the answer the normal way; the page is going, so what was kept stays.
  const leaving = React.useRef(false);
  React.useEffect(() => {
    const go = () => { leaving.current = true; };
    const back = (e) => { if (e.persisted) leaving.current = false; };
    window.addEventListener('pagehide', go);
    window.addEventListener('pageshow', back);
    return () => { window.removeEventListener('pagehide', go); window.removeEventListener('pageshow', back); };
  }, []);
  const run = (engine, text, dispatch, pane = null) => {
    const me = { stopped: false, controller: typeof AbortController === 'undefined' ? null : new AbortController() };
    current.current = me;
    asking.current = { text, pane: pane?.id ?? null };
    keep();
    me.beat = setInterval(keep, BEAT_MS);
    player.busy.current = true;
    running.current = true;
    aiSheet.current = activeSheet;
    setAnswering(true);
    setAnnounce(DESK.answerWorking);
    me.end = () => {
      if (current.current !== me) return;
      current.current = null;
      clearInterval(me.beat);
      if (me.left || leaving.current) return; // the page is going: what was kept tells the next load
      asking.current = null;
      keep();
      player.busy.current = false;
      running.current = false;
      aiSheet.current = null;
      setAnswering(false);
      onEnd();
      drain();
    };
    const io = { dispatch: (s) => { if (!me.stopped) dispatch(s); }, openSheet: (r) => { if (!me.stopped) openSheet(r); }, pane, signal: me.controller?.signal };
    void Promise.resolve(engine(text, io)).catch(() => {}).finally(me.end);
  };
  // Leaving the desk (a reload, or another page) ends the answer; the next load says so, with Ask again.
  React.useEffect(() => () => { const me = current.current; if (me) { me.left = true; me.stopped = true; me.controller?.abort(); me.end(); } }, []);
  React.useEffect(() => {
    // ux3 major 3 / rc4 M3: another window's answer that still beats is that window's; this one leaves it.
    for (const was of takeAsking(ws, QUIET_MS)) {
      player.dispatch({ type: 'note', text: fill(DESK.ask.reloaded, { question: was.text }), again: { text: was.text, pane: was.pane } });
      for (const q of was.waiting) player.dispatch({ type: 'note', text: fill(DESK.ask.notAsked, { question: q.text }), again: q });
    }
  }, [ws]); // eslint-disable-line react-hooks/exhaustive-deps
  const stop = () => {
    const me = current.current;
    if (!me) return;
    me.stopped = true;
    me.controller?.abort();
    player.dispatch({ type: 'leave' });
    player.dispatch({ type: 'note', text: DESK.ask.stopped });
    // ui3 M2: the Convertlyft line stops working too, its clock with it
    player.dispatch({ type: 'status', text: DESK.ask.stopped, state: 'done', now: Date.now() });
    setAnnounce(DESK.ask.stopped);
    me.end();
  };

  /** The side column's box: true when an engine took it (or said it is busy), false for the built-in jobs. */
  const askMain = (text) => {
    const engine = deskEngine();
    if (!engine) return false;
    if (player.busy.current) { queue.current.push({ text }); keep(); player.dispatch({ type: 'note', text: fill(DESK.ask.queued, { question: text }) }); return true; }
    run(engine, text, (s) => { if (s.type === 'reply') { setAnnounce(first(s.text)); setHeadline(first(s.text)); } player.step(s); });
    return true;
  };
  /** The next question waiting, once nothing runs (after an answer, or after a built-in job). */
  const drain = () => {
    if (player.busy.current) return;
    const next = queue.current.shift();
    if (next) setTimeout(() => (next.pane ? askPane(next.pane, next.text, true) : askMain(next.text)), 0);
  };

  const toggle = (id) => setOpen((o) => ({ ...o, [id]: !o[id] }));
  const askPane = (id, text, waited = false) => {
    const engine = deskEngine();
    if (!engine) return;
    const title = titleOf(id);
    const add = (item) => setThreads((t) => ({ ...t, [id]: [...(t[id] ?? []), { key: `${id}-${(t[id] ?? []).length}`, ...item }] }));
    if (!waited) add({ kind: 'q', text });
    if (player.busy.current) { queue.current.push({ pane: id, text }); keep(); add({ kind: 'note', text: fill(DESK.ask.queued, { question: text }) }); return; }
    player.dispatch({ type: 'line', key: 'asked', pane: id, now: Date.now(), text: fill(DESK.did.asked, { title, question: text }) });
    // The pane's own words stay in the pane; every other step (reads, the pointer, changes made) plays on the desk.
    const dispatch = (s) => {
      if (s.type === 'ask') return;
      if (s.type === 'reply') { setAnnounce(first(s.text)); add({ kind: 'a', text: s.text, label: s.label ?? null }); return; }
      if (s.type === 'note') { add({ kind: 'note', text: s.text }); return; }
      player.step(s);
    };
    run(engine, text, dispatch, { id, title });
  };

  const undo = async (item) => {
    player.dispatch({ type: 'undone', key: item.key, ok: null });
    let ok = false;
    try { ok = (await item.undo()) !== false; } catch { ok = false; }
    player.dispatch({ type: 'undone', key: item.key, ok });
  };

  return { canAsk, threads, open, toggle, askMain, askPane, undo, running, drain, announce, say: setAnnounce, stop, headline };
}
