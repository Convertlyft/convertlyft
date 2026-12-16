// D13a — WHERE A QUESTION STARTED, DECIDED WITHOUT A DOM.
//
// The dashboard has two composers, and the pane yields on #/ask
// (`Dashboard.jsx`), so the page a person is standing on settles which door
// they used. That is the whole rule, and it lives here as a function rather
// than inside a component so it can be asserted rather than eyeballed.
//
// The server checks whatever this returns against its own list
// (`ask-events.ts`), and refuses `mcp` from a browser — so this can never
// widen what is recordable, only choose among labels the server already
// accepts.

/** The door a question sent from `page` came through, or null when there is no
 *  page yet — a label nobody can stand behind is worse than none. */
export function entryFor(page) {
  if (typeof page !== 'string' || page === '') return null;
  return page === 'ask' ? 'nav' : 'pane';
}

/** Whether to post the app-open row now. One per workspace: the server's
 *  UNIQUE makes a repeat free, but free is not the same as sent, and a
 *  dashboard that posts per render sends hundreds of requests for one row. */
export function shouldRecordOpen(workspaceId, alreadyRecordedFor) {
  if (typeof workspaceId !== 'string' || workspaceId === '') return false;
  return workspaceId !== alreadyRecordedFor;
}

/**
 * R1 — THE ZONE, AND NOTHING ELSE ABOUT TIME.
 *
 * The browser says which zone the person is in; the SERVER does every bit of
 * the wording (`ask-dates.ts`), so readings, prose and anything Ask notes come
 * out identical. A formatter over here would be the drift R1 exists to stop.
 *
 * A browser that cannot say returns null rather than a guess, and the server
 * then renders in UTC and says "UTC" — a time in the wrong zone with no label
 * is worse than a time in a zone the reader can see.
 *
 * `resolve` is injectable so the failure path can be asserted without breaking
 * Intl for the whole suite.
 */
export function browserTimeZone(resolve = () => Intl.DateTimeFormat().resolvedOptions().timeZone) {
  try {
    const zone = resolve();
    return typeof zone === 'string' && zone !== '' ? zone : null;
  } catch {
    return null;
  }
}
