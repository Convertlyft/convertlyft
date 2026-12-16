// The suggested folders of the Page types room (PT10; apps/connect-server/lib/page-type-routes.ts):
// the read, the dismissal's write, and the hold that makes Dismiss undoable.
//
// A DISMISSAL IS HELD FOR THE TOAST'S LIFE, as the Errors room holds its writes (ErrorsGrid.jsx
// useHeldWrites): the store only ever records one (0319 grants the room insert, never delete), so
// Undo has to mean "never sent". The toast closing, a second Dismiss, another toast, or leaving the
// room sends what is held; so does leaving the page or hiding the tab (pagehide, visibilitychange to
// hidden), with keepalive so the write outlives the page. A refusal brings the suggestion back and says why.
import * as React from 'react';
import { CONNECT_BASE } from './channels-logic';
import { connectCall } from './connect-call';
import { dismissFailure } from './pageTypesCopy';

/** The room's suggestions: any member reads them. */
export const suggestionsUrl = (ws) => `${CONNECT_BASE}/connect/page-types/suggestions?ws=${encodeURIComponent(ws)}`;

/** One suggestion, as a key. */
export const suggestionKey = (s) => `${s.kind}|${s.pattern}|${s.type}`;

/** The write Dismiss sends. */
export const dismissRequest = (ws, s) => ({
  path: '/connect/page-types/suggestion-dismiss',
  body: { ws, kind: s.kind, pattern: s.pattern, type: s.type },
});

/**
 * `{ hidden, hold, undo, flush }`: hidden is the set of suggestion keys not to draw.
 * @param {string} ws
 * @param {{ call?: Function, onSending?: (s: object) => void, onSent?: (s: object) => void, onFailed?: (message: string) => void }} [opts]
 */
export function useHeldDismiss(ws, { call = connectCall, onSending = undefined, onSent = undefined, onFailed = undefined } = {}) {
  const [hidden, setHidden] = React.useState(() => new Set());
  const held = React.useRef(null);
  const hooks = React.useRef({ call, onSending, onSent, onFailed });
  hooks.current = { call, onSending, onSent, onFailed };

  const show = (key, on) => setHidden((h) => {
    const next = new Set(h);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  });

  const flush = React.useCallback(async (keepalive = false) => {
    const s = held.current;
    if (!s) return;
    held.current = null;
    // Going out now: from here nothing can take it back (the room drops its Undo).
    hooks.current.onSending?.(s);
    const { path, body } = dismissRequest(s.ws, s);
    const res = await hooks.current.call(path, { method: 'POST', body, ...(keepalive ? { keepalive: true } : {}) });
    if (res?.status === 200) {
      hooks.current.onSent?.(s);
      return;
    }
    show(suggestionKey(s), false);
    hooks.current.onFailed?.(dismissFailure(res));
  }, []);

  // Another site is another room: send what was held for this one.
  React.useEffect(() => () => { flush(); }, [ws, flush]);
  // The page going away (closed, reloaded, or a hidden tab the browser may discard) sends it now.
  React.useEffect(() => {
    const away = () => { flush(true); };
    const hidden = () => { if (document.visibilityState === 'hidden') flush(true); };
    window.addEventListener('pagehide', away);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', away);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [flush]);

  const hold = (s) => {
    flush();
    held.current = { ...s, ws };
    show(suggestionKey(s), true);
  };
  const undo = () => {
    const s = held.current;
    held.current = null;
    if (s) show(suggestionKey(s), false);
  };
  return { hidden, hold, undo, flush };
}
