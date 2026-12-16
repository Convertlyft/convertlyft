// CVL-661 Ask S10 (epic CVL-636, G21) — STARTER QUESTIONS WITH FILL-IN SLOTS, ONLY FROM READINGS THE SITE HAS.
//
// The reading is the site's own open to-dos (the /insights payload the shell already reads for Ask): each slot is
// filled from one of them, never made up, and a page with no such reading offers no starter. A press puts the
// question in the input box with its slot selected, so typing replaces it (the "fill-in slot", R1: Webex).
// Funnels and Traffic offer none yet: the G21 table's slots there (a funnel step, a traffic source) are readings the
// pane does not hold; the page's first reading on the server (ask-page-map.ts) is where they will come from.
import { ASK_PANE, RESULTS } from '../../../../../packages/db/src/owner-words';

/** The open to-dos, most important first. Anything that is not a to-do with a title is not a reading. */
export function openTodos(payload) {
  const items = Array.isArray(payload?.items) ? payload.items : [];
  return items
    .filter((t) => t && typeof t.title === 'string' && t.title.trim() !== '' && (t.status ?? 'open') === 'open')
    .sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER));
}

const PROBLEMS = ['friction', 'errors', 'health'];
const HOME_STARTERS = ['fixFirst', 'visitorsFrom', 'leavePages', 'issuesToday'];
const isPath = (s) => typeof s === 'string' && /^\/[^\s]*$/.test(s);

/** One starter: the whole question, and where its slot sits in it (null for a question with no slot). */
function starter(key, template, values = {}, slotName = null) {
  if (!slotName) return { key, text: template.replace(/\{(\w+)\}/g, (_, k) => values[k]), slot: null };
  const [before, after] = template.split(`{${slotName}}`);
  const fillRest = (s) => s.replace(/\{(\w+)\}/g, (_, k) => values[k]);
  const head = fillRest(before);
  const value = values[slotName];
  return { key, text: head + value + fillRest(after), slot: { start: head.length, end: head.length + value.length } };
}

/**
 * The starters for this page. `kind` is askPane.js pageKind (null before the server list is known: nothing).
 * @param {string} page
 * @param {{ insights?: any, siteType?: string | null, kind: string | null }} readings
 */
export function startersFor(page, { insights, siteType = null, kind }) {
  if (!kind || kind === 'help') return [];
  const todos = openTodos(insights);
  const results = (RESULTS[siteType] ?? RESULTS.unknown).many;
  const out = [];
  if (page === 'home') {
    // CVL-770 (UX review 3 Nov A3, TOP-FIXES 9): the four questions that passed live in the owner's pitch demo list
    // (Q8, Q2, Q4, Q5), to-do or not. None has a slot, so nothing in them is made up.
    for (const k of HOME_STARTERS) out.push(starter(k, ASK_PANE[k]));
  } else if (page === 'insights') {
    if (todos.length >= 2) out.push(starter('mattersMost', ASK_PANE.mattersMost));
    if (todos.length) out.push(starter('doThis', ASK_PANE.doThis, { todo: todos[0].title }, 'todo'));
  } else if (page === 'sessions' || page === 'replays') {
    const path = todos.filter((t) => PROBLEMS.includes(t.surface) || t.surface === 'funnels').map((t) => t.subject).find(isPath);
    if (path) out.push(starter('leftAt', ASK_PANE.leftAt, { page: path }, 'page'));
  } else if (PROBLEMS.includes(page)) {
    if (todos.some((t) => PROBLEMS.includes(t.surface))) out.push(starter('costsMe', ASK_PANE.costsMe, { results }));
    const error = todos.find((t) => t.surface === 'errors' && t.subjectKind === 'error' && typeof t.subject === 'string' && t.subject.trim());
    if (error) out.push(starter('stopping', ASK_PANE.stopping, { error: error.subject, results }, 'error'));
  } else if (page === 'seo') {
    const path = todos.filter((t) => t.surface === 'seo').map((t) => t.subject).find(isPath);
    if (path) out.push(starter('notRanking', ASK_PANE.notRanking, { page: path }, 'page'));
  }
  return out;
}
