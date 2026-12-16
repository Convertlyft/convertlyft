import { createHash } from 'node:crypto';
import { windowArgs, windowFilters, type AnalyticsWindow } from './analytics';
import type { PgDriver } from './driver';

/**
 * CVL-71 / S8 — the click heatmap: what the capture cron plans and records,
 * and what the overlay reads back.
 *
 * WHAT IS CAPTURED, and this comment used to say the opposite of the code.
 * It claimed "the cron never takes a full-page screenshot"; the cron has
 * passed `fullPage: true` since 0042 (`scripts/heatmap-capture.ts`). A comment
 * that contradicts the code is worse than no comment, because the next reader
 * believes it.
 *
 * The reason the claim went stale is the reason the lane changed: the tracker
 * now sends a PAGE position as well as a viewport one, so a full-page capture
 * is the honest backdrop rather than a misleading one. `CAPTURE_VIEWPORTS`
 * still pins a width and a height — that is the window the page LAYS OUT in,
 * which is what decides the responsive breakpoint — and `fullPage` then
 * photographs the whole document at that layout.
 *
 * Three coordinate models coexist and the reader must not mix them:
 *   - `x_pct` / `y_pct`      viewport-relative, every row ever written
 *   - `page_y_pct` + `doc_h` page-relative as a percentage of the document
 *                            height AT SAMPLE TIME (0103 onward)
 *   - `y_abs` / `x_pct_doc`  absolute page pixels, no denominator (CVL-317)
 * The reader prefers the last where it exists and says which it used.
 *
 * Backing store for the dots: raw `events_v2`. The 0016 rollup MVs carry
 * neither a path nor a device nor a utm dimension, so reading them would make
 * the shipped filter bar's Source and Campaign controls silently no-op here,
 * which PRD A1 / panel-v2 H4 forbid.
 */

/** The two capture classes. Anything else the tracker reports (`tablet`, or
 *  no device at all) has no capture to pair with and is excluded — the PRD
 *  forbids mixed-device overlays, and the nearest viewport is a guess. */
export type CaptureDevice = 'desktop' | 'mobile';

export const CAPTURE_DEVICES: readonly CaptureDevice[] = ['desktop', 'mobile'] as const;

/**
 * The PRIVATE storage bucket captures live in (created by migration 0028).
 *
 * Named here rather than in either caller, because both the cron that writes
 * and the API that signs must mean the same bucket: two string literals would
 * let a rename half-land, and the failure — writes into a bucket nobody reads —
 * looks exactly like a site that will not photograph.
 */
export const CAPTURE_BUCKET = 'screenshots';

/**
 * The viewports the cron captures at.
 *
 * Desktop is 1280x800 — 16:10, which is the aspect ratio the design draft
 * draws the heatmap frame at, so the drawn panel and a real capture are the
 * same shape. Mobile is 390x844 (the current baseline phone viewport).
 * Neither is a device emulation: they are window sizes, which is all the
 * percentage coordinates are measured against.
 */
export const CAPTURE_VIEWPORTS: Record<CaptureDevice, { width: number; height: number }> = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
};

/**
 * How many paths per workspace the cron captures, per PRD "N (top paths per
 * workspace) is a cron job constant".
 *
 * OWNER DECISION 2026-08-23, replacing the placeholder five.
 *
 * Five was chosen before there was evidence about how many pages a store
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * product page with 174 hits - could never be captured at any traffic level,
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * classes. Pages outside it are not stranded either: a page can be requested
 * by name (`requestCapture` in heatmap-plan.ts), which ignores this cap.
 */
export const HEATMAP_TOP_PATHS = 25;

/** How far back the cron looks to decide which pages are the busy ones. */
export const CAPTURE_LOOKBACK_DAYS = 7;

/** Per-page capture budget (PRD "Capture contract"): 30s, then the attempt is
 *  a failure and the run moves on to the next path. */
export const CAPTURE_TIMEOUT_MS = 30_000;

/**
 * Consecutive failed runs before a path's row is marked `failed` and the panel
 * stops promising a capture (PRD "Capture contract"). The retry is the NEXT
 * run, not a second attempt inside this one — a page that times out at 30s
 * usually times out again at 30s, and burning six minutes on it would starve
 * the paths that still work.
 */
export const CAPTURE_FAILURE_LIMIT = 3;

/**
 * CVL-102. How long a capture survives after its path leaves the top-N.
 *
 * The window is the whole design, not a safety margin. A path hovering around
 * the boundary drops out on Monday and returns on Tuesday; sweeping it the
 * moment it drops means re-photographing it from scratch every time it
 * oscillates — a page load and a storage write to learn nothing new. Keeping
 * the row for a week is what makes the re-entry free, because
 * `recordCaptureSuccess` upserts onto the row that is still there.
 *
 * Longer than CAPTURE_LOOKBACK_DAYS on purpose: a path can only re-enter the
 * top-N on traffic inside the lookback, so a window shorter than it would
 * delete rows the planner could still have used.
 */
export const CAPTURE_ORPHAN_GRACE_DAYS = 14;

/** Dot resolution, in percent of the viewport. 2% = a 50x50 grid — fine enough
 *  to separate two buttons, coarse enough that one person's two clicks on the
 *  same control land in one dot. */
export const HEATMAP_DOT_GRID_PCT = 2;

/**
 * Most dots the overlay will DRAW. Past this the picture is a wash of colour
 * and the browser is doing layout for nothing.
 *
 * The cap is applied in the route, not in the SQL, and the full spot count
 * rides along in the payload. Slicing in the query would leave every number
 * derived from a truncated list — "the busiest spot" and "how many spots" would
 * both silently mean "of the ones that fit".
 */
export const HEATMAP_MAX_DOTS = 250;

export type CaptureStatus = 'pending' | 'captured' | 'failed';

export interface ScreenshotRow {
  workspace_id: string;
  path: string;
  device: CaptureDevice;
  status: CaptureStatus;
  storage_path: string | null;
  viewport_w: number | null;
  viewport_h: number | null;
  captured_at: string | null;
  consecutive_failures: number;
}

/**
 * The absolute URL to capture, or null when the pair cannot be trusted.
 *
 * `path` reaches this function from events_v2, which means it reaches it from
 * [removed when published: a note that named a real site or a private business detail]
 * resolves against ANY base to a different host, so this rejects everything
 * that is not a single-slash absolute path and then re-checks the resolved
 * origin: the cron only ever loads pages on the site the workspace declared.
 */
export function captureUrl(siteUrl: string, path: string): string | null {
  if (!path.startsWith('/') || path.startsWith('//')) return null;
  let base: URL;
  try {
    base = new URL(siteUrl);
  } catch {
    return null;
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;
  try {
    const resolved = new URL(path, base);
    if (resolved.origin !== base.origin) return null;
    return resolved.toString();
  } catch {
    return null;
  }
}

/**
 * Where a capture lives inside the private bucket. Workspace-prefixed so a
 * signed URL can never be re-pointed at another tenant by editing the key.
 *
 * The slug is for human eyes only and is deliberately lossy; the DIGEST is
 * what makes the key an identity. The cron uploads with `x-upsert: true`, so
 * two paths that produced one key would mean the second job silently replaces
 * the first's PNG while both rows still read `captured` — and the report API
 * would then sign the same object for both, drawing one page's clicks over
 * another page's picture with nothing anywhere admitting it. Without the
 * digest, `/products/blue-tee` and `/products-blue-tee` collide, `/about` and
 * `/about/` collide, and every path with no ASCII in it at all slugs to
 * nothing and lands on the homepage's key.
 */
export function storageKey(workspaceId: string, path: string, device: CaptureDevice): string {
  const slug =
    path
      .replace(/[^a-zA-Z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80) || 'root';
  const id = createHash('sha256').update(path).digest('hex').slice(0, 12);
  return `${workspaceId}/${device}/${slug}-${id}.png`;
}

export interface CaptureJob {
  workspace_id: string;
  site_url: string;
  path: string;
  device: CaptureDevice;
  url: string;
  viewport: { width: number; height: number };
  storage_path: string;
}

export interface CapturePlan {
  jobs: CaptureJob[];
  /** Workspaces the run will not touch because onboarding never captured a
   *  site URL. Not an error — there is nothing to photograph (PRD S8). */
  skipped_no_site_url: string[];
  /** (workspace, path) pairs whose stored path could not be resolved against
   * [removed when published: a note that named a real site or a private business detail] */
  skipped_unsafe_path: Array<{ workspace_id: string; path: string }>;
  /** F9: pages left to the click map because a kept recording shows them. */
  skipped_recorded: Array<{ workspace_id: string; path: string }>;
  /** Workspaces whose rollups are not ready tonight: no ranked pages (requested pages still go). */
  skipped_rollup_not_ready: string[];
  /** A read that failed for one workspace: that workspace is not planned tonight; the rest are. */
  failed: Array<{ workspace_id: string; read: string; error: string }>;
}

export interface CaptureSuccess {
  workspaceId: string;
  path: string;
  device: CaptureDevice;
  storagePath: string;
  viewport: { width: number; height: number };
  at: string;
  /** True when the stored PNG is the FULL page, not one viewport. */
  fullPage?: boolean;
  /** The page's document height in px at capture time (full-page shots only). */
  pageH?: number | null;
}

/** A capture landed: the row becomes `captured` and the failure streak resets,
 *  so a page that was condemned last week is shown again the moment it works. */
export async function recordCaptureSuccess(db: PgDriver, input: CaptureSuccess): Promise<void> {
  await db.exec(
    `INSERT INTO screenshots (workspace_id, path, device, status, storage_path,
                              viewport_w, viewport_h, captured_at, attempted_at,
                              consecutive_failures, last_error, full_page, page_h)
     VALUES ($1, $2, $3, 'captured', $4, $5, $6, $7::timestamptz, $7::timestamptz, 0, NULL, $8, $9)
     ON CONFLICT (workspace_id, path, device) DO UPDATE SET
       status = 'captured',
       storage_path = EXCLUDED.storage_path,
       viewport_w = EXCLUDED.viewport_w,
       viewport_h = EXCLUDED.viewport_h,
       captured_at = EXCLUDED.captured_at,
       attempted_at = EXCLUDED.attempted_at,
       consecutive_failures = 0,
       last_error = NULL,
       full_page = EXCLUDED.full_page,
       page_h = EXCLUDED.page_h`,
    [
      input.workspaceId,
      input.path,
      input.device,
      input.storagePath,
      input.viewport.width,
      input.viewport.height,
      input.at,
      input.fullPage ?? false,
      input.pageH ?? null,
    ],
  );
}

export interface CaptureFailure {
  workspaceId: string;
  path: string;
  device: CaptureDevice;
  error: string;
  at: string;
}

/**
 * An attempt failed. The streak grows by one and the row flips to `failed`
 * only once it reaches CAPTURE_FAILURE_LIMIT — until then the page is still
 * pending, because the next run is its retry.
 *
 * The status is computed from the STORED counter (`screenshots.consecutive_
 * failures + 1`), not from anything the caller passes, so two concurrent runs
 * cannot talk each other into an early verdict.
 */
export async function recordCaptureFailure(db: PgDriver, input: CaptureFailure): Promise<void> {
  await db.exec(
    `INSERT INTO screenshots (workspace_id, path, device, status, attempted_at,
                              consecutive_failures, last_error)
     VALUES ($1, $2, $3,
             CASE WHEN 1 >= $5::int THEN 'failed' ELSE 'pending' END,
             $4::timestamptz, 1, $6)
     ON CONFLICT (workspace_id, path, device) DO UPDATE SET
       attempted_at = EXCLUDED.attempted_at,
       consecutive_failures = screenshots.consecutive_failures + 1,
       last_error = EXCLUDED.last_error,
       status = CASE
         WHEN screenshots.consecutive_failures + 1 >= $5::int THEN 'failed'
         ELSE 'pending'
       END`,
    [input.workspaceId, input.path, input.device, input.at, CAPTURE_FAILURE_LIMIT, input.error],
  );
}

/**
 * The site address onboarding captured, or null.
 *
 * This is the gate on whether a capture can EVER arrive: planCaptures skips a
 * workspace without one, so no row is written and the overlay would otherwise
 * sit on "captures render within 24h" forever. Trimmed the same way the plan
 * trims it, so a whitespace-only value reads as absent in both places.
 */
export async function workspaceSiteUrl(db: PgDriver, workspaceId: string): Promise<string | null> {
  const rows = await db.query<{ site_url: string | null }>(
    'SELECT site_url FROM workspaces WHERE id = $1',
    [workspaceId],
  );
  return rows[0]?.site_url?.trim() || null;
}

/** Every capture row a workspace has, newest capture first. */
export async function listScreenshots(
  db: PgDriver,
  workspaceId: string,
): Promise<ScreenshotRow[]> {
  return db.query<ScreenshotRow>(
    `SELECT workspace_id, path, device, status, storage_path, viewport_w, viewport_h,
            to_char(captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS captured_at,
            consecutive_failures
     FROM screenshots
     WHERE workspace_id = $1
     ORDER BY path ASC, device ASC`,
    [workspaceId],
  );
}

export interface ClickDot {
  /** Centre of the dot, in percent of the capture's width / height. */
  x: number;
  y: number;
  clicks: number;
  people: number;
}

/**
 * The dots for ONE capture.
 *
 * The device predicate is the whole contract: `e.device_type = $3` pairs a
 * capture only with clicks recorded on the same class of device. Desktop
 * clicks are 1280 pixels wide at 50%; mobile clicks are 390. Overlaying one on
 * the other's screenshot draws a confident picture of something that never
 * happened.
 *
 * Clicks whose device is anything else — tablet, or an event that never
 * inherited a device from its session — match no capture and are excluded, per
 * the PRD. They are counted separately by clickCoverage so the panel can say
 * how many clicks it is NOT showing instead of quietly shrinking the total.
 *
 * EVERY spot is returned, hottest first; the drawing cap is the route's. See
 * HEATMAP_MAX_DOTS.
 */
export async function clickDots(
  db: PgDriver,
  workspaceId: string,
  path: string,
  device: CaptureDevice,
  opts: AnalyticsWindow,
): Promise<ClickDot[]> {
  const half = HEATMAP_DOT_GRID_PCT / 2;
  // Clamp before bucketing: clientX can exceed innerWidth on a zoomed or
  // horizontally-scrolled page, and a dot at 104% would be drawn outside the
  // capture where nobody can see it.
  const pct = (key: string): string =>
    `LEAST(GREATEST((e.properties->>'${key}')::double precision, 0), 100)`;
  // Then clamp the BUCKET FLOOR too. x_pct/y_pct are rounded integers, so 100
  // is a value the tracker really sends — a bottom-edge sticky CTA, the right
  // edge of a full-width bar. Bucketing it alone gave a 51st cell whose centre
  // is 101%, drawn outside the frame and clipped by `.hm { overflow: hidden }`:
  // the clicks most worth seeing were the ones that disappeared. Folding 100
  // into the last real cell keeps the documented 50x50 grid a 50x50 grid.
  const bucket = (key: string): string =>
    `LEAST(FLOOR(${pct(key)} / ${HEATMAP_DOT_GRID_PCT}) * ${HEATMAP_DOT_GRID_PCT}, ${100 - HEATMAP_DOT_GRID_PCT})`;

  const rows = await db.query<{ x: number; y: number; clicks: number; people: number }>(
    `SELECT ${bucket('x_pct')} + ${half} AS x,
            ${bucket('y_pct')} + ${half} AS y,
            COUNT(*)::int AS clicks,
            COUNT(DISTINCT e.visitor_id)::int AS people
     FROM events_v2 e
     WHERE e.workspace_id = $1
       AND e.path = $2
       AND e.device_type = $3
       AND e.event_key = 'autocapture'
       AND e.properties->>'type' = 'click'
       AND jsonb_typeof(e.properties->'x_pct') = 'number'
       AND jsonb_typeof(e.properties->'y_pct') = 'number'
       ${windowFilters('e', 4)}
     GROUP BY 1, 2
     ORDER BY clicks DESC, x ASC, y ASC`,
    [workspaceId, path, device, ...windowArgs(opts)],
  );
  return rows.map((r) => ({ x: Number(r.x), y: Number(r.y), clicks: r.clicks, people: r.people }));
}

export interface ClickCoverage {
  /** Clicks on this path recorded on the capture's device class. */
  paired: number;
  /** Clicks on this path from every other device class, including events with
   *  no device at all — real clicks this overlay is not drawing. */
  unpaired: number;
}

/** How much of the path's click traffic this capture can honestly show. */
export async function clickCoverage(
  db: PgDriver,
  workspaceId: string,
  path: string,
  device: CaptureDevice,
  opts: AnalyticsWindow,
): Promise<ClickCoverage> {
  const rows = await db.query<{ paired: number; unpaired: number }>(
    `SELECT COUNT(*) FILTER (WHERE e.device_type = $3)::int AS paired,
            COUNT(*) FILTER (WHERE e.device_type IS DISTINCT FROM $3)::int AS unpaired
     FROM events_v2 e
     WHERE e.workspace_id = $1
       AND e.path = $2
       AND e.event_key = 'autocapture'
       AND e.properties->>'type' = 'click'
       AND jsonb_typeof(e.properties->'x_pct') = 'number'
       AND jsonb_typeof(e.properties->'y_pct') = 'number'
       ${windowFilters('e', 4)}`,
    [workspaceId, path, device, ...windowArgs(opts)],
  );
  return rows[0] ?? { paired: 0, unpaired: 0 };
}
