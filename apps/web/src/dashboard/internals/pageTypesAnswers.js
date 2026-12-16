// The Page types room's answers the server's reads have not caught up with yet, shared with the
// sidebar's badge, as What to do's room shares its count with its badge (internals/todoCount.js).
//
// /page-types and /page-types-badge are cached for a few seconds on the server, so a page sorted in
// the lane would stay in the badge's count until the next read. The room records each answer here
// the moment it is given; the badge takes off the pages it still names that have an answer (the
// badge names its pages, so an answer the read already has is never taken off twice), and the room
// draws its lane and cards with them (pageTypesPage.js applyAnswers). Undo forgets the answer.

import * as React from 'react';

const EMPTY = {};
let current = { ws: null, answers: EMPTY };
const listeners = new Set();

function publish(next) {
  current = next;
  listeners.forEach((fn) => fn());
}

/** Record an answer: path → { type, visits, candidates, setBy, setByUser }. */
export function recordAnswer(ws, path, answer) {
  const base = current.ws === ws ? current.answers : EMPTY;
  publish({ ws, answers: { ...base, [path]: answer } });
}

/** Forget an answer (undone, or refused by the server). */
export function forgetAnswer(ws, path) {
  if (current.ws !== ws || !current.answers[path]) return;
  const { [path]: _gone, ...rest } = current.answers;
  publish({ ws, answers: rest });
}

const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
const snapshot = () => current;

/** The answers recorded for `ws`, or none. */
export function usePageTypeAnswers(ws) {
  const snap = React.useSyncExternalStore(subscribe, snapshot, snapshot);
  return snap.ws === ws ? snap.answers : EMPTY;
}
