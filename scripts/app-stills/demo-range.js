// CVL-863 (owner, 10 Nov): the app opens on the last 7 days; the public /demo keeps 60, where its sample reads as it
// was written (on 7 days its tiles read down). main.jsx applies it only in the /demo build (BASE_URL '/demo/'), before
// the app reads the address: an address that names no range, no single day and no custom dates gets range=60d. The
// stills harness at '/' (shoot.mjs, the browser tests) stays on the app's own default.
export const DEMO_RANGE = '60d';

/** `hash` with range=DEMO_RANGE when it names no range of its own; otherwise `hash` unchanged. */
export function demoHash(hash) {
  const h = String(hash ?? '').replace(/^#\/?/, '');
  const [page, query = ''] = h.split('?');
  const q = new URLSearchParams(query);
  if (q.has('range') || q.has('day') || q.has('from') || q.has('to')) return hash;
  q.set('range', DEMO_RANGE);
  return `#/${page || 'home'}?${q}`;
}
