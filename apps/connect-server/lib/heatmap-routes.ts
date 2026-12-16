/**
 * The Heatmaps page's one write: photograph THIS page.
 *
 *   POST /connect/heatmap/request   { ws, path } -> the state of each device
 *
 * WHY IT EXISTS. The nightly planner photographs the busiest pages; the reader
 * offers every page with pointer samples on it. Those are different
 * populations, so a page could gather samples forever and never be
 * [removed when published: a note that named a real site or a private business detail]
 * paths and activity on 35. Migration 0117 raised the cap AND added a
 * `requested` state that a person can put a page into by name, which the
 * planner honours ahead of the cap. This route is how a person does that.
 *
 * WHY HERE AND NOT apps/web/server.mjs — the same reason lib/board-routes.ts,
 * lib/funnel-routes.ts and lib/alert-routes.ts give: that service is read-only
 * by construction (its dispatcher never looks at `req.method`, it binds
 * 127.0.0.1 with no auth at all, and its header says so). This writes rows in
 * the production database, so it carries a real check.
 *
 * THERE IS NO SERVICE-WIDE GATE IN FRONT OF THIS FILE ANY MORE. `X-Owner-Token`
 * used to be applied once by the caller, and this header used to say "nothing
 * below re-checks it". That is deleted (`docs/DESIGN.md` §7.2), and every route
 * below now carries its OWN `requireRole` — writes at `owner`, reads at
 * `member`. A NEW ROUTE ADDED HERE WITHOUT THAT CALL IS OPEN. Its refusal cases
 * belong in this family's `*-authz.test.ts`.
 *
 * WHY `/connect/...` — the preview app calls this service cross-origin in dev
 * but SAME-ORIGIN in staging (`VITE_CONNECT_BASE=''`), and staging/vercel.json
 * only rewrites `/connect/:path*` to the wrapper.
 *
 * THE PATH IS JUDGED BY `captureUrl`, NOT BY A RULE OF ITS OWN. That function
 * is what the planner uses to turn (site_url, path) into something a browser
 * will visit, and it is the SSRF boundary's first half: the path must be
 * absolute, must not be protocol-relative, and must resolve to the workspace's
 * OWN origin. Writing a second validation rule here would mean this route
 * could accept a path the planner then silently skips — or, worse, that the
 * two rules drift and this one becomes the weaker. So the request is refused
 * with exactly the check the capture will apply. (The second half of the
 * guard, `navigationVerdict` on every redirect hop, is at capture time and is
 * untouched by this route.)
 *
 * Same contract as the other route modules: `true` when it handled the
 * request, `false` when the path was not its own.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { CAPTURE_DEVICES, captureUrl } from '../../../packages/db/src/heatmap.ts';
import { requestCapture } from '../../../packages/db/src/heatmap-plan.ts';

export interface HeatmapRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member · 403 member-when-owner-required. */
  requireRole: RequireRole;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** The `path` column is text, but a request that long is not a page anybody
 *  has — it is somebody probing. Bounded before it reaches the database. */
const MAX_PATH = 1_024;

export async function handleHeatmapRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: HeatmapRouteDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/heatmap/request' || (req.method ?? 'GET') !== 'POST') return false;

  const body = await deps.readJson(req);
  const ws = deps.workspaceFrom(url, body);
  if (!ws) {
    json(res, 400, { error: 'bad_workspace' });
    return true;
  }
  /**
   * OWNER, and in front of everything — including the workspace's `site_url`
   * read and `captureUrl`. The `requested` state this route writes is honoured
   * by the planner AHEAD OF ITS CAP, so an unchecked caller could push their
   * chosen page to the front of somebody else's capture queue and displace the
   * pages that workspace actually cares about. It also sends a headless
   * browser of ours to load a URL.
   *
   * Being first also means a refused caller never learns whether the workspace
   * has an address configured, which the 409 below would otherwise tell them.
   */
  const authz = await deps.requireRole(req, ws, 'experiments');
  if (!authz.ok) {
    json(res, authz.status, { error: authz.error });
    return true;
  }

  const path = body?.path;
  if (typeof path !== 'string' || path.length === 0 || path.length > MAX_PATH) {
    json(res, 400, { error: 'bad_path' });
    return true;
  }

  const rows = await deps.store.query<{ site_url: string | null }>(
    'SELECT site_url FROM workspaces WHERE id = $1',
    [ws],
  );
  const siteUrl = rows[0]?.site_url?.trim();
  // Said as itself. A capture needs an address to visit, and "we do not have
  // one" is a thing the owner can fix in one place — it is not a bad request
  // and it is not our failure.
  if (!siteUrl) {
    json(res, 409, { error: 'no_site_url' });
    return true;
  }
  if (captureUrl(siteUrl, path) === null) {
    json(res, 400, { error: 'bad_path' });
    return true;
  }

  try {
    await requestCapture(deps.store, ws, path);
  } catch (cause) {
    // 23514 check_violation — migration 0117 has not been applied to this
    // database, so `requested` is not yet a status the table permits. Said as
    // itself rather than as a 502: nobody did anything wrong and nothing was
    // written.
    if ((cause as { code?: string }).code === '23514') {
      json(res, 503, { error: 'not_migrated' });
      return true;
    }
    throw cause;
  }

  // Read back what the write actually left. `requestCapture` deliberately does
  // NOT touch a row that is already `captured`, so pressing the button on a
  // page that already has a picture is a no-op — and this is what lets the
  // page say that instead of claiming it queued something.
  const after = await deps.store.query<{ device: string; status: string }>(
    `SELECT device, status FROM screenshots
      WHERE workspace_id = $1 AND path = $2 AND device = ANY($3::text[])
      ORDER BY device`,
    [ws, path, [...CAPTURE_DEVICES]],
  );

  json(res, 200, { ok: true, path, devices: after });
  return true;
}
