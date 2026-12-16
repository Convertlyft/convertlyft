// The Funnels page's shaping, pure — persisted funnel <-> step editor, the
// unsaved-changes check, the query the compiler is asked for, and the
// suggestion cards. No fetches, no JSX, so all of it is seam-tested in
// apps/web/tests/funnelStore.test.ts and the component stays mechanical.
//
// WHERE FUNNELS LIVE NOW. They are rows in the workspace's `funnels` table
// (migration 0115), not `localStorage`. The old browser store held one list per
// browser: a funnel the owner built at their desk did not exist on their phone,
// was not in anyone else's account, and could not be pointed at by an alert.
// Nothing here reads or writes localStorage.

import { HIDDEN_EVENT_KEYS, didText, stepName } from './eventNames';
import { siteClock, siteDay } from './reportZone';
import { FUNNEL_WORDS } from '../../../../../packages/db/src/owner-words';

/** The workspace's own stage model — the funnel ingest files events against.
 *  It has no editable steps here; its steps are stages. */
export const isStageModel = (funnel) => funnel?.kind === 'stage_model';

/** A funnel Convertlyft proposed and nobody has confirmed yet. */
export const isSuggested = (funnel) => funnel?.source === 'suggested';

/** PT16: a method only means something on a contact step; anywhere else, or
 *  absent, it is null ("any way"). */
export const stepMethod = (event, method) => (event === 'contact_click' && method ? method : null);

/** `{ method }` when the step is narrowed to one way of getting in touch, else
 *  nothing: a step without one keeps exactly the shape it had before PT16, and
 *  the server reads an absent method as "any way". */
const methodField = (event, method) => {
  const m = stepMethod(event, method);
  return m ? { method: m } : {};
};

/** Persisted funnel -> the editor's rows. `id` travels so a save can keep the
 *  step's identity; a step with no id is one the owner just added. */
export function editorSteps(funnel) {
  if (!funnel || isStageModel(funnel)) return [];
  return funnel.steps.map((s) => ({
    id: s.id,
    event: s.eventKey,
    path: s.pathContains ?? '',
    ...matchField(s.pathContains, s.pathMatch),
    ...methodField(s.eventKey, s.method),
    ...groupFields(s.eventKey, s.pageType, s.orEventKeys),
  }));
}

/** CVL-821: a section step (the page or a page under it) carries its match; an "address contains" step carries none,
 *  so it keeps the shape it always had. */
const matchField = (path, match) => (path && match === 'section' ? { match: 'section' } : {});
const sameMatch = (a, b) => (a.pathMatch === 'section') === (b.pathMatch === 'section');

/** CVL-388 S16: a page group (`pageType`, page views only) and the extra events a step also counts
 *  (`or`), carried only when the step has them, so every other step keeps its shape. */
function groupFields(event, pageType, or) {
  return {
    ...(event === 'pageview' && pageType ? { pageType } : {}),
    ...(Array.isArray(or) && or.length > 0 ? { or: [...or] } : {}),
  };
}
const sameOr = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

/** Editor rows -> the save payload. Rows with no event chosen are dropped:
 *  a blank row is a row the owner is still filling in, not a step. */
export function toSaveSteps(rows) {
  return rows
    .filter((r) => r.event)
    .map((r) => ({
      ...(r.id ? { id: r.id } : {}),
      eventKey: r.event,
      pathContains: r.path?.trim() ? r.path.trim() : null,
      ...(r.path?.trim() && r.match === 'section' ? { pathMatch: 'section' } : {}),
      ...methodField(r.event, r.method),
      ...(r.event === 'pageview' && r.pageType ? { pageType: r.pageType } : {}),
      ...(Array.isArray(r.or) && r.or.length > 0 ? { orEventKeys: [...r.or] } : {}),
    }));
}

/** The rows the funnel compiler is actually asked about — the same filter the
 *  save uses, so what is drawn and what is stored can never drift apart. */
export const measurableSteps = (rows) => rows.filter((r) => r.event);

/**
 * Is there anything unsaved? Compares the editor against the persisted row,
 * field by field. A reorder counts, a path edit counts, whitespace does not.
 */
export function isDirty(funnel, rows, name) {
  if (!funnel) return measurableSteps(rows).length > 0;
  if ((name ?? '').trim() !== funnel.name) return true;
  const saved = editorSteps(funnel);
  const live = rows.filter((r) => r.event);
  if (saved.length !== live.length) return true;
  return saved.some(
    (s, i) =>
      s.event !== live[i].event ||
      (s.path ?? '').trim() !== (live[i].path ?? '').trim() ||
      (s.match === 'section') !== (live[i].match === 'section') ||
      stepMethod(s.event, s.method) !== stepMethod(live[i].event, live[i].method) ||
      (s.pageType ?? null) !== (live[i].pageType ?? null) ||
      !sameOr(s.or, live[i].or),
  );
}

/**
 * The starting steps for a brand-new funnel, derived from what this site
 * actually sends rather than from a fixed pair.
 *
 * `pageview` leads when the site sends it, because it is the honest
 * denominator. The second row is left for the owner unless the site has exactly
 * one other event, in which case there is nothing to choose between.
 */
export function newFunnelDraft(eventKeys = []) {
  // A bot report, a speed reading or an error is never a step (eventNames.js).
  const keys = eventKeys.filter((k) => k && !HIDDEN_EVENT_KEYS.includes(k));
  const first = keys.includes('pageview') ? 'pageview' : (keys[0] ?? '');
  const others = keys.filter((k) => k !== first);
  return [
    { event: first, path: '' },
    { event: others.length === 1 ? others[0] : '', path: '' },
  ];
}

// ── Steps that can never count anyone ──────────────────────────────────────
//
// [removed when published: a note that named a real site or a private business detail]
// use `page_view`, `click` and `submit`, which those sites have never sent —
// the tracker sends `pageview`. The list showed them like any healthy funnel,
// and opening one only said "check the event name or widen the range", which
// widening can never help. `sent` is every key the site has EVER sent us
// (/funnel-keys `ever`); null means that read failed, and then nothing is
// called broken.

/** The steps naming a key the site has never sent, 1-based. */
export function unsentSteps(keys, sent) {
  if (!Array.isArray(sent)) return [];
  const have = new Set(sent);
  // CVL-388 S16: "visit" (step 1 "Visited") is every visit, not an event the site sends.
  return keys.flatMap((k, i) => (k && k !== 'visit' && !have.has(k) ? [{ step: i + 1, eventKey: k }] : []));
}

const quote = (k) => `“${k}”`;
const andList = (xs) => (xs.length < 2 ? `${xs[0]}` : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const squash = (k) => k.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Which step, which event, and what it costs, in one plain sentence — plus
 *  the site's own spelling when it sends a near twin (page_view → pageview). */
export function brokenLine(keys, sent) {
  const bad = unsentSteps(keys, sent);
  if (bad.length === 0) return null;
  const events = [...new Set(bad.map((b) => b.eventKey))];
  const which = bad.length === 1 ? `Step ${bad[0].step} uses` : `Steps ${andList(bad.map((b) => b.step))} use`;
  const what =
    events.length === 1
      ? `${quote(events[0])}, an event this site has never sent us`
      : `${andList(events.map(quote))}, events this site has never sent us`;
  const cost = bad[0].step === 1 ? 'this funnel cannot count anyone' : `no one can get past step ${bad[0].step - 1}`;
  const near = [...new Set(events.flatMap((k) => sent.filter((s) => squash(s) === squash(k))))];
  return `${which} ${what}, so ${cost}.${near.length ? ` Your site sends ${andList(near.map(quote))}.` : ''}`;
}

/** The saved funnels that are broken, with their sentence. Never the stage model. */
export function brokenFunnels(funnels = [], sent) {
  return funnels
    .filter((f) => !isStageModel(f))
    .map((f) => ({ id: f.id, name: f.name, line: brokenLine(f.steps.map((s) => s.eventKey), sent) }))
    .filter((b) => b.line);
}

/**
 * WHAT THE TOP OF THE FUNNELS PAGE HAS TO BE, from what the workspace holds.
 *
 * The owner said the page looked unchanged. On the workspace he opens most he
 * [removed when published: a note that named a real site or a private business detail]
 * the first thing after the heading was a one-row table with two dashes in it,
 * the only way to make a funnel was a button inside the third card, and the
 * suggestion — which carries a real counted basis — was second from the bottom.
 *
 * `'measured'` means at least one step funnel exists, so the list and the chart
 * are the point of the page. Otherwise the point of the page is making the
 * first one, and the only question left is whether we have a suggestion to open
 * with. A suggestion we cannot show is NOT a reason to show nothing: three of
 * the four non-ready states (`unavailable`, `none`, `not_enough_traffic`,
 * `no_structure`) rendered no card at all before this.
 *
 * `load` IS THE THIRD ARGUMENT BECAUSE `[]` WAS ANSWERING THREE QUESTIONS.
 * An empty list meant "this workspace has no funnels", "we have not loaded yet"
 * and "the call to load them failed", and this returned the friendliest of the
 * three for all of them — so an owner whose connect service was down was told
 * they had no funnels, which is false, by the one block on the page in a
 * position to tell them otherwise. `'unknown'` and `'unloadable'` are those two
 * other answers, and they are checked FIRST: rows left over from the workspace
 * the owner just navigated away from are not a fact about this one either.
 *
 * It defaults to `'loading'` rather than `'ready'` on purpose. A caller that
 * says nothing about loading does not know, and the cost of failing that way is
 * a skeleton rather than a false sentence.
 */
export function funnelsPageMode(funnels = [], view, load = 'loading') {
  if (load === 'failed') return 'unloadable';
  if (load !== 'ready') return 'unknown';
  if ((funnels ?? []).some((f) => !isStageModel(f))) return 'measured';
  const ready = view?.state === 'ready' && (view.funnels?.length ?? 0) > 0;
  return ready ? 'first-funnel-suggested' : 'first-funnel-blank';
}

/** The start-here card's opening (Funnels redesign, app audit 2026-09-30). It
 *  used to point at "the funnel in the list below" — the stage model, which this
 *  page no longer lists because nothing here can count it (open question 1). */
export const FIRST_FUNNEL_INTRO =
  'A funnel counts how many visits do a few things on your site in order, and shows where most of ' +
  'them stop. Pick the steps that lead to a sale or a lead.';

/**
 * WHY THERE IS NO SUGGESTION, one sentence per reason.
 *
 * "We could not check just now" and "we looked and found nothing" are different
 * facts about different things — the first is about us, the second about the
 * site — and the card said the second one for both. A failed suggest call was
 * reported to the owner as a finding about their pages.
 */
export const NO_SUGGESTION_LINE = {
  unavailable:
    'We could not check for suggestions just now, so we do not know whether there is one for this site.',
  none: 'We looked at your pages and found nothing worth suggesting yet.',
  not_enough_traffic: 'There is not enough traffic here yet for us to suggest a funnel.',
  no_structure: 'Your pages do not yet show a path we could build a suggestion from.',
};

/** The server's own sentence wins wherever it sent one: it carries the
 *  workspace's real counts, and this composes no number of its own. */
export const noSuggestionLine = (view) =>
  view?.state === 'loading'
    ? null
    : (view?.reason ?? NO_SUGGESTION_LINE[view?.state] ?? NO_SUGGESTION_LINE.unavailable);

/**
 * Move one editor row to another index.
 *
 * Pure, and it carries the rows themselves rather than their events, so every
 * `id` travels. That is the whole point: `funnel_steps.id` is the step's
 * identity (packages/db/src/funnels.ts), an alert or a comparison may key on
 * it, and the workaround this replaces — "remove and re-add" — destroyed it.
 * An out-of-range index returns the order unchanged rather than dropping a
 * step, because a keyboard handler at the end of a list will ask for one.
 */
export function moveStep(steps, from, to) {
  const n = steps.length;
  if (from === to || from < 0 || to < 0 || from >= n || to >= n) return [...steps];
  const next = [...steps];
  const [row] = next.splice(from, 1);
  next.splice(to, 0, row);
  return next;
}

/** Suggested names can repeat if the owner keeps two; make the second one
 *  distinguishable rather than refusing the save. */
export function uniqueName(name, existing = []) {
  const taken = new Set(existing.map((f) => f.name));
  if (!taken.has(name)) return name;
  for (let n = 2; n < 100; n += 1) {
    const next = `${name} (${n})`;
    if (!taken.has(next)) return next;
  }
  return name;
}

/**
 * THE CALLS ONE SAVE MAKES, in order.
 *
 * Pure so the sequence can be tested without a browser: there is no React
 * harness in this repo, and "did saving a suggestion actually adopt it?" is a
 * question about the order of three calls, not about the DOM.
 *
 * A funnel with no id is a create. An existing one is a rename only when the
 * name really changed, a step write only when the steps really changed, and an
 * `accept` whenever it was still marked as ours — an owner who edited a
 * suggestion and pressed Save has adopted it, and the label under the button
 * says so. Without that last call the page would promise something it never
 * did.
 */
export function savePlan(funnel, name, rows) {
  const steps = toSaveSteps(rows);
  if (steps.length === 0) return { error: 'A funnel needs at least one step with an event chosen.' };
  if (!funnel && steps.length < 2) return { error: 'A new funnel needs two steps to show where people drop out.' };
  if (!funnel) return { calls: [{ action: 'create', payload: { name, steps } }] };
  const calls = [];
  if ((name ?? '').trim() !== funnel.name) {
    calls.push({ action: 'rename', payload: { funnel_id: funnel.id, name } });
  }
  if (isDirty(funnel, rows, funnel.name)) {
    calls.push({ action: 'steps', payload: { funnel_id: funnel.id, steps } });
  }
  if (isSuggested(funnel)) calls.push({ action: 'accept', payload: { funnel_id: funnel.id } });
  return { calls };
}

/**
 * Is there anything for Save to do? NOT the same question as "is it dirty".
 *
 * Opening a funnel seeds the editor from the stored row, so a suggestion nobody
 * has touched is clean — and gating the button on dirtiness alone greyed out
 * the one press that adopts it, while the caption underneath promised it would.
 * `savePlan` still has an `accept` to send. The two are held in agreement by
 * apps/web/tests/funnelStore.test.ts rather than by anyone remembering.
 */
// A new funnel: two chosen steps (savePlan refuses fewer). `rows` is the editor.
export const canSave = (funnel, dirty, rows = []) =>
  funnel ? Boolean(dirty) || isSuggested(funnel) : measurableSteps(rows).length >= 2;

/** What the button says it will do. Keeping a suggestion is not "saving": the
 *  press takes ownership of a funnel we proposed, and the word says so. */
export function saveLabel(funnel) {
  if (!funnel) return 'Save funnel';
  return isSuggested(funnel) ? 'Keep as mine' : 'Save';
}

// ── Suggestions ────────────────────────────────────────────────────────────

/** One line, on every suggestion, in the owner's language. The engine calls
 *  this `modelled`; this is what that word means to someone reading it. */
export const SUGGESTION_CAVEAT =
  'Suggested from your own pages — we picked the steps, nobody has confirmed them. ' +
  'The numbers on the funnel itself are measured.';

/**
 * The suggestion payload -> what the card renders.
 *
 * A refusal is a state with its own sentence, not an error: "not enough traffic
 * yet" is a fact about the workspace, and the server already wrote the sentence
 * with the workspace's real counts in it. This never composes its own.
 */
export function suggestionView(payload) {
  if (!payload || typeof payload !== 'object') {
    return { state: 'unavailable', funnels: [], reason: null };
  }
  // PT17: where the suggestion came from ('pages' = the site's typed pages, before visits) and
  // how many Needs-you pages it could not use.
  const extra = {
    ...(payload.builtFrom === 'pages' ? { builtFrom: 'pages', belowFloor: payload.belowFloor === 'no_structure' ? 'no_structure' : 'not_enough_traffic' } : {}),
    ...(Number.isFinite(payload.notCounted) && payload.notCounted > 0 ? { notCounted: payload.notCounted } : {}),
    // [removed when published: a note that named a real site or a private business detail]
    ...(typeof payload.workedOutAt === 'string' && Number.isFinite(Date.parse(payload.workedOutAt)) ? { workedOutAt: payload.workedOutAt } : {}),
  };
  if (payload.status === 'ok') {
    return {
      state: Array.isArray(payload.funnels) && payload.funnels.length > 0 ? 'ready' : 'none',
      funnels: Array.isArray(payload.funnels) ? payload.funnels : [],
      reason: null,
      ...extra,
    };
  }
  // [removed when published: a note that named a real site or a private business detail]
  if (payload.status === 'pending') return { state: 'pending', funnels: [], reason: payload.reason ?? null };
  if (payload.status === 'not_enough_traffic' || payload.status === 'no_structure') {
    return { state: payload.status, funnels: [], reason: payload.reason ?? null, ...(extra.notCounted ? { notCounted: extra.notCounted } : {}) };
  }
  return { state: 'unavailable', funnels: [], reason: null };
}

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** QA-100: "Worked out Oct 19, 07:12." in the site's time (S7: no zone suffix), or null for a live answer. */
export function workedOutLine(view) {
  if (!view?.workedOutAt) return null;
  const d = siteDay(view.workedOutAt);
  return `${FUNNEL_WORDS.workedOut} ${MON[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}, ${siteClock(view.workedOutAt)}.`;
}

/** Two step lists are the same funnel when the same events run in the same
 *  order with the same page and contact-method filters. Names are not
 *  compared: `uniqueName` rewrites them, so name equality would say
 *  "different" about a funnel the owner already keeps. */
const sameSteps = (a, b) =>
  a.length === b.length &&
  a.every(
    (s, i) =>
      s.eventKey === b[i].eventKey &&
      (s.pathContains ?? null) === (b[i].pathContains ?? null) &&
      sameMatch(s, b[i]) &&
      stepMethod(s.eventKey, s.method) === stepMethod(b[i].eventKey, b[i].method) &&
      (s.pageType ?? null) === (b[i].pageType ?? null) &&
      sameOr(s.orEventKeys, b[i].orEventKeys),
  );

/**
 * The suggestions that are not already saved.
 *
 * Suggestions are derived from the site, so the list does not change when one
 * is kept — without this the card kept offering a funnel the owner had just
 * added, and pressing it again silently made a second copy under a `(2)` name.
 * Matched on STRUCTURE for that reason.
 */
export function unkeptSuggestions(view, funnels = []) {
  const saved = funnels.filter((f) => !isStageModel(f)).map((f) =>
    f.steps.map((s) => ({ eventKey: s.eventKey, pathContains: s.pathContains ?? null, pathMatch: s.pathMatch ?? null, method: s.method ?? null, pageType: s.pageType ?? null, orEventKeys: s.orEventKeys ?? null })),
  );
  return { ...view, funnels: view.funnels.filter((s) => !saved.some((k) => sameSteps(k, s.steps))) };
}

/**
 * PT14 — each suggested step's own measured session count, in one sentence.
 *
 * The counts are taken one step at a time over the suggestion's window, not
 * "after the step before": 64 sessions on a page next to 90 contact clicks is
 * real (people contact from other pages too), and it would read as a funnel
 * that went up if it were drawn as one. So the sentence says how they were
 * counted, and the funnel itself, once kept, counts people in order. Null when
 * any step has no count: a missing number is not shown as one.
 */
export function suggestionCounts(suggestion) {
  const steps = suggestion?.steps;
  if (!Array.isArray(steps) || steps.length === 0) return null;
  if (!steps.every((s) => Number.isFinite(s?.sessions)) || !Number.isFinite(suggestion.windowDays)) return null;
  const n = (v) => v.toLocaleString('en-US');
  const what = (s) => {
    const named = stepName({ event: s.eventKey, path: s.pathContains, method: s.method });
    return named.known ? didText(named) : `did “${s.eventKey}”`;
  };
  const parts = steps.map((s, i) => (i === 0 ? `${n(s.sessions)} visits ${what(s)}` : `${n(s.sessions)} ${what(s)}`));
  return (
    `Measured over the last ${suggestion.windowDays} days. Each number counts that step alone, not in order; ` +
    `once kept, the funnel counts only visits that did the steps in order: ${parts.join(' · ')}.`
  );
}

/** A suggestion -> the create payload. The name is made unique against what is
 *  already saved, and `source` marks it as ours until someone keeps it. */
export function suggestionToCreate(suggestion, existing = []) {
  return {
    name: uniqueName(suggestion.name, existing),
    steps: suggestion.steps.map((s) => ({
      eventKey: s.eventKey,
      pathContains: s.pathContains,
      ...(s.pathContains && s.pathMatch === 'section' ? { pathMatch: 'section' } : {}),
      ...methodField(s.eventKey, s.method),
    })),
    source: 'suggested',
  };
}

// ── Delete ──────────────────────────────────────────────────────────────────
// The stage model is the funnel ingest files events against (`findDefaultFunnelId`,
// packages/db/src/db.ts) and `deleteFunnel` refuses it with a 409. It is never a
// tab on this page, so the block below is the second line, not the first: it
// keeps a Delete button from ever being offered for it if that changes.

export const DEFAULT_FUNNEL_LINE = "This is the site's default funnel; it can be edited, not deleted.";

/** Why this funnel cannot be deleted, or null when it can. */
export const deleteBlock = (funnel) => (isStageModel(funnel) ? DEFAULT_FUNNEL_LINE : null);

/** The confirm dialog's words: the funnel by name, and what goes with it. */
export function deleteQuestion(funnel) {
  return {
    title: `Delete funnel “${funnel.name}”?`,
    body: 'Its steps are removed; your visit data is not.',
    confirm: 'Delete funnel',
  };
}

export const deletedLine = (funnel) => `Deleted the funnel “${funnel.name}”.`;

/** A refused delete: the sentence, how loud, and whether pressing again could help.
 *  The server's own reason wins (the 409 on the stage model carries one). A refused
 *  seat, a protected funnel or a funnel already gone is FINAL and is information
 *  (no retry button); an unreachable service or our own error is red and may pass. */
export function deleteRefusal(res) {
  const reason = typeof res?.body?.reason === 'string' && res.body.reason.trim() ? res.body.reason.trim() : null;
  const final = (message) => ({ message: reason ?? message, severity: 'info', final: true });
  if (res?.status === 409) return final('This funnel cannot be deleted.');
  if (res?.status === 403) return final('Your seat cannot change funnels in this workspace, so nothing was deleted.');
  if (res?.status === 404) return final('That funnel is no longer here, so there was nothing to change.');
  if (!res || res.status === 0) {
    return { message: 'We could not reach the part of Convertlyft that saves funnels, so nothing was deleted. Try again in a moment.', severity: 'error', final: false };
  }
  return { message: reason ?? 'We could not delete that funnel. Nothing was changed.', severity: 'error', final: false };
}

// CVL-388 S9-4: a to-do about one step ("add to cart → checkout start loses most people") opens Funnels on
// it: ?steps=<from>><to> names two event keys. A saved funnel holding them in that order opens; with none,
// a new funnel opens drafted with those two steps, counted at once.
export function stepsFrom(param) {
  const pair = typeof param === 'string' ? param.split('>') : [];
  return pair.length === 2 && pair.every(Boolean) ? pair : null;
}
export function funnelWithSteps(funnels, [from, to]) {
  return (funnels ?? []).find((f) => {
    const keys = (f.steps ?? []).map((s) => s.eventKey);
    const i = keys.indexOf(from);
    return i >= 0 && keys.indexOf(to, i + 1) > i;
  }) ?? null;
}
