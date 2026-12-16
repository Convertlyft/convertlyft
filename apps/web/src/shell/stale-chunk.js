// C3 (docs/design/SPEED-SCALE-BUILD.md): THE STALE-CHUNK RELOAD GUARD.
//
// The dashboard is now a dynamic import. A tab opened before a deploy still
// holds the old entry, whose chunk names the new deploy no longer serves, so
// its next import 404s. Vite announces that as `vite:preloadError`; the cure is
// one reload, which fetches the new entry. One, not a loop: if the reload did
// not help (the chunk really is missing), the second failure within a minute
// is left to surface as the error it is.

import { onlyPrefetching } from './chunk-intent';

const KEY = 'cvl-stale-chunk-reload';
const WINDOW_MS = 60_000;

/** Whether to reload now; records the attempt. `store` is sessionStorage-shaped. */
export function shouldReload(store, now = Date.now()) {
  let last = 0;
  try {
    last = Number(store.getItem(KEY)) || 0;
  } catch {
    // Storage blocked: reloading without a record could loop, so don't.
    return false;
  }
  if (now - last < WINDOW_MS) return false;
  try {
    store.setItem(KEY, String(now));
  } catch {
    return false;
  }
  return true;
}

/** Wire the guard on this window. */
export function installStaleChunkReload(win = window) {
  win.addEventListener('vite:preloadError', (event) => {
    // A hover prefetch that failed is not worth a reload (chunk-intent.js); the
    // click fetches the room again, and a navigation that fails reloads then.
    if (onlyPrefetching()) return;
    if (!shouldReload(win.sessionStorage)) return;
    event.preventDefault();
    win.location.reload();
  });
}
