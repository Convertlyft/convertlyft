/**
 * "MARK THIS DEVICE AS MINE" — the tag's half (docs/design/errors-room-2026-09-25.md §9.4, Q10;
 * Errors room Task 5).
 *
 * The owner opens `https://<their site>/#cvl_mark=<token>` once on a device. The BOOT artifact keeps
 * the token in the SITE'S OWN localStorage — our session cookie never rides the tag's cross-site
 * request, and a first-party store is what still works in iPhone Safari — and takes it out of the
 * address bar. Boot, because it runs synchronously in the page head: the main tag arrives async,
 * after a hash-routed app may already have read `#cvl_mark=…` as a route. The main tag then reads
 * the stored token back (`mirrorGet(DEVICE_MARK_KEY)`, tracker.ts) and sends it top-level on each
 * event — never in `properties`, which are stored. Ingest checks the signature and that the mark was
 * not revoked; the ingest boundary drops a value that is not token-shaped.
 *
 * Nothing is captured that was not captured before (Q19): a device without a mark sends exactly what
 * it sent before this existed. With storage blocked a device cannot be marked. Never throws.
 */
export const DEVICE_MARK_KEY = 'cvl_mark';
const PARAM = DEVICE_MARK_KEY + '=';

export function captureDeviceMark(): void {
  try {
    // `#a=1&cvl_mark=X&b=2` → the mark, and `#a=1&b=2` kept exactly (no stray '&').
    const kept: string[] = [];
    let token: string | null = null;
    for (const part of location.hash.slice(1).split('&')) {
      if (part.indexOf(PARAM) === 0) token = part.slice(PARAM.length);
      else kept.push(part);
    }
    if (token === null) return;
    try {
      localStorage.setItem(DEVICE_MARK_KEY, decodeURIComponent(token));
    } catch { /* storage blocked or a malformed escape: no mark, but the link still leaves the address bar */ }
    // ABSOLUTE, never `location.pathname + …`: a relative URL resolves against the page's <base href>,
    // and a cross-origin base makes replaceState throw.
    history.replaceState(history.state, '', location.href.split('#')[0] + (kept.length ? '#' + kept.join('&') : ''));
  } catch { /* history refused — never break the host page */ }
}
