// TEAM-INVITES S6 (docs/design/TEAM-INVITES-2026-09-15.md §5.4, owner decision
// Q24) — creating a workspace from the switcher.
//
// Posts to the archived POST /api/workspaces, which production serves: a signed-
// in account names a workspace and becomes its sole Owner. Pure over fetch so
// the request shape and the refusal sentence are pinned without a DOM
// (apps/web/tests/create-workspace.test.ts).

import { describeRefusal } from './auth-forms';

/** { ok: true, workspaceId } on 201, else { ok: false, message }. Never throws.
 *  `siteUrl` is the route's own optional `site_url` (CVL-66), sent only when
 *  given: the room's "add the site you scanned" prompt knows it (S34). */
export async function createWorkspace(name, fetchImpl = fetch, siteUrl = /** @type {string | null} */ (null), zoneOf = () => Intl.DateTimeFormat().resolvedOptions().timeZone) {
  // CVL-921 S9: the browser's zone, as sign-up sends it; the server seeds the site's report days from it.
  let timezone = null;
  try {
    timezone = zoneOf() || null;
  } catch {
    timezone = null;
  }
  let res;
  try {
    res = await fetchImpl('/api/workspaces', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: String(name ?? '').trim(), ...(siteUrl ? { site_url: siteUrl } : {}), ...(timezone ? { timezone } : {}) }),
    });
  } catch {
    return { ok: false, message: "Couldn't create the workspace. Try again." };
  }
  const body = await res.json().catch(() => null);
  if (res.status === 201 && body?.workspace_id) return { ok: true, workspaceId: body.workspace_id };
  return { ok: false, message: describeRefusal(res.status, body) };
}
