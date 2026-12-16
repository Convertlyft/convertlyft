// /summary for the workspace and range on screen, and the two calendars. Lifted
// out of Dashboard.jsx, which polish-guard holds under 500 lines.
//
// HOME'S READ, NOT THE FRAME'S (app audit 2026-09-30, shell-scale). /summary is
// asked for only while a room that renders Home is on screen (frame.js
// readsSummary). It used to leave on every page, because the frame read the
// site's name and first day off it; both come from the roster now. A read that
// has answered is kept for its (workspace, range, attempt), so going to another
// room and back does not ask again — as before, when nothing re-asked on a page
// change.
//
// THE RANGE IS ASKED FOR, NOT SLICED (2026-10-04). /summary reads only the range
// on screen and the same length before it (apps/web/summary-sql.mjs), so a change
// of range is a new read. `summaryQuery` (calendar.js) turns the route into the
// query; '' is the server's default, the last 60 days.
//
// TWO CALENDARS. `cal` starts at the site's first day (`firstDay`, from the
// roster) and drives the range menu and every room. `homeCal` starts where
// Home's daily arrays start (`dataStart`) and ends where the window /summary
// read ends, because that is exactly how long those arrays are.

import * as React from 'react';
import { calendarOf, shapeSummary, summaryQuery, todayIso } from './data/calendar';
import { readsSummary } from './frame';
import { freshnessFor, liveKey, liveQueryClient, readJson } from './liveCache';
import { tooSlowLine } from './homeFormat';

// The url Home reads; the shell's startup reads (dashboard/startup.js) build
// the same one, so a read started alongside the session check is found here.
export const summaryUrl = (ws, q) => `/summary?ws=${ws}${q ? `&${q}` : ''}`;

/**
 * What one /summary answer is to Home. CVL-582 S17c GATE 8: a range over an archived month answers {refused, line}, its
 * own state with its own sentence. CVL-863: a range too big to read in time ({refused: 'too_slow', from, to}, as every
 * room) is refused too, with the rooms' too-slow sentence (Home's TooSlowCard), not a failure. Any other refusal is a
 * read that did not answer: failed, with its Try again (review #2052).
 */
export function summaryRead(body) {
  if (body?.refused === 'archived') return { summary: null, status: 'refused', refusal: { line: String(body.line), months: body.months ?? [] } };
  if (body?.refused === 'too_slow') return { summary: null, status: 'refused', refusal: { line: tooSlowLine(body.from, body.to), months: [] } };
  if (body?.refused) return { summary: null, status: 'failed' };
  return { summary: shapeSummary(body), status: 'ok' };
}

export function useHomeSummary({ ws, authed, route, page, firstDay }) {
  // The last read, and the (workspace, range, attempt) it answered — so a switch
  // never shows another site's or another range's numbers while its own are on
  // the way.
  const [read, setRead] = React.useState({ key: null, summary: null, status: 'loading' });
  // "Try again" on Home's failed notice reads the same range again.
  const [attempt, setAttempt] = React.useState(0);
  const retry = React.useCallback(() => setAttempt((n) => n + 1), []);
  // The key the last read was started for; cleared when one is abandoned
  // before it answers, so coming back asks again.
  const started = React.useRef(null);

  const q = summaryQuery(route.rangeKey, {
    fromIso: route.fromIso,
    toIso: route.toIso,
    firstDay,
    today: todayIso(),
  });
  const key = `${ws}|${q}|${attempt}`;
  const wanted = readsSummary(page);

  // Gated on the session when the gate is on: traffic starts only once someone is in.
  React.useEffect(() => {
    if (!wanted || !authed || !ws || started.current === key) return undefined;
    started.current = key;
    let cancelled = false;
    let answered = false;
    setRead({ key, summary: null, status: 'loading' });
    (async () => {
      try {
        // Through the shared cache (C7): an answer the startup reads already
        // have is taken, an in-flight one is joined; otherwise one read, as before.
        const url = summaryUrl(ws, q);
        const body = await liveQueryClient.fetchQuery({ queryKey: liveKey(url), queryFn: ({ signal }) => readJson(url, signal), staleTime: freshnessFor(url) });
        // A refusal is its own state with its own sentence, never numbers ("ok" with empty tiles): summaryRead.
        if (!cancelled) setRead({ key, ...summaryRead(body) });
      } catch {
        if (!cancelled) setRead({ key, summary: null, status: 'failed' });
      } finally {
        answered = true;
      }
    })();
    return () => {
      cancelled = true;
      if (!answered) {
        started.current = null;
        // L14: Home's read for a range nobody shows any more stops, here and on the server.
        liveQueryClient.cancelQueries({ queryKey: liveKey(summaryUrl(ws, q)), exact: true });
      }
    };
  }, [wanted, authed, ws, q, key]);

  const current = read.key === key;
  const summary = current ? read.summary : null;
  const cal = React.useMemo(() => calendarOf(firstDay), [firstDay]);
  const homeCal = React.useMemo(
    () => (summary?.dataStart && summary?.window ? calendarOf(summary.dataStart, false, summary.window.to) : null),
    [summary],
  );
  return { summary, summaryStatus: current ? read.status : 'loading', summaryRefusal: current ? read.refusal ?? null : null, cal, homeCal, retry };
}
