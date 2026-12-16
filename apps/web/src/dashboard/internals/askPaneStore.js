// CVL-661 Ask S10: WHETHER THE ASK PANE IS OPEN, in one place. The top-bar button lives in the main bundle (Header),
// the pane and the phone chip in the Ask chunk (askBundle.js); both read and press this, so neither imports the other.
// Nothing here opens the pane by itself (R2-7): only a press, or the state a reload brings back (askPane.js), sets it.
import * as React from 'react';

let open = false;
let question = null; // CVL-768: a question handed to the pane (Home's box), sent once by the pane's own runner
let here = 0; // CVL-770: how many panes are mounted (one, where Ask is on for the site); the side menu offers Ask only then
const subs = new Set();
const emit = () => { for (const fn of subs) fn(); };

export const askPaneStore = {
  isOpen: () => open,
  subscribe(fn) {
    subs.add(fn);
    return () => subs.delete(fn);
  },
  set(next) {
    const v = Boolean(next);
    if (v === open) return;
    open = v;
    for (const fn of subs) fn();
  },
  toggle() {
    askPaneStore.set(!open);
  },
  /** CVL-768: open the pane with a question for it to send through its own runner (/connect/ask/start). */
  ask(text) {
    question = text;
    open = true;
    emit();
  },
  /** The question handed over, or null; the pane reads it once (take) and it is gone. */
  question: () => question,
  /** CVL-770: a mounted pane says it is here; the returned function says it left. */
  mark() {
    here += 1;
    emit();
    return () => { here -= 1; emit(); };
  },
  isHere: () => here > 0,
  take() {
    const q = question;
    question = null;
    if (q !== null) emit();
    return q;
  },
};

/** The pane's open state, for a component. */
export function useAskPaneOpen() {
  return React.useSyncExternalStore(askPaneStore.subscribe, askPaneStore.isOpen, () => false);
}

/** CVL-770: true while a pane is mounted (Ask is on for this site), for the side menu's Ask entry. */
export function useAskPaneHere() {
  return React.useSyncExternalStore(askPaneStore.subscribe, askPaneStore.isHere, () => false);
}

/** The Ask entry shown at this width (the top-bar button on computers, the chip on phones): where Close returns the
 *  cursor. Only one carries `data-ask-open` at a time, so it is the visible one. */
export function askOpener() {
  return typeof document === 'undefined' ? null : document.querySelector('[data-ask-open]');
}
