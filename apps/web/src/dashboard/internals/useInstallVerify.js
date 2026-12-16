import * as React from 'react';
import { REREAD_MS, shouldReread } from './install-page';
import { installVerdict, withBots } from './install-verify';

/**
 * /install-verify for the Install page: read on load, then again every 10
 * seconds while nothing is arriving and the tab is visible, so "Events are
 * arriving" ticks itself when the first ones land (C10). The route keeps a
 * "nothing yet" for 5 seconds (server.mjs). Once the site is sending it stops:
 * the answer cannot get better. Its two reads go out together.
 *
 * `error` is true only when no answer has come back at all; a failed re-read
 * keeps the last answer on screen.
 *
 * C26: each site's last answer is kept for this page's life (a sign-out reloads it), so a revisit of the
 * Install page paints it at once and reads again behind it, instead of a skeleton every visit.
 */
const lastAnswer = new Map();

export function useInstallVerify(ws) {
  const [state, setState] = React.useState(() => ({ data: lastAnswer.get(ws) ?? null, error: false }));
  React.useEffect(() => {
    if (!ws) return undefined;
    let stopped = false;
    let last = lastAnswer.get(ws) ?? null;
    setState({ data: last, error: false });
    const pull = async () => {
      try {
        // The wizard's own page-view read says whether only bots have arrived
        // (bot_filtered_only). Best-effort: a failed read leaves the verdict as it was.
        const [res, views] = await Promise.all([
          fetch(`/install-verify?ws=${ws}`),
          fetch(`/latest-page-views?ws=${ws}`)
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null),
        ]);
        if (!res.ok) throw new Error(String(res.status));
        const body = await res.json();
        if (body && body.error) throw new Error(String(body.error));
        if (stopped) return;
        last = withBots(body, views);
        lastAnswer.set(ws, last);
        setState({ data: last, error: false });
      } catch {
        if (!stopped && !last) setState({ data: null, error: true });
      }
    };
    pull();
    const timer = setInterval(() => {
      if (shouldReread(installVerdict(last)?.state ?? null, document.visibilityState)) pull();
    }, REREAD_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [ws]);
  return state;
}
