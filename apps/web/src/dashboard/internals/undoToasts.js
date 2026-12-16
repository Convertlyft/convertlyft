// L8 (docs/design/SPEED-SCALE-BUILD.md; master plan 7.8): OPTIMISTIC EDITS WITH ROLLBACK.
//
// One shape for every edit that can be shown before the server answers:
//  - the screen changes at once (`apply`), and the write is SENT at once — an Undo window never
//    holds it back, so closing the tab cannot lose it (Q15: nothing is kept in the browser);
//  - a refusal puts the screen back (`revert`) and shows the server's own reason (refusalLine);
//  - a success shows a toast whose Undo sends the reverse write the same optimistic way.
// Never for credits or money (the master plan's rule): those wait for the server.
//
// The toasts live here, outside React, so any room can raise one; components/UndoToasts.jsx draws
// them (bottom-right, at most MAX_TOASTS, TOAST_MS each, paused while the pointer is over one).
import * as React from 'react';

export const TOAST_MS = 8000;
/** CVL-482 1.11 (owner Q8): the SEO room's toasts with a button (Undo, Open) stay at least 10 s, so the button can be
 * [removed when published: a note that named a real site or a private business detail] */
export const ACTION_TOAST_MS = 10_000;
/** How long a toast stays. */
export const toastMs = (t) => (t?.long ? ACTION_TOAST_MS : TOAST_MS);
export const MAX_TOASTS = 3;

let toasts = [];
let nextId = 1;
const listeners = new Set();
const emit = () => {
  for (const l of listeners) l();
};

export const getToasts = () => toasts;
export function subscribeToasts(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * A toast. `message`; an optional `undo` (a function); `tone` 'done' or 'refused' (a refusal stays
 * until it is closed); `what` names the edit a refusal is about; `onClose` runs when it closes by
 * itself or by Close — never by Undo (the Errors room sends its held write then); `focus` puts focus
 * on its Undo as it appears. The element that had focus is kept, so closing gives focus back. `action`
 * ({ label, run }) is one named button besides Undo (CVL-388 S36b: "Start the free trial"). `long` keeps it
 * ACTION_TOAST_MS instead of TOAST_MS (CVL-482 1.11). `scope` names the room that raised it ('seo': the SEO room's tap
 * rule applies to it, data-toast-scope). Returns its id.
 * @param {{ message: string, undo?: (() => unknown) | null, tone?: 'done' | 'refused', what?: string | null, onClose?: (() => unknown) | null, focus?: boolean, action?: { label: string, run: () => unknown } | null, long?: boolean, scope?: string | null }} toast
 */
export function showToast({ message, undo = null, tone = 'done', what = null, onClose = null, focus = false, action = null, long = false, scope = null }) {
  // Nothing to say, nothing to show: a caller that already showed its own toast passes no message (S36b).
  if (!message) return -1;
  const id = nextId++;
  const origin = typeof document === 'undefined' ? null : document.activeElement;
  let next = [...toasts, { id, message, undo, tone, what, onClose, focus, origin, action, long, scope }];
  // Over the limit, the oldest done toast goes first (it closes as if its time ran out); a refusal
  // nobody has closed goes only when every toast on screen is one.
  while (next.length > MAX_TOASTS) {
    const gone = next.find((t) => t.tone !== 'refused') ?? next[0];
    next = next.filter((t) => t !== gone);
    gone.onClose?.();
  }
  toasts = next;
  emit();
  return id;
}

/** Close one toast. `undone`: closed by its Undo, so its onClose does not run. */
export function dismissToast(id, { undone = false } = {}) {
  const t = toasts.find((x) => x.id === id);
  if (!t) return;
  toasts = toasts.filter((x) => x.id !== id);
  emit();
  if (!undone) t.onClose?.();
}

/** Tests and a workspace switch: no toast outlives its room (a room sends what it holds itself). */
export function clearToasts() {
  toasts = [];
  emit();
}

export function useToasts() {
  return React.useSyncExternalStore(subscribeToasts, getToasts, getToasts);
}

/** What a refused write says: the server's own reason when it gives one, else a plain sentence (never a code). */
export function refusalLine(res) {
  const said = res?.body?.reason ?? res?.body?.message;
  if (typeof said === 'string' && said.trim()) return said;
  if (!res || res.status === 0) return 'We could not reach the service that saves this, so nothing changed.';
  if (res.status === 401) return 'You are signed out, so nothing changed.';
  if (res.status === 403) return 'Your seat in this workspace cannot change this, so nothing changed.';
  return 'Nothing changed. Try again in a moment.';
}

const succeeded = (res) => Boolean(res) && res.status >= 200 && res.status < 300;

/**
 * Run one optimistic edit. `apply` / `revert` change the screen; `send` resolves to { status, body }
 * (connectCall's shape; it never throws). `message` (string or (res) => string) is the success toast;
 * [removed when published: a note that named a real site or a private business detail]
 * `undo` is another edit of the same shape, run when the toast's Undo is pressed. `refusal` turns a
 * refused answer into its sentence (a room with its own words for it). `onRefused` (CVL-482 1.11) says a refusal
 * in place of the refused toast — the SEO room's banner — and is given (sentence, answer, what); `long` keeps the
 * success toast 10 s; `scope` is its toasts' (showToast). Resolves true when the server took it.
 * @typedef {{ status: number, body: any }} Answer
 * @typedef {{ apply: () => unknown, revert: () => unknown, send: () => Promise<Answer>, message?: string | ((res: Answer) => string), what?: string | null, undo?: Edit | null, ok?: (res: Answer) => boolean, refusal?: (res: Answer) => string, onRefused?: ((sentence: string, res: Answer, what: string | null) => unknown) | null, long?: boolean, scope?: string | null }} Edit
 * @param {Edit} edit
 * @returns {Promise<boolean>}
 */
export async function optimistic({ apply, revert, send, message, what = null, undo = null, ok = succeeded, refusal = refusalLine, onRefused = null, long = false, scope = null }) {
  apply();
  let res;
  try {
    res = await send();
  } catch {
    res = { status: 0, body: null };
  }
  if (!ok(res)) {
    revert();
    if (onRefused) onRefused(refusal(res), res, what);
    else showToast({ message: refusal(res), tone: 'refused', what, scope });
    return false;
  }
  const text = typeof message === 'function' ? message(res) : message;
  if (text || undo) {
    showToast({ message: text ?? 'Done', undo: undo ? () => optimistic(undo) : null, long, scope });
  }
  return true;
}
