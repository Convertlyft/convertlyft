// "WHAT THEY DID" ON AI APPS (CVL-910, owner 14 Nov) — the decisions, pure: no fetch, no JSX.
//
// GET /api/tokens/activity answers the newest things this site's connected AI apps asked Convertlyft for:
// { days, limit, calls: [{ at, app, what, mark }] }. `what` is the tool's own title, put into words by the
// server; a raw tool name never reaches this file. `mark` is null, 'refused' or 'failed'.

import { AI_DID as W } from '../../../../../packages/db/src/owner-words';
import { shortDate, stamp } from './developer-tokens';
import { siteClock } from './reportZone';

/**
 * What the answer means. 503 is a server that cannot read the list yet (its database has no function for it): the
 * section is not shown. Anything else that is not a list FAILED, and is said so: an empty list would read as
 * "your AI apps did nothing".
 */
export function activityRead(res) {
  if (res && res.status === 200 && Array.isArray(res.body?.calls)) {
    return { state: 'ready', calls: res.body.calls, days: res.body.days, limit: res.body.limit };
  }
  if (res && res.status === 503) return { state: 'hidden' };
  return { state: 'failed' };
}

/** "Claude Code (my-laptop)" → "Claude Code": the name on the app's card (connect-your-ai.js groupApps). */
export const shortApp = (app) => String(app ?? '').replace(/(\s*\([^)]*\))+$/, '').trim() || String(app ?? '');

const MARKS = { refused: W.refused, failed: W.didNotFinish };

/** One line per call: the app, the words, "Nov 14, 10:41" on the site's clock (TZ-1), and the mark in owner words. */
export function activityLines(read) {
  return (read?.calls ?? []).map((c, i) => ({
    key: `${c.at}-${i}`,
    at: c.at,
    app: shortApp(c.app),
    what: c.what ?? W.noWords,
    when: `${shortDate(c.at).replace(/, \d{4}$/, '')}, ${siteClock(c.at)}`,
    title: stamp(c.at),
    mark: MARKS[c.mark] ?? null,
  }));
}

/** The line under the heading, with the list's real limit and days. */
export const aboutLine = (read) => W.about.replace('{limit}', String(read.limit)).replace('{days}', String(read.days));

/** Nothing listed: said with the days the list covers, so an app last used before them is no surprise. */
export const emptyLine = (read) => W.empty.replace('{days}', String(read.days));
