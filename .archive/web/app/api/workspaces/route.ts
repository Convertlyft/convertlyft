import { attachBillingAccount, distinctDefaultName, getDb, isCleanLine, normalizeTimezone, siteHostsFor, startEarlyAccess } from '@convertlyft/db';
import { readAccount } from '../../../lib/account';
import { assertSameOrigin } from '../../../lib/same-origin';
import { sessionCookieHeader } from '../../../lib/session';
import { normalizeSiteUrl, SITE_URL_ERROR } from '../../../lib/site-url';
import { redirectToTool } from '../../../lib/tool-route';

/** GET /api/workspaces — the spec-declared mirror of `cvl_workspaces_list`.
 *  Answered 405 on production (2026-09-02); a credential is sent to the one
 *  REST door for catalogue reads, and there is no session shape here. */
export async function GET(req: Request): Promise<Response> {
  return redirectToTool(req, 'cvl_workspaces_list');
}

/** A workspace name is one line a person typed, and the column is text. */
const NAME_MAX = 120;

/**
 * POST /api/workspaces — create a workspace with its seeded funnel, stages,
 * and default event mappings. Requires an authenticated ACCOUNT (CVL-64 /
 * S1): the creator becomes the workspace's sole owner — a new self-serve
 * workspace starts owner-only, and read-only teammates are added afterwards
 * from Settings (CVL-80 / T5). On success the browser is also bound to the
 * new workspace via the signed HttpOnly session cookie (the workspace
 * selector).
 *
 * CVL-66 / S2: optional `site_url`, captured by the onboarding wizard (PRD
 * A6 — S8's screenshot cron needs a domain). Validated at the boundary; a
 * malformed value is a 400 and nothing is created. Absent stays absent.
 * CVL-80 / T5 moved the normalizer to lib/site-url so the Settings PATCH
 * that edits it later cannot drift from this one.
 */
export async function POST(req: Request): Promise<Response> {
  // CVL-25 / M5. This was the ONE cookie-authenticated write without the
  // guard, and it is the only endpoint that emits the only copy of the
  // workspace secret key — so it was the most valuable write in the app to
  // forge. `__Host-cvl_account` being SameSite=Lax was its whole defence; that is a
  // cookie attribute, not a decision this route made.
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const account = await readAccount(req);
  if (!account) {
    return Response.json({ error: 'authentication required' }, { status: 401 });
  }

  let name: string | null = null;
  let rawSiteUrl = '';
  let timezone: string | null = null;
  try {
    const body = (await req.json()) as { name?: unknown; site_url?: unknown; timezone?: unknown };
    // CVL-921 S9: the browser's zone, as sign-up takes it; a value the runtime cannot resolve is no zone.
    timezone = normalizeTimezone(body.timezone);
    if (typeof body.name === 'string' && body.name.trim().length > 0) {
      const trimmed = body.name.trim();
      // One line, no control characters (CVL-25 / M4): a NUL here 500'd on the
      // insert, and a newline makes a name that renders as two.
      if (!isCleanLine(trimmed, NAME_MAX)) {
        return Response.json(
          {
            errors: [
              { field: 'name', message: `must be one line of 1-${NAME_MAX} characters` },
            ],
          },
          { status: 400 },
        );
      }
      name = trimmed;
    }
    if (typeof body.site_url === 'string') {
      rawSiteUrl = body.site_url;
    }
  } catch {
    // No/invalid JSON body — fall back to the default name.
  }

  let siteUrl: string | null = null;
  if (rawSiteUrl.trim().length > 0) {
    siteUrl = normalizeSiteUrl(rawSiteUrl);
    if (siteUrl === null) {
      return Response.json(
        { errors: [{ field: 'site_url', message: SITE_URL_ERROR }] },
        { status: 400 },
      );
    }
  }

  const db = await getDb();
  // CVL-500 C: no name typed — the site's host, else a default none of this account's workspaces has, so the
  // switcher never lists three identical "My workspace" rows.
  if (name === null) {
    name =
      siteHostsFor(siteUrl)[0] ??
      distinctDefaultName((await db.listWorkspacesForUser(account.userId)).map((w) => w.name));
  }
  // 0245 (owner, 2026-10-09): plans are sold by usage, not by sites. Every site
  // an account owns draws from the ACCOUNT's one credit pool, so another site
  // no longer multiplies what a free account can spend — the old one-free-
  // workspace refusal (D3) is gone.
  const created = await db.createWorkspace(name, siteUrl, timezone);
  await db.addMembership(created.workspace_id, account.userId, 'owner');
  await attachBillingAccount(db.rawDriver(), created.workspace_id, account.userId);
  // D7 — the same start `provisionWorkspace` gives: free, replay and heatmaps on.
  await startEarlyAccess(db.rawDriver(), created.workspace_id);
  return Response.json(created, {
    status: 201,
    headers: { 'set-cookie': sessionCookieHeader(created.workspace_id) },
  });
}
