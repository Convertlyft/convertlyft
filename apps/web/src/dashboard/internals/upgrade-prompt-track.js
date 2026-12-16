// CVL-388 S38 — impressions and clicks of the upgrade prompts, through the app's own Convertlyft tag
// (window.convertlyft.track; prod only, like internals/identify.js). No tag (staging, local) = nothing happens.
//
//   impression  upgrade_prompt_impression: ≥50% of the prompt in view, once per prompt id per session
//               (sessionStorage; a page view when storage is refused)
//   click       upgrade_prompt_click: the prompt's button pressed
// Both carry { prompt, plan, used, limit, to }. The chip is its own prompt id (plan_chip).
import * as React from 'react';

const KEY = 'cvl_upgrade_seen:';
/** Prompt ids already seen in this page view (the fallback when sessionStorage throws). */
const pageSeen = new Set();

/** Never throws, never rejects. Waits for the deferred tag the way identifySignedIn does. */
export async function sendUpgradeEvent(event, props, { win = /** @type {any} */ (globalThis.window), tries = 20, waitMs = 500 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const api = win?.convertlyft;
    if (api && typeof api.track === 'function') {
      try {
        api.track(event, props);
      } catch {
        /* the tag's own fault must never reach the app */
      }
      return;
    }
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

function seen(win, id) {
  if (pageSeen.has(id)) return true;
  try {
    return win?.sessionStorage?.getItem(KEY + id) === '1';
  } catch {
    return false;
  }
}

function markSeen(win, id) {
  pageSeen.add(id);
  try {
    win?.sessionStorage?.setItem(KEY + id, '1');
  } catch {
    /* private window: once per page view instead */
  }
}

/** Watches `el` until half of it is in view, then sends one impression. Returns the cleanup. */
export function observeImpression(el, props, { win = /** @type {any} */ (globalThis.window), ...send } = {}) {
  const id = props?.prompt;
  const IO = win?.IntersectionObserver;
  if (!el || !id || typeof IO !== 'function' || seen(win, id)) return () => {};
  const io = new IO((entries) => {
    if (!entries.some((e) => e.isIntersecting && e.intersectionRatio >= 0.5) || seen(win, id)) return;
    markSeen(win, id);
    io.disconnect();
    void sendUpgradeEvent('upgrade_prompt_impression', props, { win, ...send });
  }, { threshold: 0.5 });
  io.observe(el);
  return () => io.disconnect();
}

/** A ref for the prompt's box: its impression is sent once, as above. `props` null = nothing shown. */
export function useUpgradeImpression(props) {
  const ref = React.useRef(null);
  const key = props ? JSON.stringify(props) : null;
  React.useEffect(() => (key ? observeImpression(ref.current, JSON.parse(key)) : undefined), [key]);
  return ref;
}

/** The click, sent beside the button's own navigation. */
export const trackUpgradeClick = (props) => {
  if (props) void sendUpgradeEvent('upgrade_prompt_click', props);
};
