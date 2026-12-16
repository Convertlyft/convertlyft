// The Replays room's small decisions and sentences (fix batch m3–4, Replays
// #5–#9). Pure, so apps/web/tests/replays-m34.test.ts can hold them; the
// components only render what these return.

import { INSTALL_OWN_VISITS, INSTALL_OWN_VISITS_DETAIL, installLine } from '../../../../../packages/db/src/install-copy';

/**
 * The moment a finding is about, as the player's `?at=` names it: an event key.
 * The player jumps to the first marker of that kind (ReplaysGrid.jsx, "THE LINK
 * CARRIES A REASON, NOT A MILLISECOND"). replays.friction-evidence is built
 * from dead-click rows (packages/db/src/insight/rules-behavior.ts).
 */
const FINDING_MOMENT = { 'replays.friction-evidence': 'dead_click' };
export const momentOf = (item) => FINDING_MOMENT[item?.ruleId] ?? null;

/**
 * Where `?at=` opens the player: `undefined` while the session's own events are
 * still loading (the friction markers come from them, and deciding on the
 * recording's moments alone gave up before they landed), else the first marker
 * of that kind, or null when the recording has none.
 */
export function jumpTo(moments, at, eventsLoaded) {
  if (!at || !eventsLoaded) return undefined;
  const hit = (moments ?? []).find((m) => m.event_key === at);
  return hit ? hit.t_ms : null;
}

/**
 * A Friction row's recording: its first sample, opened at the kind of click the
 * row counts. The samples are recorded sessions only (live-sql.mjs), so there is
 * a recording behind every one; a row without samples has nothing to open.
 */
export function recordingOfFriction(f) {
  const s = (f?.samples ?? []).find((x) => x?.sessionId);
  return s ? { session: s.sessionId, at: f.kind } : null;
}

/** What the player says when there is nothing to play. `/replay` answers
 *  `meta: null` when the visit has no recording at all. */
export function playerEmptyLine(raw) {
  // E6: a /rec.js recording with uploads plays in RecPlayer; this line is for one whose uploads are gone.
  if (raw?.format === 'rec1' || raw?.meta?.format === 'rec1') {
    // CVL-473: uploads came back, but none carried the page (the visit left, or was a bot, before it was recorded).
    if ((raw.uploads ?? []).length > 0) return 'This visit left before the page was recorded, so there is nothing to play.';
    return 'This visit was recorded, but none of its recording could be read back.';
  }
  return raw?.meta
    ? 'This recording was stored, but nothing in it could be read.'
    : 'This visit was not recorded.';
}

/** REPLAYS_SQL's cap (replay-sql.mjs): the newest 100 recordings in the range. */
export const LIST_LIMIT = 100;

/** What the list below holds, and what the filters search. */
export function listLine(count) {
  if (count >= LIST_LIMIT) {
    return `Below are the newest ${LIST_LIMIT} recordings in this range, newest first. The filters search only these ${LIST_LIMIT}.`;
  }
  return count === 1
    ? 'Below is the 1 recording in this range.'
    : `Below are all ${count} recordings in this range, newest first.`;
}

/** REPLAY_RETENTION_DAYS (packages/db/src/replay-retention.ts); the test holds the two equal. */
const RETENTION_DAYS = 90;
export const EMPTY_LIST_LINE = `No recordings in this range. Each recording is kept for ${RETENTION_DAYS} days.`;

/**
 * PageFlows A6: an empty list says why. A tag that has never sent anything
 * (installVerdict state `never`) gets the next step, not a range to widen;
 * anything else, or no answer yet, keeps the range line.
 * CVL-500: `tag` is tagState() of the same answer. Only the owner's own visits means the tag works —
 * Traffic's words, and no "Add the tag".
 * @param {{ state?: string } | null | undefined} verdict
 * @param {string | null} [tag]
 */
export function emptyReplays(verdict, tag = null) {
  if (tag === 'own_visits_only') return { line: installLine(INSTALL_OWN_VISITS, INSTALL_OWN_VISITS_DETAIL), install: false };
  return verdict?.state === 'never'
    ? { line: 'No visit has reached us yet, so there is nothing to record. Add the tag to your site first.', install: true }
    : { line: EMPTY_LIST_LINE, install: false };
}

/**
 * The flag a recording carries for an error. Red "Crashed" only when the Errors
 * room placed one of its errors in the site's own code (owner `yours`, not set
 * aside) — packages/db/src/error-owner.ts decides that at ingest, and REPLAYS_SQL
 * counts those as `ownErrors`. Anything else (browser noise, an app, the
 * platform, unplaced) is a neutral "Error": red means broken, and it is not ours
 * to say the owner's site broke.
 */
export function crashFlag(r) {
  const own = Number(r?.ownErrors) > 0;
  if (!own && !r?.crashed) return null;
  return own
    ? { label: 'Crashed', severity: 'broken', title: 'An error in your site’s own code happened in this visit.' }
    : { label: 'Error', severity: null, title: 'An error happened in this visit. The Errors room has not placed it in your site’s own code.' };
}

/** The player's error card: red only when one of its errors is the owner's, and the one error to open. */
export function errorCard(errorMoments) {
  const list = errorMoments ?? [];
  const own = list.find((m) => m.tone === 'broken');
  return {
    tone: own ? 'broken' : null,
    note: own ? null : 'The Errors room has not placed this error in your site’s own code.',
    issue: (own?.issue ? own : list.find((m) => m.issue))?.issue ?? null,
  };
}
