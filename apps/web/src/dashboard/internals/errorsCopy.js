// Every word the Errors room says (docs/design/errors-room-2026-09-25.md §9, §4.3, §5.3, Q9–Q11;
// Task 18 of the Errors room epic). One place, so a sentence is changed once and pinned once —
// apps/web/tests/errors-what-counts.test.ts and errors-room-pile.test.ts hold them.
//
// NO NUMBER IS MADE HERE. Every figure a sentence carries is handed in from the `/errors` payload
// (apps/web/errors-sql.mjs) and these functions only choose the words around it. The old room told
// a shop "85 open issues in your site's own code" when three were; the headline below is the stored
// `yours` lane and nothing else, and the limit sentence travels with it (voice.md: say the limit in
// the same breath as the finding).

import { RIGHT_LABELS } from './team-logic';
import { ERROR_LANES, ERROR_STATES } from '../../../../../packages/db/src/owner-words';

// `full` and the sidebar's `needsYouLabel` live in errorsBadge.js, so the sidebar loads them alone.
import { full } from './errorsBadge';

export { full, needsYouLabel } from './errorsBadge';

/** The three owner buckets (§4.1, Q2), which are also the three answers to the unknown lane. */
export const LANES = {
  yours: 'Your code',
  apps: 'Apps & plugins you added',
  platform: 'Platform',
};
export const ANSWERS = ['yours', 'apps', 'platform'];
/** CVL-388 S20: the room's lanes (error-lane.ts), in the order they are shown. */
export const LANE_TITLES = { yours: ERROR_LANES.yours, appMaker: ERROR_LANES.appMaker, cantSee: ERROR_LANES.cantSee };
/** "How sure are we" (error-lane.ts `howSure`), as the page says it. */
export const HOW_SURE = { exact_spot: ERROR_LANES.exactSpot, file_only: ERROR_LANES.fileOnly, which_app: ERROR_LANES.whichApp, cant_see: ERROR_LANES.cantSeeSpot };
export const HOW_SURE_TITLE = ERROR_LANES.howSure;
/** The Can't see lane asks one thing, with one press per answer. */
export const UNKNOWN_QUESTION = ERROR_LANES.isThisMine;
export const ANSWER_LABELS = { yours: "Yes, it's mine", apps: "No, it's an app's", platform: "No, it's the platform's" };
export const UNKNOWN_WHY =
  "We can't tell whose code these are: the browser didn't say which file the error came from, or we don't recognize that file. " +
  'They are not in the count above, and they never notify you.';

/** Three kinds in one room (§5.1, Q18). */
export const KIND_LABEL = {
  exception: 'JS error',
  resource: "File didn't load",
  request: 'Request failed',
};

/**
 * Status, Linear-style: always icon + word + count (§7.1), never the colour alone. The severity is
 * the brand's: red = broken (getting worse, or broken again), amber = still open, green = closed.
 * "7 days" is the lifecycle's own rule (§7.2, TRANSITION_AFTER_DAYS), not a measurement.
 *
 * QUIET (fix batch m3–4, #6) is how an `ongoing` error not seen for over 7 days reads — the payload's
 * `quiet` — so "Ongoing" stops calling a weeks-silent error still happening. Neutral, not amber: nothing
 * is leaking while it is quiet. It is not a close: the spec closes an error only on evidence after a fix
 * (Q5, §7.3), so it stays open and every row says the day it was last seen.
 */
export const STATUSES = [
  { key: 'escalating', word: ERROR_STATES.escalating, severity: 'broken', why: 'Happening far more often than it usually does' },
  { key: 'regressed', word: ERROR_STATES.regressed, severity: 'broken', why: 'It was fixed, and it has happened again' },
  { key: 'new', word: ERROR_STATES.new, severity: 'warn', why: 'First seen in the last 7 days' },
  { key: 'ongoing', word: 'Ongoing', severity: 'warn', why: 'Seen in the last 7 days, and first seen before that' },
  // CVL-388 S20-4: quiet is not closed (that needs enough visits since, error-quiet-close.ts); went_quiet is.
  { key: 'quiet', word: ERROR_STATES.quiet, severity: 'info', why: 'Not seen in the last 7 days, but too few visits to its pages since to tell' },
  // CVL-388 S20-3: the to-do list's words for a fix (owner ruling 2026-10-18), the same in the digest and MCP.
  { key: 'fix_claimed', word: ERROR_STATES.fixChecking, severity: 'info', why: `Marked fixed. We're checking it on the next visits to its pages; if it happens again it moves to ${ERROR_STATES.regressed}` },
  { key: 'went_quiet', word: ERROR_STATES.wentQuiet, severity: 'win', why: `No fix needed: its pages had enough visits since that we would have seen it again. If it happens again it moves to ${ERROR_STATES.regressed}` },
  { key: 'confirmed_fixed', word: ERROR_STATES.confirmedFixed, severity: 'win', why: `Enough visits reached its pages since the fix that we would have seen it, and we didn't. If it happens again it moves to ${ERROR_STATES.regressed}` },
];
/**
 * The status a row is shown under (errors-sql.mjs `shown`, its twin): Confirmed fixed only on the check's word;
 * Went quiet when the nightly quiet close resolved it (S20-4); a claimed fix, or a close by hand, is
 * Fixed — checking; Quiet for an ongoing error the payload calls quiet.
 */
export function shownStatus(it) {
  if (it?.status === 'resolved' && it?.substatus === 'stayed_fixed') return 'confirmed_fixed';
  if (it?.status === 'resolved' && it?.substatus === 'quiet') return 'went_quiet';
  if (it?.status === 'resolved' || (it?.fixMarkedAt && it?.status !== 'regressed' && it?.status !== 'ignored')) return 'fix_claimed';
  return it?.status === 'ongoing' && it?.quiet === true ? 'quiet' : it?.status;
}

/**
 * The unit a count is in (§5.3, Q19). An exception counts every time it is thrown; a file or a
 * request that failed counts the page loads where it failed at least once — the tracker dedupes
 * those per page view. The two are never put in one sentence.
 */
export function countLine(kind, n) {
  if (kind === 'exception') return n === 1 ? '1 time' : `${full(n)} times`;
  return n === 1 ? '1 page load hit this' : `${full(n)} page loads hit this`;
}
export const peopleLine = (n) => (n === 1 ? '1 person' : `${full(n)} people`);

/** A placement our model made is modelled, and always says so (§4.4). */
export const ESTIMATE_LABEL = 'estimated';
export const NO_TITLE = 'No message was recorded for this one.';

/** The `browser` owner's name everywhere it is shown (§13.3): it holds extensions, and also browser
 *  notices, in-app browsers and old browsers — so never "browser extension" alone. */
export const BROWSER_LANE = 'Browser & extensions';

/** "2026-08-14" → "14 Aug 2026". The payload's dates are already the workspace's own days. */
export function dayLabel(iso) {
  const [y, m, d] = String(iso ?? '').split('-').map(Number);
  if (!y || !m || !d) return String(iso ?? '');
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}

/** An instant, as a day in the workspace's own timezone; UTC if that zone is not one we know. */
export function instantDay(iso, timezone) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const opts = { day: 'numeric', month: 'short', year: 'numeric' };
  try {
    return at.toLocaleDateString('en-GB', { ...opts, timeZone: timezone || 'UTC' });
  } catch {
    return at.toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });
  }
}

// ------------------------------------------------------------------------------ the headline ---

// Fix round 1 (ruling): the brief's wording said we "can't see" errors from marked devices — we do
// see them, in their own lane below; they are left out of the count.
export const LIMIT =
  "Errors from devices you've marked as yours are not in this count, and we can't see errors from " +
  'people who block our tag.';

// The headline — ONLY the `yours` lane, never unknown, never set aside (§9.1), and only the problems in it
// that reached a visit with time on the page (fix batch m3–4, blocker #1) — is internals/errorsList.js
// `headlineLines` since the list's redesign, with the rest of the lane in the same breath.

const span = (window) => {
  if (!window?.from) return 'since your tag first sent anything';
  if (!window.to || window.to === window.from) return `on ${dayLabel(window.from)}`;
  return `between ${dayLabel(window.from)} and ${dayLabel(window.to)}`;
};

/** "All caught up" (§9.5): what we watch, the span we looked at, and — in the same breath — the limit. CVL-763 follow-up
 *  (UX review a2#7): with errors in "Tell the app maker", it says where the count under it came from, so "All caught up"
 *  never sits above "Errors 3" unexplained. */
export function caughtUp(window, appMaker = 0) {
  const watch = "We watch every page that carries our tag for code that throws, files that don't load and requests that fail.";
  if (appMaker > 0) {
    const n = appMaker === 1 ? 'The 1 error' : `The ${appMaker.toLocaleString('en-US')} errors`;
    return `All caught up: nothing broke in your own code ${span(window)}. ${n} under Errors came from ${ERROR_LANES.appMakerSource}. ${watch}`;
  }
  return `All caught up. We saw nothing break in your own code ${span(window)}. ${watch}`;
}

const WHO_MAY = `Only the owner, or someone the owner gave the ${RIGHT_LABELS.tasks} right,`;
export const NO_RIGHT_TO_ANSWER = `${WHO_MAY} can answer or bring errors back.`;

// ------------------------------------------------------------------------------ set aside ---

export const PILE_INTRO =
  "Real errors we keep but don't count as your site's problems. They are never deleted and never " +
  'notify you. Bring any of them back and it returns to the lists above.';
export const PILE_EMPTY = 'Nothing was marked not a problem in this period.';
export const BRING_BACK = 'Bring it back';
export const BRING_BACK_AS = 'Whose code is it?';

/** The pile's groups, in order (§4.1, §9.3). The first three are the classifier's; the last two are the
 *  owner's. `count` names the group's key in the payload's `setAsideReasons` (apps/web/errors-sql.mjs).
 *  Convertlyft's own code cannot be moved — every answer it would offer is wrong — so it says so. */
export const PILE_REASONS = [
  { key: 'ours', count: 'ours', label: "Convertlyft's own code", why: "Ours to fix, not yours. You can't move these, and they never count against your site." },
  { key: 'browser', count: 'browser', label: BROWSER_LANE, why: "Thrown by a visitor's browser, an extension or an in-app browser, not by your site." },
  { key: 'network', count: 'network', label: 'Network', why: 'The visitor left, lost signal, or a request was cut off before it finished.' },
  { key: 'by_rule', count: 'byRule', label: 'By your rule', why: 'Caught by a rule you made.' },
  { key: 'by_you', count: 'byYou', label: 'Marked by you', why: 'You marked these not a problem yourself.' },
];

/** An old browser's share of visits (§4.1). Both numbers come from the payload; without the second, only the first is said. */
export function visitShare(sessions, visits) {
  if (Number.isInteger(visits) && visits > 0) return `Seen in ${full(sessions)} of ${full(visits)} visits in this period.`;
  return `Seen in ${full(sessions)} ${sessions === 1 ? 'visit' : 'visits'} in this period.`;
}

// --------------------------------------------------------------- what an action just did ---

// An answer moves an error into a lane (error-lane.ts): its own code is Yours to fix, an app's or the platform's
// is Tell the app maker. The toast names the lane it now sits in; the row repeats the answer.
const LANE_OF_OWNER = { yours: LANE_TITLES.yours, apps: LANE_TITLES.appMaker, platform: LANE_TITLES.appMaker };
const laneName = (owner) => LANE_OF_OWNER[owner] ?? LANE_TITLES.cantSee;
export const movedTo = (owner) => `Moved to ${laneName(owner)}.`;
export const broughtBackTo = (owner) => `Brought back to ${laneName(owner)}.`;
const SAID = { yours: 'yours', apps: "an app's", platform: "the platform's" };
export const answeredLine = (owner) => `You said it's ${SAID[owner]}.`;

/** What a failed write says. Never a status code; the route's own sentence when it wrote one for a person. */
export function failureOf(res, landed = []) {
  if (res?.status === 200) return null;
  // A bring-back for a classifier set-aside is two writes (SetAsidePile.jsx). When the answer landed and
  // the bring-back did not, "nothing was changed" would be false: say what was saved, and what was not.
  if (landed.includes('/connect/errors/answer')) {
    const why = res?.status === 404 && typeof res.body?.error === 'string' ? ` ${res.body.error}` : '';
    return `We saved whose code it is, but couldn't bring it back.${why} Press "${BRING_BACK}" again to finish.`;
  }
  if (!res || res.status === 0) {
    return 'We could not reach Convertlyft, so nothing was changed. Try again in a moment.';
  }
  if (res.status === 401) return 'You have been signed out, so nothing was changed. Sign in and try again.';
  if (res.status === 403) {
    return `${WHO_MAY} can change this. Nothing was changed.`;
  }
  if (res.status === 404 && typeof res.body?.error === 'string') return res.body.error;
  return 'That was not saved, and nothing was changed. Try again in a moment.';
}

// ------------------------------------------------------------------------------ own visits ---

export const OWN_VISITS_HEAD = 'Only seen in your own visits.';
export const OWN_VISITS_LIMIT =
  "These never count as your site's problems. A device you haven't marked counts as a visitor.";
export const OWN_VISITS_LINK = 'Mark a device as yours in Settings';

// ---------------------------------------------------------------------------- rollout note ---

const isCount = (v) => Number.isInteger(v) && v >= 0;
/** `by_owner` is a full tally: an owner with no rows has no key, which is a zero, not a missing number. */
const yoursOf = (counts) => {
  if (!counts?.by_owner || typeof counts.by_owner !== 'object') return null;
  const v = counts.by_owner.yours ?? 0;
  return isCount(v) ? v : null;
};
const modelCounts = (counts) => {
  const yours = yoursOf(counts);
  if (yours === null || !isCount(counts.set_aside) || !isCount(counts.unknown)) return null;
  return { yours, setAside: counts.set_aside, unknown: counts.unknown };
};

/**
 * The one-time note (Q11), built from the backfill run's own measured counts and nothing else. The
 * old room's headline is quoted only when the run recorded one (`before.old_headline`, a
 * workspace's first run); a later run's `before` is the model's own counts. No numbers, no note.
 */
export function rolloutNote(rollout, timezone) {
  const after = modelCounts(rollout?.after);
  const day = rollout?.ranAt ? instantDay(rollout.ranAt, timezone) : null;
  if (!after || !day) return null;
  // A run that ended with no issue in any lane sorted nothing, and a one-time note saying so spends
  // an owner's attention on zeros. Real counts, all zero, nothing to report.
  if (after.yours === 0 && after.unknown === 0 && after.setAside === 0) return null;
  // `by_owner.yours` is a raw tally of the owner column, so it can include an issue the owner has set
  // aside: it is said on its own, with that overlap named, never as one slice of a partition.
  const placed = (n) => `${n} ${n === 1 ? 'was' : 'were'} placed in your own code, including any you had marked not a problem yourself.`;
  const rest = (a) => `${a.unknown} could not be placed, and ${a.setAside} ${a.setAside === 1 ? 'is' : 'are'} not a problem.`;
  const old = rollout.before?.old_headline;
  if (isCount(old)) {
    return {
      lead: `By the old room's rule, ${old} open ${old === 1 ? 'issue' : 'issues'} counted as your own code.`,
      body: `On ${day} we re-sorted every error, calling one yours only when something proves it. ${placed(after.yours)} ${rest(after)}`,
    };
  }
  const before = modelCounts(rollout.before);
  const lead = `On ${day} we re-sorted your errors again.`;
  if (!before) return { lead, body: `${placed(after.yours)} ${rest(after)}` };
  return {
    lead,
    body:
      `Placed in your own code, including any you had marked not a problem yourself: ${before.yours} before, ${after.yours} after. ` +
      `Could not be placed: ${before.unknown} before, ${after.unknown} after. ` +
      `Not a problem: ${before.setAside} before, ${after.setAside} after.`,
  };
}

export const ROLLOUT_DISMISS = 'Dismiss';
