// First-load read ordering — pure, no fetch, no JSX, so the rule is
// vitest-seamed (apps/web/tests/first-load.test.ts). Dashboard.jsx stays
// mechanical.

// The one read that needs no workspace — it is how the client finds out which
// workspaces exist.
const ROSTER_URL = '/workspaces';

/** What the shell may read right now: the roster url, and the workspace its
 *  `?ws=` reads (insights, the Ask list) key on. Both are null until someone
 *  is in: every one of these reads answers 401 without the `__Host-cvl_account`
 *  cookie, and a `?ws=` in the URL is accepted on its shape alone before the
 *  roster lands — so the sign-in screen used to put refusals in the console. */
export function shellReads(authed, ws, want = /** @type {string | null} */ (null)) {
  if (!authed) return { roster: null, ws: null };
  return { roster: want ? `${ROSTER_URL}?want=${want}` : ROSTER_URL, ws };
}

/** A link names a site the roster does not have: ask once more, naming it (the
 *  server re-reads a cached roster that lacks it — a site created or joined a
 *  moment ago), before the link is refused. Null when there is nothing to ask. */
export function rosterRecheck(linkedWs, alreadyWanted) {
  return linkedWs && linkedWs !== alreadyWanted ? linkedWs : null;
}

// CVL-388 S7-1: every signup's workspace starts as "My workspace" (packages/db/src/workspace-provision.ts
// DEFAULT_WORKSPACE_NAME), so the switcher and every heading said "My workspace" instead of the site.
// A workspace still on that name, with a site, reads as its site's host; a name the owner chose is kept.
const DEFAULT_NAME = 'My workspace';

function hostOf(siteUrl) {
  try {
    return new URL(/^[a-z]+:\/\//i.test(siteUrl) ? siteUrl : `https://${siteUrl}`).hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

/** One roster row, with the name the shell shows. */
export function named(w) {
  if (!w || String(w.name ?? '').trim() !== DEFAULT_NAME || !w.siteUrl) return w;
  const host = hostOf(String(w.siteUrl));
  return host ? { ...w, name: host } : w;
}

/** /summary's view, named as the roster names its site. */
export function withSiteName(view, workspaces, ws) {
  if (!view) return view;
  const shown = workspaces.find((w) => w.id === ws)?.name;
  return shown && shown !== view.name ? { ...view, name: shown } : view;
}
