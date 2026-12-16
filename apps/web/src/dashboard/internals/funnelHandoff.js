// CVL-770 ITEM 5a — THE FUNNEL ASK DRAFTED, FROM THE PANE TO FUNNELS, MAKE YOUR OWN (owner, 3 Nov: "Why can't it
// create a funnel?"). Ask may not save a funnel from the pane; the funnel it drafted comes back on its step
// (visible.funnel_draft, packages/db ask-funnel-draft.ts) and the pane's "Create this funnel" hands it here. The Funnels
// room takes it once and fills its own form; the owner checks it and presses the room's own Save. Nothing here saves.
//
// MEMORY ONLY: never the URL, a hash, local or session storage, so no link from outside and no other tab can fill the
// form. Re-checked with the store's limits (funnelLimits.js, held to funnels.ts by its test), whole or not at all.
import { CONTACT_METHODS, EVENT_KEY_PATTERN, MAX_FUNNEL_NAME, MAX_FUNNEL_STEPS, MAX_PATH_CONTAINS } from './funnelLimits';

let held = null;
let heldAt = 0;
let heldWs = null; // the site it was drafted for: another site's Funnels never takes it (the Orch's security pass)
const subs = new Set();
/** A draft not taken this soon after the press is dropped: a Funnels opened later, another way, starts empty. */
export const HANDOFF_MS = 30_000;
const live = (ws) => held !== null && Date.now() - heldAt <= HANDOFF_MS && Boolean(ws) && ws === heldWs;

const str = (v) => typeof v === 'string';

/** The draft as the room may take it ({ name, steps: [{ eventKey, pathContains, method }] }), or null. */
export function checkedFunnelDraft(d) {
  if (!d || !str(d.name) || !Array.isArray(d.steps)) return null;
  const name = d.name.trim();
  if (!name || name.length > MAX_FUNNEL_NAME || d.steps.length < 2 || d.steps.length > MAX_FUNNEL_STEPS) return null;
  const ok = d.steps.every((s) => s && str(s.eventKey) && EVENT_KEY_PATTERN.test(s.eventKey)
    && (s.pathContains === null || (str(s.pathContains) && s.pathContains.length <= MAX_PATH_CONTAINS))
    && (s.method === null || (s.eventKey === 'contact_click' && CONTACT_METHODS.includes(s.method))));
  return ok ? { name: d.name, steps: d.steps.map((s) => ({ eventKey: s.eventKey, pathContains: s.pathContains, method: s.method })) } : null;
}

/** The pane hands a draft over, for the site it was drafted on; false (and nothing held) when it does not pass. */
export function handFunnelDraft(d, ws) {
  held = ws ? checkedFunnelDraft(d) : null;
  heldAt = Date.now();
  heldWs = ws ?? null;
  for (const fn of subs) fn();
  return held !== null;
}

/** Whether a draft waits (the room fills its form a commit later: funnelKept.js useStepsLink). */
export const hasFunnelDraft = (ws) => live(ws);

/* [removed when published: a note that named a real site or a private business detail] */
export function takeFunnelDraft(ws) {
  const d = live(ws) ? held : null;
  held = null;
  heldWs = null;
  return d;
}

/** For a room that is already open when a draft is handed over. */
export function subscribeFunnelDraft(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
}
