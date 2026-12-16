/**
 * Read a live-server JSON endpoint now, and again every `every` ms when one is
 * given. A non-2xx status or an `{error}` body is an error, and `onError` is
 * told the status (0 when nothing answered), so a page can say "signed out"
 * for a 401 rather than "try again". Returns the stop function; nothing is
 * reported after it is called.
 *
 * A plain function rather than hook code so the loop can be tested without a
 * DOM (apps/web/tests/live-badge-refresh.test.ts); `useLiveJson` drives it.
 */
import { visibleInterval } from './visible-interval';

export function pollJson(url, { every = 0, onData, onError }) {
  let stopped = false;
  const pull = async () => {
    let status = 0;
    try {
      const res = await fetch(url);
      status = res.status ?? 0;
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      if (body && body.error) throw new Error(String(body.error));
      if (!stopped) onData(body);
    } catch {
      if (!stopped) onError(status);
    }
  };
  pull();
  // C2: no reads for a hidden tab; one the moment it is visible again.
  const stop = every > 0 ? visibleInterval(pull, every) : null;
  return () => {
    stopped = true;
    if (stop) stop();
  };
}
