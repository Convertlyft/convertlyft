import * as React from 'react';
import { connectCall } from './connect-call';
import { forgetProviderReads } from './useConnectRead';
import { useLiveJson } from './useLiveJson';
import { GITHUB_CONNECTOR } from '../../../../../packages/db/src/features';
import {
  WAIT_MAX_MS,
  WAIT_STEP_MS,
  linkedRows,
  recheckDelay,
  serviceDown,
  shouldPoll,
  waitSettled,
} from './connectionsPage';

// Connections' reads (app audit 2026-09-30). Replaces the two endless 5-second
// pollers (GoogleChannelCards' /connect/channels and useGithubStatus), which made
// 26 calls a minute per open tab, background tabs included — and every
// /connect/channels call reconciles and rewrites production rows.
//
// NOW: one round on arrival and one when the tab comes back into view. A 5-second
// poll runs only between a Connect press and the row changing, for at most three
// minutes, never while the tab is hidden or a round is still out. While the
// service is down a quiet /connect/health check backs off from 30 s.
//
// THE LIVE ROW WINS OVER THE CACHED ONE (OBS-38(b)): GET /connect/github/status
// and GET /connect/channels are uncached reads on the connect service;
// /connections is a 30-second cache on the data server, read once, and fills
// only what they do not return (connectionsPage.linkedRows).

const FOCUS_GAP_MS = 2_000;

// C26: each site's last settled live answer, kept for this page's life (a sign-out reloads the page). A revisit
// starts from it and reads again behind it, so Channels paints its rows instead of "Loading…" every visit.
// The live read still wins: the first answer after the mount replaces it.
const NOT_READ = { channels: undefined, github: undefined, settled: false, down: false, partial: false };
const lastLive = new Map();

export function useConnections(ws) {
  const cachedRead = useLiveJson(ws ? `/connections?ws=${ws}` : null);
  const cachedData = cachedRead.data;
  const cached = Array.isArray(cachedData) ? cachedData : (cachedData?.connections ?? cachedData?.rows ?? null);

  // channels/github: undefined until a read of them has answered 200.
  const [live, setLive] = React.useState(() => lastLive.get(ws) ?? NOT_READ);
  const [waiting, setWaiting] = React.useState(null); // { provider, from, since }
  const [timedOut, setTimedOut] = React.useState(null); // provider
  const [arrived, setArrived] = React.useState(null); // provider whose row just appeared
  const inFlight = React.useRef(false);
  const lastStart = React.useRef(0);
  const current = React.useRef(ws);
  current.current = ws;

  const read = React.useCallback(async () => {
    if (!ws || inFlight.current) return;
    inFlight.current = true;
    lastStart.current = Date.now();
    const [ch, gh] = await Promise.all([
      connectCall(`/connect/channels?ws=${ws}`),
      // The GitHub connector is switched off (features.ts): no read, answered as "no row".
      GITHUB_CONNECTOR ? connectCall(`/connect/github/status?ws=${ws}`) : { status: 200, body: { row: null } },
    ]);
    inFlight.current = false;
    if (current.current !== ws) return;
    const down = serviceDown([ch, gh]);
    const chOk = ch.status === 200 && Array.isArray(ch.body?.rows);
    const ghOk = gh.status === 200 && gh.body && 'row' in gh.body;
    setLive((prev) => {
      const next = {
        // Down: the rows come from /connections only. A single failed read keeps
        // its last good answer rather than blanking the rows it painted.
        channels: down ? undefined : chOk ? ch.body.rows : prev.channels,
        github: down ? undefined : ghOk ? gh.body.row : prev.github,
        settled: true,
        down,
        partial: !down && (!chOk || !ghOk),
      };
      // Only a full answer is kept for the next visit: a down or partial one is read again from scratch.
      if (!next.down && !next.partial) lastLive.set(ws, next);
      return next;
    });
  }, [ws]);

  // Arrival, and a new site.
  React.useEffect(() => {
    setLive(lastLive.get(ws) ?? NOT_READ);
    setWaiting(null);
    setTimedOut(null);
    setArrived(null);
    read();
  }, [read]);

  // Back into view: one round (the person may have finished in the other tab).
  React.useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastStart.current > FOCUS_GAP_MS) read();
    };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [read]);

  // Between a Connect press and the row changing: every 5 s, at most 3 minutes.
  React.useEffect(() => {
    if (!waiting) return undefined;
    const id = setInterval(() => {
      const now = Date.now();
      if (now - waiting.since > WAIT_MAX_MS) {
        setTimedOut(waiting.provider);
        setWaiting(null);
        return;
      }
      if (shouldPoll({ waitingSince: waiting.since, now, hidden: document.visibilityState === 'hidden', inFlight: inFlight.current })) {
        read();
      }
    }, WAIT_STEP_MS);
    return () => clearInterval(id);
  }, [waiting, read]);

  // While the service is down: a quiet health check, backing off, that clears the alert when it answers.
  React.useEffect(() => {
    if (!live.down) return undefined;
    let attempt = 0;
    let timer = null;
    let stopped = false;
    const schedule = () => {
      timer = setTimeout(async () => {
        if (stopped) return;
        if (document.visibilityState !== 'hidden') {
          const res = await connectCall('/connect/health');
          if (stopped) return;
          if (res.status === 200) {
            read();
            return;
          }
        }
        attempt += 1;
        schedule();
      }, recheckDelay(attempt));
    };
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [live.down, read]);

  const rows = React.useMemo(
    () => linkedRows({ channels: live.channels, github: live.github, cached }),
    [live.channels, live.github, cached],
  );

  // The wait ends when the row changes: it is outlined as it lands in Linked.
  React.useEffect(() => {
    if (waiting && waitSettled(waiting, rows)) {
      forgetProviderReads(waiting.provider); // L11: a kept "not connected" is no longer true
      setArrived(waiting.provider);
      setWaiting(null);
    }
  }, [waiting, rows]);

  const startWaiting = React.useCallback((provider, from = 'add') => {
    setTimedOut(null);
    setWaiting({ provider, from, since: Date.now() });
  }, []);
  const stopWaiting = React.useCallback(() => setWaiting(null), []);
  const markDown = React.useCallback(() => setLive((prev) => ({ ...prev, channels: undefined, github: undefined, down: true })), []);
  const retry = React.useCallback(() => {
    cachedRead.retry();
    read();
  }, [cachedRead, read]);

  const cachedSettled = cachedData !== null || cachedRead.error;
  return {
    rows,
    // The GitHub row the lane is decided from (native App vs Pipedream), live first.
    githubRow: live.github !== undefined ? live.github : (cached?.find((r) => r.provider === 'github') ?? null),
    loading: !live.settled || !cachedSettled,
    // Nothing answered at all: the page cannot say what is linked, so it says that instead.
    unknown: live.settled && cachedSettled && live.channels === undefined && live.github === undefined && !cached,
    down: live.down,
    partial: live.partial || (Boolean(cachedRead.error) && !live.down),
    waiting,
    timedOut,
    arrived,
    read,
    retry,
    startWaiting,
    stopWaiting,
    markDown,
  };
}
