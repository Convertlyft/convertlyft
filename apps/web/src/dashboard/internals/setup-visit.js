// The setup wizard's "First visit" and the status bar under Add the tag (app
// audit 2026-09-30, 01-first-day/setup) — pure, no fetch, no JSX, pinned by
// apps/web/tests/setup-visit.test.ts.
//
// REAL PAGE VIEWS PROVE THE INSTALL, NOT THE CHECK. Everything here is read off
// /latest-page-views (event key 'pageview' only — a crawler's report is not a
// person) and /live (people today). The homepage check is a diagnostic line
// under that proof and never the verdict; zero stored rows is its pass, as the
// server means it (connect-server install-routes.ts).
//
// NOT YET IS NEUTRAL. Waiting is grey with a spinner: a site with no visit on
// its first day has broken nothing. Amber is a day with no page view, a refused
// check or a failed read; red is only a check that found the tag missing or
// broken (voice.md: green = win, amber = warn, red = broken).

import {
  INSTALL_BOTS_ONLY,
  INSTALL_BOTS_ONLY_DETAIL,
  INSTALL_KEY_STEP_UNREAD,
  INSTALL_SENDING,
  INSTALL_SILENT,
  INSTALL_WRONG_KEY,
  INSTALL_WRONG_KEY_DETAIL,
  installLine,
} from '../../../../../packages/db/src/install-copy';
import { INSTALL_FAULT_COPY, faultCopy } from './install-logic';
import { fmtCompact, fmtFull } from './install-page';
import { keyUnread, tagSeen, wrongKey } from './wizard-logic';
import { eventLine } from './first-data';
import { zoneIso } from './reportZone';

/** Re-read every ten seconds while waiting — the route's own cache. */
export const POLL_MS = 10_000;

// The wizard's live switch (/install-live) counts any visitor, the owner's own included (2026-10-15).
export const OWN_VISIT = 'Your own visit counts for this check: open your site and it shows here within seconds.';

/** CVL-500 A: the homepage's tag carries another site's key — the one thing to do, said as Home and Install say it. */
export const WRONG_KEY_LINE = installLine(INSTALL_WRONG_KEY, INSTALL_WRONG_KEY_DETAIL);

/** The one sentence for a site whose every visit so far was a bot — Install says the same. */
const BOTS_LINE = installLine(INSTALL_BOTS_ONLY, INSTALL_BOTS_ONLY_DETAIL);

/**
 * loading · unread · waiting · bot_filtered_only · sending · silent — from the
 * page-view read alone. bot_filtered_only is the route's `bots`: the tag ran,
 * and every visit so far was set aside as a bot (fix batch 2026-10-10).
 */
export function visitState(pageViews) {
  if (pageViews === undefined) return 'loading';
  if (pageViews === null || typeof pageViews !== 'object') return 'unread';
  if (!pageViews.views?.length) return pageViews.bots === true ? 'bot_filtered_only' : 'waiting';
  return pageViews.fresh ? 'sending' : 'silent';
}

/** Re-read while no page view arrived in the last day and somebody can see it; stop at the first hit. */
export const shouldPoll = (state, visibility) => state !== 'sending' && visibility !== 'hidden';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-09-29" → "Sep 29", read as written so no timezone moves it a day. */
const dayLabel = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;

/**
 * One page-view time (the site's wall clock, as the route sends it) in the words
 * the place needs: "today at 21:05" · cell "Today 21:05:00" · sub "Latest today 21:05".
 */
export function whenText(view, today, style = 'sentence') {
  const isToday = view.d === today;
  const hm = view.t.slice(0, 5);
  if (style === 'cell') return `${isToday ? 'Today' : dayLabel(view.d)} ${view.t}`;
  if (style === 'sub') return `Latest ${isToday ? 'today' : dayLabel(view.d)} ${hm}`;
  return isToday ? `today at ${hm}` : `on ${dayLabel(view.d)} at ${hm}`;
}

/** /live's people today: compact, with the full figure for hover. Null until it answers with a number. */
export function peopleToday(live) {
  const n = live?.visitors;
  if (typeof n !== 'number') return null;
  if (n === 0) return { text: 'nobody has visited today' };
  return { figure: fmtCompact(n), full: fmtFull(n), rest: n === 1 ? 'person has visited today' : 'people have visited today' };
}

const SILENT_REC = INSTALL_FAULT_COPY.silent_for_a_day.recommendation;

/** The proof's sentence, around the people clause the page puts between them. */
export function proofLine(pageViews) {
  const lead = `The latest page view was ${whenText(pageViews.views[0], pageViews.today)}`;
  return { lead, tail: pageViews.fresh ? '' : ` ${SILENT_REC}` };
}

/** Waiting: "nothing has arrived" only when nothing has — a crawler's report is something. */
export function waitingLine(pageViews) {
  if (pageViews?.bots === true) return BOTS_LINE;
  return pageViews?.ever
    ? 'No page view from your site has reached us in the last 35 days. This step ticks by itself when the next one arrives.'
    : 'Nothing has arrived from your site yet. That is expected until the tag is on your site. This step ticks by itself when the first page view arrives.';
}

export const UNREAD =
  'We could not read the page views just now, so we cannot say whether the tag is sending. We look again in a few seconds.';

/**
 * The bar pinned to the bottom of Add the tag: what we see right now, changing
 * in place. action: 'see' (open First visit) · 'check' (the homepage check) ·
 * 'open' (the site, in a new tab — offered only beside the sentence that says
 * the owner's own visit may not count) · 'copy' (this site's line, when the
 * homepage's tag carries another site's key: CVL-500 A, `wrong`).
 */
export function statusBar(pageViews, host, first = /** @type {{ state: string, events: any[] } | null} */ (null), wrong = false) {
  const state = visitState(pageViews);
  if (state === 'loading') return { tone: 'loading' };
  if (state === 'unread') return { tone: 'wait', text: UNREAD };
  if (state === 'sending' || state === 'silent') {
    const when = whenText(pageViews.views[0], pageViews.today);
    return state === 'sending'
      ? { tone: 'win', text: `${INSTALL_SENDING} The latest page view was ${when}.`, action: 'see' }
      : { tone: 'warn', text: `${INSTALL_SILENT} The latest page view was ${when}.`, action: 'check' };
  }
  // The live switch saw an event before any page view reached the wizard's 10-second read.
  if (first?.state === 'live' && first.events?.length) return { tone: 'win', text: `Tag is live. ${eventLine(first.events[0])}`, action: 'see' };
  if (state === 'bot_filtered_only') return host ? { tone: 'wait', text: BOTS_LINE, action: 'open' } : { tone: 'wait', text: BOTS_LINE };
  // CVL-500 A: no "open your site and it shows within seconds" — a visit through that tag never reaches this site.
  if (wrong) return { tone: 'warn', text: WRONG_KEY_LINE, action: 'copy' };
  if (!host) return { tone: 'wait', text: 'Waiting for the first page view. It shows here by itself.' };
  return {
    tone: 'wait',
    text: `Waiting for the first page view from ${host}. It shows here by itself when someone visits.`,
    caption: OWN_VISIT,
    action: 'open',
  };
}

/** The host of a saved address, or null — never a guess. */
export function hostOf(siteUrl) {
  if (typeof siteUrl !== 'string' || siteUrl.trim() === '') return null;
  try {
    return new URL(siteUrl).host || null;
  } catch {
    return null;
  }
}

/** One real fact under each step. `warn` (amber) only for a day with no page view. */
export function stepSubs({ siteUrl, detect, pageViews, live = false }) {
  const host = hostOf(siteUrl);
  let tag = 'Not read yet';
  if (!host) tag = 'After your address';
  else if (tagSeen(detect)) tag = 'On your homepage';
  else if (wrongKey(detect)) tag = 'Another site’s key on your homepage';
  // What reached us proves the tag wherever it sits (stepsDone, wizard-logic.js).
  else if (live || pageViews?.views?.length) tag = 'Sending from your site';
  else if (keyUnread(detect)) tag = INSTALL_KEY_STEP_UNREAD;
  else if (detect?.report) tag = 'Not on your homepage yet';
  const state = visitState(pageViews);
  const visit = {
    loading: { text: null },
    unread: { text: 'Not read yet' },
    waiting: { text: 'Waiting' },
    bot_filtered_only: { text: 'Only bots so far' },
    silent: { text: 'None in the last day', warn: true },
  }[state] ?? { text: state === 'sending' ? whenText(pageViews.views[0], pageViews.today, 'sub') : null };
  // The live switch (/install-live, 2 s) is ahead of the page-view read (10 s): not "Waiting" under "Tag is live".
  if (live && (state === 'waiting' || state === 'bot_filtered_only')) return [{ text: host ?? 'No address yet' }, { text: tag }, { text: 'Arriving now' }];
  return [{ text: host ?? 'No address yet' }, { text: tag }, visit];
}

/* ------------------------------------------------------------------------- *
 * The homepage check — one line inside the proof block
 * ------------------------------------------------------------------------- */

export const CHECK_REFUSED =
  'The check did not run. Only the owner, or someone the owner has allowed to manage connections, can run it.';

// On First visit there are no ways "below", so tag_absent keeps only the
// sentence that applies here.
const TAG_ABSENT_AGAIN = INSTALL_FAULT_COPY.tag_absent.recommendation.replace(/^Use one of the three ways below\. /, '');

/** checked_at is UTC; the page speaks the site's wall time, like the page views. */
const dubai = (iso) => {
  const s = zoneIso(Date.parse(iso));
  return { d: s.slice(0, 10), hm: s.slice(11, 16) };
};

/**
 * What a pressed check proved — or its fault, or why it did not run. Null before one ran.
 * @param {{ check?: any, refused?: boolean, failed?: boolean, today: any }} input
 */
export function checkLine({ check = null, refused = false, failed = false, today }) {
  if (refused) return { severity: 'warn', text: CHECK_REFUSED };
  if (failed) {
    const copy = faultCopy(null);
    return { severity: 'warn', text: `${copy.message} ${copy.recommendation}` };
  }
  if (!check) return null;
  if (check.fault) {
    const copy = faultCopy(check.fault);
    if (check.fault === 'tag_absent') return { chip: 'Not found', severity: 'broken', text: `${copy.message} ${TAG_ABSENT_AGAIN}` };
    return { chip: copy.severity === 'broken' ? 'Broken' : 'Needs a look', severity: copy.severity, text: `${copy.message} ${copy.recommendation}` };
  }
  const { d, hm } = dubai(check.checked_at);
  const when = d === today ? `today at ${hm}` : `on ${dayLabel(d)} at ${hm}`;
  const where = check.report?.finalUrl || check.report?.url;
  const ours = tagSeen(check);
  const accepted = check.probe?.accepted === true;
  let text = `Homepage check, ${when}: ${ours ? `your tag is on ${where} with your key` : `we read ${where}`}`;
  text += accepted ? ', and the place it sends to accepted a test.' : '.';
  // Zero stored rows is the pass: the server drops the test on purpose.
  if (accepted && check.verification_rows_stored === 0) text += ' The test was not counted as a visit.';
  return { ...(ours ? { chip: 'Found' } : {}), severity: 'win', text };
}

/* ------------------------------------------------------------------------- *
 * A refused or failed read
 * ------------------------------------------------------------------------- */

/** The tag read's failure as one amber sentence; null when it answered. Never "no address". */
export function readFailure(status) {
  if (status === null || status === undefined || status === 200) return null;
  if (status === 401) return 'You are signed out. Sign in again to carry on.';
  if (status === 403) return 'Your account is not a member of this workspace, so we cannot show its setup.';
  return 'We could not reach Convertlyft just now, so we cannot read your site or check the tag. Nothing you saved is affected.';
}
