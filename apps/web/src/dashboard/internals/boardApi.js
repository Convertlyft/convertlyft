// One write to the connect service, answered as an outcome rather than thrown
// (funnelApi.js). Left from the Tasks board's calls when the board folded into
// What to do (CVL-388 S9-3).
//
// NOTHING HERE CARRIES A CREDENTIAL: authorization is the `__Host-cvl_account`
// cookie the browser already sends (`docs/DESIGN.md` §7.2), so a 401 means
// SIGNED OUT, which no retry can fix.

import { connectCall } from './connect-call';

export function outcomeOf(res) {
  if (!res || res.status === 0) return 'service_down';
  if (res.status === 200) return 'ok';
  if (res.status === 401) return 'unauthorized';
  if (res.status === 404) return 'not_found';
  return 'error';
}

/** One call to the connect service. `deps.call` is the test seam. */
export function authedCall(path, opts = {}, deps = {}) {
  return (deps.call ?? connectCall)(path, opts);
}
