// CVL-924 — "AI at work", the player: plays a job's script (internals/deskShow.js) at reading speed. Each step goes to
// the room's state through showReducer; the motion the state cannot hold (a row's flash, a card's flight) is done on
// the page here. With reduced motion asked for, the whole script is applied at once and nothing travels.
import * as React from 'react';
import { showReducer, showStart } from '../../internals/deskShow';
import { flashRead, fly, targetIn } from './deskMotion';

// CVL-942: `onStep` sees every step as it is applied (the room puts an opened pane on the right worksheet then).
export function usePlayer(rootRef, reduce, onStep = null, initialStream = null) {
  const hook = React.useRef(onStep);
  hook.current = onStep;
  // Persona round 2: What they did starts from what this browser kept (deskStore.loadStream).
  const [show, dispatch] = React.useReducer(showReducer, undefined, () => ({ ...showStart(), stream: (typeof initialStream === 'function' ? initialStream() : initialStream) ?? [] }));
  const timers = React.useRef([]);
  const [playing, setPlaying] = React.useState(false);
  const busy = React.useRef(false);
  React.useEffect(() => () => { timers.current.forEach(clearTimeout); }, []);

  const act = React.useCallback((s) => {
    hook.current?.(s);
    const root = rootRef.current;
    if (s.type === 'read') { flashRead(targetIn(root, s.target)); return; }
    dispatch({ ...s, now: Date.now() });
    if (s.type === 'found' && s.from) {
      // drawn hidden first; then the chip flies from the row to it, and it shows when the chip lands
      requestAnimationFrame(() => {
        const cards = root?.querySelectorAll(`[data-todo-key="${CSS.escape(s.key)}"]`) ?? [];
        const card = cards[cards.length - 1];
        const key = card?.getAttribute('data-key');
        fly(targetIn(root, s.from), card, s.short, s.tone).then(() => dispatch(key ? { type: 'landed', key } : { type: 'landed', todoKey: s.key }));
      });
    }
  }, [rootRef]);

  /** Play `script`; resolves when it has ended. A second job waits: the caller asks `busy` first. */
  const play = React.useCallback((script, before = []) => new Promise((resolve) => {
    for (const a of before) { hook.current?.(a); dispatch({ ...a, now: Date.now() }); }
    if (reduce) {
      for (const s of script) if (s.type !== 'read') { hook.current?.(s); dispatch({ ...s, now: Date.now(), instant: true }); }
      resolve();
      return;
    }
    busy.current = true;
    setPlaying(true);
    for (const s of script) timers.current.push(setTimeout(() => act(s), s.at * 1000));
    const end = ((script.at(-1)?.at ?? 0) * 1000) + 60;
    timers.current.push(setTimeout(() => { busy.current = false; setPlaying(false); resolve(); }, end));
  }), [reduce, act]);

  // `step` is one step applied as a script applies it (a read flashes its row, a found card flies): the engine's too.
  return { show, dispatch, step: act, play, playing, busy };
}
