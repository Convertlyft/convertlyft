// One error's page, redesigned (app audit 2026-09-30, 03-fix/error-detail/brief.json; spec §9.2, §10, §11,
// §4.3, §4.4). What the page decides and says that it did not before — the culprit under the title, the
// main action and who its message is for, the rail's three blocks in the workspace's own days and zone,
// the owner's correction, a failure in the words for its cause, plain names for browsers, the timeline in
// time order — as pure functions apps/web/tests/error-detail-redesign.test.ts pins. errorsDetailCopy.js
// keeps the words the page already had; it sits at its line limit, so the new ones live here.
//
// NO NUMBER IS MADE HERE. Every figure is GET /connect/errors/issue's; an age is an instant against the
// clock the caller passes.

import { LANES, UNKNOWN_QUESTION, full, peopleLine } from './errorsCopy';
import { COPY_PRIMARY, NO_RIGHT_TO_OPEN, activityLine, visitsLine, windowLine } from './errorsDetailCopy';
import { ageWords, copyRenderingKey, shortDay, spanWords } from './errorsList';

export { ageWords };

const DAY = 86_400_000;
/** The lifecycle's own 7 days (TRANSITION_AFTER_DAYS): a quiet error says how long it has been quiet. */
const QUIET_AFTER_DAYS = 7;

// ------------------------------------------------------------------------------------- the title ---

/**
 * Line 2 of the header: where it breaks, "<function> in <file>". The stored culprit `fn (file)` first;
 * otherwise, for an exception, the top frame — its original name and file where a map resolved them. A
 * file or a request has none: its title is already the address.
 */
export function culpritLine(issue, latestEvent) {
  if (issue?.kind !== 'exception') return null;
  const m = /^(.*?) \(([^()]+)\)$/.exec(String(issue.culprit ?? '').trim());
  if (m) return `${m[1]} in ${m[2]}`;
  if (issue.culprit) return String(issue.culprit);
  const top = latestEvent?.frames?.[0];
  if (!top) return null;
  const fn = top.orig?.name ?? top.fn;
  const file = top.orig?.source ?? top.file;
  if (!file) return null;
  return fn ? `${fn} in ${file}` : file;
}

// ------------------------------------------------------------------------------- the main action ---

/**
 * CVL-388 S20: the owner the page says. With no stack and no answer from the owner, a rule's or an estimate's
 * placement is not believed (error-lane.ts, the Can't see lane), so the page says we don't know yet and sends
 * nobody to an app maker's or the platform's support on a guess.
 */
// A person's answer is believed with no stack: the site owner's own, or our team's grade (CVL-779 item 2, 'judged').
const personSaid = (issue) => issue?.ownerSource === 'owner' || issue?.ownerSource === 'judged';
export const shownOwner = (issue) => (issue?.lane === 'cantSee' && !personSaid(issue) ? 'unknown' : issue?.owner);

const COPY_FOR = {
  platform: 'Copy a message for their support',
  apps: 'Copy a message for whoever makes it',
};
/**
 * The one main action (§10): copy the write-up the copy door names first; where copying is the only door,
 * the label names who the message is for and it copies the message written for them (§11). A 5xx gets a
 * plain button, its door holding one rendering. A set-aside error's action is bringing it back.
 */
export function mainActionOf(detail) {
  if (detail?.action === 'bring_back') return { kind: 'bring_back' };
  const doors = detail?.doors ?? [];
  const copy = doors.find((d) => d.door === 'copy');
  const rendering = copyRenderingKey(detail);
  if (!copy || !rendering) return null;
  let label = COPY_PRIMARY;
  if (doors.length === 1) {
    if (detail.note) label = 'Copy a message for whoever runs your server';
    else label = COPY_FOR[shownOwner(detail.issue)] ?? 'Copy a message about it';
  }
  return { kind: 'copy', label, rendering, chevron: copy.renderings.length > 1 };
}

const COPY_ONLY = {
  apps: "This is in an app or plugin you added, so your own code can't change it. Copy the message above and send it to whoever makes it.",
  platform: "This is in the platform your site runs on, so your own code can't change it. Copy the message above and send it to their support.",
  unknown: "We don't know whose code this is yet, so we don't point an AI at it. Answer under Whose code, or copy the message above.",
  yoursNoSpot: "We can't see where in your code this happens, so we don't point an AI at it. Copy the message above for whoever builds your site.",
};
/** Why an issue gets the copy door alone (error-doors.ts: apps, platform, unknown) — and the model's guess says so. */
export function copyOnlyWhy(issue) {
  const owner = shownOwner(issue);
  const s = COPY_ONLY[owner === 'yours' && issue.howSure === 'cant_see' ? 'yoursNoSpot' : owner];
  if (!s) return null;
  return issue.ownerSource === 'estimate' && owner !== 'unknown' ? `If our estimate is right, ${s.charAt(0).toLowerCase()}${s.slice(1)}` : s;
}

export const MORE_WAYS_TITLE = 'More ways to get it fixed';
export const MORE_WAYS_CAPTION = 'The same write-up, handed over another way.';
export const SET_ASIDE_NOTE = "Not a problem: it doesn't count and never notifies you. Bring it back if you want it fixed.";
/** The merge dialog's limit: the route reads the 200 most recently seen (packages/db error-triage.ts SIMILAR_LOOKS_AT). */
export const MERGE_LIMIT = 'We look among the 200 most recently seen open errors of this kind.';

// ------------------------------------------------------------------------------------- the rail ---

const zoneDays = (tz) => {
  const z = String(tz || 'UTC');
  return z === 'UTC' || z === 'Etc/UTC' ? 'UTC days' : `${z.split('/').pop().replace(/_/g, ' ')} days`;
};
/* [removed when published: a note that named a real site or a private business detail] */
export function countsWindow(counts) {
  if (!counts?.fromDay || !counts?.toDay) return windowLine(counts);
  return `${spanWords({ from: counts.fromDay, to: counts.toDay })}, ${zoneDays(counts.timezone)}`;
}
export const HOW_OFTEN = 'How often';
export const SEEN = 'Seen';
export const reachLine = (counts) => `${visitsLine(counts?.sessions ?? 0)} · ${peopleLine(counts?.people ?? 0)}`;

/** "Oct 4, 15:41" — an instant in the workspace's zone (UTC if the zone is not one we know). */
export function instantIn(iso, timezone, refYear = null) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const parts = (tz) => new Intl.DateTimeFormat('en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz,
  }).formatToParts(at);
  let p;
  try {
    p = parts(timezone || 'UTC');
  } catch {
    p = parts('UTC');
  }
  const v = (type) => p.find((x) => x.type === type)?.value ?? '';
  const year = refYear && Number(v('year')) !== Number(refYear) ? `, ${v('year')}` : '';
  return `${v('month')} ${v('day')}${year}, ${v('hour')}:${v('minute')}`;
}


/** A browser by its name: "Chrome 117"; an app's built-in browser as what it is. */
export function browserWord(browser) {
  if (!browser) return null;
  const s = String(browser).trim();
  const inApp = /^(ios|android)_webview\b/i.exec(s);
  if (inApp) return `In-app browser (${inApp[1].toLowerCase() === 'ios' ? 'iOS' : 'Android'})`;
  return s.replace(/_/g, ' ').replace(/\b([a-z])/g, (c) => c.toUpperCase());
}

/**
 * The Seen block: how long it has been quiet (from 7 days), the last time with its age, the first time,
 * and the latest one's page and browser. One instant for both reads "First and last".
 */
export function seenLines(issue, latestEvent, timezone, nowMs) {
  const year = new Date(nowMs).getUTCFullYear();
  const lastMs = Date.parse(issue?.lastSeen);
  const quietDays = Number.isFinite(lastMs) ? Math.floor((nowMs - lastMs) / DAY) : 0;
  const quiet = quietDays >= QUIET_AFTER_DAYS ? `Not seen for ${full(quietDays)} days` : null;
  const last = instantIn(issue?.lastSeen, timezone, year);
  const age = quiet ? '' : ` · ${ageWords(issue?.lastSeen, nowMs)}`;
  const once = issue?.firstSeen && instantIn(issue.firstSeen, timezone, year) === last;
  const page = latestEvent?.page;
  const browser = browserWord(latestEvent?.browser);
  let latest = null;
  if (page) latest = `Latest on ${page}${browser ? `, ${browser}` : ''}`;
  else if (browser) latest = `Latest in ${browser}`;
  return {
    quiet,
    last: once ? `First and last ${last}${age}` : `Last ${last}${age}`,
    first: once ? null : `First ${instantIn(issue?.firstSeen, timezone, year)}`,
    latest,
  };
}
export const SEEN_NOTE = (timezone) => `${zoneDays(timezone).replace(/ days$/, ' time')}. Page and browser are the latest one's.`;

// ------------------------------------------------------------------------ whose code, and saying so ---

export const ESTIMATE_WHY = "Our rules couldn't place it, so this is our estimate. It can be wrong.";
export const WHOSE_ASK = 'Whose code is it?';
export const stackPointsAt = (file) => `The stack points at ${file}.`;
/** The rail's first heading. A failing server is not code, so it says who can fix it. */
export const whoseHeading = (issue) => (issue?.ownerReason === 'site_5xx' ? 'Who can fix it' : 'Whose code');

/**
 * The owner's correction, where we say whose code it is (§4.4: "the owner can move it back"; §4.6, §4.3).
 * A rule's placement offers it behind a link; the owner's own answer offers to change it; the model's estimate
 * and an unplaced error show the three answers open. A failing server is always the owner's (Q14) and a
 * set-aside error is brought back instead, so neither takes one here.
 */
export function ownerCorrection(issue) {
  if (!issue || issue.setAside || issue.ownerReason === 'site_5xx') return null;
  // CVL-388 S20: no stack, so a rule's or an estimate's placement is not believed (error-lane.ts): ask, as the list does.
  if (issue.lane === 'cantSee' && !personSaid(issue)) {
    return { open: true, current: null, question: UNKNOWN_QUESTION };
  }
  if (issue.ownerSource === 'estimate') return { open: true, current: issue.owner, why: ESTIMATE_WHY };
  if (issue.owner === 'unknown') return { open: true, current: null, question: UNKNOWN_QUESTION };
  if (!LANES[issue.owner]) return null;
  return { open: false, link: issue.ownerSource === 'owner' ? 'Change your answer' : 'Not yours? Say whose code it is' };
}

// ------------------------------------------------------------------------------- loading, failing ---

export const LOADING_LABEL = "Loading this error's page";
export const SEE_ALL_ERRORS = 'See all errors';
export const SIGN_IN = 'Sign in';
export const TRY_AGAIN = 'Try again';
/** A failed read of the page, in the words for its cause (voice law: a 404 never "clears by itself"). */
export function detailFailure(status, site) {
  if (status === 404) {
    return {
      title: `We can't find this error on ${site || 'this site'}`,
      body: 'The link may be for another of your sites, or it was copied wrong.',
      action: 'all',
    };
  }
  if (status === 401) return { body: "You've been signed out. Sign in again to see this error.", action: 'sign_in' };
  if (status === 403) return { body: NO_RIGHT_TO_OPEN };
  return {
    body: "We can't reach your live data right now. Nothing is lost and nothing you did caused it — this usually clears by itself.",
    action: 'retry',
  };
}

// ------------------------------------------------------------------------------------ the timeline ---

/**
 * The timeline rows: changes to the error only, in time order with first seen first (§9.2; change 15). A
 * row with nothing to tell the owner is left out; an accepted model call is marked an estimate. Last seen
 * lives in the rail's Seen block, not here.
 */
export function activityRows(activity, issue) {
  // CVL-388 S20 (QA-065): a placement the page does not believe (shownOwner) is not repeated as history either.
  const guessed = shownOwner(issue) === 'unknown' && issue?.owner !== 'unknown';
  const firstSeen = (r) => r.kind === 'state' && r.from == null;
  return [...(activity ?? [])]
    .map((row, i) => ({ row, i }))
    .sort((a, b) => (Number(firstSeen(b.row)) - Number(firstSeen(a.row)))
      || (Date.parse(a.row.at) - Date.parse(b.row.at)) || (a.i - b.i))
    .map(({ row, i }) => ({
      key: `a-${i}`,
      at: row.at,
      text: guessed && firstSeen(row) && row.detail?.reason !== 'site_5xx' ? "First seen — we can't see where it came from" : activityLine(row),
      estimate: row.kind === 'owner_estimate' && row.detail?.outcome === 'accepted',
    }))
    .filter((r) => r.text);
}

// --------------------------------------------------------------------------------------- the chart ---

/** A chart day on its axis: "Aug 8". */
export const chartDay = (d) => shortDay(d.toISOString().slice(0, 10), d.getUTCFullYear());
/* [removed when published: a note that named a real site or a private business detail] */
export const pointValue = (kind, n) => {
  if (n == null) return '';
  if (kind === 'exception') return n === 1 ? '1 time' : `${full(n)} times`;
  return n === 1 ? '1 page load' : `${full(n)} page loads`;
};
