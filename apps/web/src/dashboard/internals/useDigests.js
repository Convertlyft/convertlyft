import * as React from 'react';
import { useLiveJson } from './useLiveJson';
import { pollJson } from './pollJson';
import { connectCall } from './connect-call';
import { optimistic } from './undoToasts';

/** The toast after a switch moved, on the site's clock (internals/digestsPage.js). */
import { prefToast } from './digestsPage';

/**
 * The Digests page's reads (redesign, app audit 2026-09-30, 06-follow-up/digests).
 *
 * ONE READ PER LOAD. The page is off the global date range (Dashboard.jsx DATELESS_PAGES), so the URL
 * no longer moves when /summary's first day shifts the window — that was three reads and a flashing
 * skeleton per load. "Show older days" appends the next page with ?before=<oldest date shown>.
 */
export function useDigests(ws) {
  const { data, error, retry } = useLiveJson(ws ? `/digests?ws=${ws}` : null);
  const [older, setOlder] = React.useState({ pages: [], more: null, loading: false, failed: false });
  React.useEffect(() => setOlder({ pages: [], more: null, loading: false, failed: false }), [data]);

  const digests = React.useMemo(() => (data ? [...(data.digests ?? []), ...older.pages] : null), [data, older.pages]);
  const more = older.more ?? Boolean(data?.more);

  const loadOlder = React.useCallback(() => {
    if (!digests?.length) return;
    const before = digests[digests.length - 1].date;
    setOlder((o) => ({ ...o, loading: true, failed: false }));
    pollJson(`/digests?ws=${ws}&before=${before}`, {
      onData: (body) => setOlder((o) => ({ pages: [...o.pages, ...(body.digests ?? [])], more: Boolean(body.more), loading: false, failed: false })),
      onError: () => setOlder((o) => ({ ...o, loading: false, failed: true })),
    });
  }, [digests, ws]);

  return { digests, more, lastSent: data?.lastSent ?? null, error, retry, loadOlder, loadingOlder: older.loading, olderFailed: older.failed };
}

/**
 * The viewer's own switches, one per kind of email (CVL-388 S22; GET/POST /connect/digests/me — the
 * caller's rows and nothing else). Until the read answers, no switch is on or off: showing them
 * first would flip one in front of somebody who had set it the other way.
 *
 * L8: a flip is optimistic — the switch moves at once, the write is sent at once, a refusal puts it
 * back with the reason in a toast (internals/undoToasts.js), and a success offers Undo.
 */
export function useEmailPrefs(ws) {
  const [pref, setPref] = React.useState({ loaded: false, failed: false, prefs: {} });
  React.useEffect(() => {
    let live = true;
    setPref({ loaded: false, failed: false, prefs: {} });
    if (!ws) return undefined;
    connectCall(`/connect/digests/me?ws=${ws}`).then((res) => {
      if (!live) return;
      if (res.status === 200 && res.body?.prefs && typeof res.body.prefs === 'object') {
        setPref({ loaded: true, failed: false, prefs: res.body.prefs });
      } else setPref((p) => ({ ...p, failed: true }));
    });
    return () => {
      live = false;
    };
  }, [ws]);

  const busy = React.useRef(false);
  const set = React.useCallback(
    (category, enabled) => {
      // One write at a time: two flips in flight could be answered out of order and leave a
      // switch showing what the server does not hold. A flip meanwhile is not taken.
      if (busy.current) return Promise.resolve(false);
      const ok = (res) => res.status === 200 && Boolean(res.body?.prefs);
      const flip = (on) => ({
        apply: () => {
          busy.current = true;
          setPref((p) => ({ ...p, prefs: { ...p.prefs, [category]: on } }));
        },
        revert: () => setPref((p) => ({ ...p, prefs: { ...p.prefs, [category]: !on } })),
        send: async () => {
          const res = await connectCall('/connect/digests/me', { method: 'POST', body: { ws, category, enabled: on }, keepalive: true });
          busy.current = false;
          if (ok(res)) setPref((p) => ({ ...p, prefs: res.body.prefs }));
          return res;
        },
        ok,
        message: prefToast(category, on),
        what: `turn ${on ? 'on' : 'off'} this email`,
      });
      return optimistic({ ...flip(enabled), undo: flip(!enabled) });
    },
    [ws],
  );
  return { ...pref, set };
}
