import * as React from 'react';
import { POLL_MS, shouldPoll, visitState } from './setup-visit';

/**
 * The Setup wizard's two reads of what reached us (app audit 2026-09-30):
 * /latest-page-views on load, then every ten seconds while no page view has
 * arrived in the last day and the tab is visible — it stops at the first hit
 * and never live-tails. /live (people today) is read when the first page view
 * shows, not on every tick.
 *
 * Each value is undefined until it answers, null when it failed, else the
 * payload. A failed re-read keeps the last answer on screen.
 */
export function useFirstVisit(ws) {
  const [pageViews, setPageViews] = React.useState(undefined);
  const [live, setLive] = React.useState(undefined);
  React.useEffect(() => {
    if (!ws) return undefined;
    let stopped = false;
    let last;
    setPageViews(undefined);
    setLive(undefined);
    const read = async (path) => {
      const res = await fetch(`${path}?ws=${ws}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      if (!body || body.error) throw new Error('no answer');
      return body;
    };
    const readLive = () => read('/live').then((b) => !stopped && setLive(b), () => !stopped && setLive(null));
    const pull = async () => {
      try {
        const body = await read('/latest-page-views');
        if (stopped) return;
        const first = (body.views?.length ?? 0) > 0 && !(last?.views?.length > 0);
        last = body;
        setPageViews(body);
        if (first) readLive();
      } catch {
        if (!stopped && last === undefined) setPageViews(null);
      }
    };
    pull();
    const timer = setInterval(() => {
      if (shouldPoll(visitState(last), document.visibilityState)) pull();
    }, POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [ws]);
  return { pageViews, live };
}
