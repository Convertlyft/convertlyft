/**
 * WHAT YOUR OWN EVENTS MEAN, IN THE ANALYTICS ROOM — every word an owner reads about it (Page types epic,
 * slice PT26). The why line itself is built on the server from measured facts only
 * (packages/db/src/event-meaning.ts meaningWhy); this file says the rest. No method is ever named: the
 * owner is told what an event means and how sure we may be, never how it was decided.
 */
import { RIGHT_LABELS } from './team-logic';
import { span } from './homeFormat';
import { STATUS_WORDS } from './pageTypesCopy';
import { MEANINGS, RESULTS, countsAs } from '../../../../../packages/db/src/owner-words';

/** The 4 meanings in the fixed order (packages/db/src/event-meaning.ts EVENT_MEANINGS). */
export const MEANING_ORDER = Object.freeze(['conversion', 'intent_step', 'engagement', 'noise']);

/** The site type's words (RESULTS, keyed by the stored site_types value); unknown when not known. */
const resultsFor = (siteType) => (siteType && RESULTS[siteType]) || RESULTS.unknown;

/**
 * The owner's names (GLOSSARY.md D19): "Counts as a sale" in the site type's word, then the fixed three.
 * Held equal to the server's eventMeaningLabels by apps/web/tests/event-meanings-card.test.ts.
 */
export const meaningNames = (siteType) => Object.freeze({
  conversion: countsAs(resultsFor(siteType).one),
  intent_step: MEANINGS.intent_step,
  engagement: MEANINGS.engagement,
  noise: MEANINGS.noise,
});

/** The names when the site type is not known yet. */
export const MEANING_NAMES = meaningNames(null);

/**
 * CVL-763 follow-up (UX review a1 C4; Orch ruling (b)): the small line under a key of the site's own in Traffic's
 * "What people did": its stored meaning in D19's words, "Estimated" beside it until it is confirmed. Null when nothing
 * is stored for the key, or it is still asking (needs you, not sorted yet): then the key shows alone.
 */
export function meaningLine(event, names) {
  if (!event?.meaning || !names[event.meaning]) return null;
  return event.status === 'estimated' ? `${names[event.meaning]} · ${STATUS_WORDS.estimated}` : names[event.meaning];
}

export const MEANINGS_TITLE = 'What your own events mean';
/** "Events your site sends of its own. A sale and the steps toward one can be funnel steps. …" */
export function meaningsCaption(siteType) {
  const one = resultsFor(siteType).one;
  const lead = `${/^[aeiou]/i.test(one) ? 'An' : 'A'} ${one}`;
  return `Events your site sends of its own. ${lead} and the steps toward one can be funnel steps. '${MEANINGS.engagement}' and '${MEANINGS.noise}' never count as a missed ${one}.`;
}
export const MEANINGS_CAPTION = meaningsCaption(null);
export const MEANINGS_LABEL = 'Your own events';
export const CHANGE_WORD = 'Change';
export const NO_RIGHT_TO_SET_MEANINGS = `Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right, can change what an event means.`;

const n = (x) => new Intl.NumberFormat('en-US').format(Number(x) || 0);

/**
 * [removed when published: a note that named a real site or a private business detail]
 * touched in the card's window (the same population, so never fewer than the event's). Without one, the count alone.
 */
/** @param {{ visits: number, events: number }} e @param {number | null} [siteVisits] */
export function countLine(e, siteVisits = null) {
  const sent = `sent ${n(e.events)} ${e.events === 1 ? 'time' : 'times'}`;
  // Never in a visit: its why already says "Sent N times, never during a visit" (PT26c: said once, not twice).
  if (!(e.visits > 0)) return null;
  const of = siteVisits > 0 ? ` of ${n(siteVisits)}` : '';
  return `In ${n(e.visits)}${of} ${e.visits === 1 && !of ? 'visit' : 'visits'}, ${sent}`;
}

/**
 * The card's own window, said as the server counted it (never re-derived here): "Counted Sep 13–Oct 12
 * (30 days), not the dates picked above." Null before the first read.
 * @param {string | null} from @param {string | null} to @param {number} [windowDays]
 */
export function windowLine(from, to, windowDays = 30) {
  if (!from || !to) return null;
  return `Counted ${span(from, to)} (${windowDays} days), not the dates picked above.`;
}

/** "A step toward it or Shows interest?" — the question a needs-you event asks. */
export const needsYouQuestion = (candidates, names = MEANING_NAMES) => `${(candidates ?? []).map((c) => names[c] ?? c).join(' or ')}?`;

/** The Change button's name: its visible word first, then which event it is for. */
export const changeFor = (e) => `${CHANGE_WORD} what ${e.key} means`;
/** A needs-you reading's button name. */
export const markAs = (e, meaning, names = MEANING_NAMES) => `Mark ${e.key} as ${names[meaning] ?? meaning}`;

/** "scan_requested is set to “Counts as a sale”." */
export const meaningSetLine = (key, meaning, names = MEANING_NAMES) => `${key} is set to “${names[meaning] ?? meaning}”.`;

export function meaningSetFailure(res) {
  if (res?.status === 403) return NO_RIGHT_TO_SET_MEANINGS;
  if (!res || res.status === 0) return "We couldn't reach the server. Nothing was changed.";
  return "That didn't save. Nothing was changed.";
}
