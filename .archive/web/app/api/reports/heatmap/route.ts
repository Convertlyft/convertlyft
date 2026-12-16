import {
  CAPTURE_DEVICES,
  HEATMAP_DOT_GRID_PCT,
  HEATMAP_MAX_DOTS,
  clickCoverage,
  clickDots,
  getDb,
  heatmapEnabled,
  heatmapPointsForPath,
  type HeatmapPointBucket,
  listScreenshots,
  workspaceSiteUrl,
  type CaptureDevice,
  type ClickDot,
  type ScreenshotRow,
} from '@convertlyft/db';
import { getCaptureSigner } from '../../../../lib/capture-storage';
import { resolveReportScope } from '../../../../lib/report-scope';

/**
 * GET /api/reports/heatmap — the click overlay (CVL-71 / S8).
 *
 * It answers with ONE capture and the dots that belong on it. The pairing rule
 * is the whole point of the endpoint (PRD "Heatmap"): a capture is only ever
 * shown with clicks recorded on the SAME device class. Desktop clicks measured
 * against a 1280px window and mobile clicks measured against a 390px one
 * describe different pages; averaging them produces a confident picture of
 * something nobody did. Clicks with no matching capture — tablets, or events
 * that never inherited a device — are excluded from the dots and reported
 * separately as `clicks.unpaired`, so the panel can say what it is not showing
 * instead of quietly shrinking the total.
 *
 * Five states, and the view never invents a sixth:
 *   no_site_url  the workspace never gave us a site address, so the cron skips
 *                it entirely and no capture can ever arrive. Distinct from
 *                `pending` on purpose: pending is a promise, and this is a
 *                gate. `site_url` is nullable and there is no screen to add
 *                one after onboarding, so promising a capture here would be a
 *                promise the customer has no way to make us keep.
 *   pending      nothing captured for this page/device yet (or the cron is
 *                still retrying it) — the capture is genuinely coming
 *   failed       three consecutive runs could not photograph the page; the
 *                panel says so instead of promising a capture forever
 *   no_clicks    a real capture, and nobody clicked on this device in range
 *   ready        a capture and its dots
 *
 * Only the ABSENCE of a row is explained by the missing address. A row that
 * exists is a fact about a run that really happened, so a capture taken before
 * the address was removed is still shown, and a real failure is still `failed`.
 *
 * Captures are served as short-lived signed URLs over a PRIVATE bucket — never
 * a public URL. If a signature cannot be issued the endpoint fails loudly (502)
 * rather than answering `ready` with no image: a state that claims a capture it
 * cannot show is the one answer worse than an error.
 *
 * Auth: the reader model (secret_key OR an account that is a member of the
 * session workspace) — member -> 200, cross-tenant -> 403.
 */

export type HeatmapState = 'no_site_url' | 'pending' | 'failed' | 'no_clicks' | 'ready';

export interface HeatmapPathOption {
  path: string;
  /** Device classes with a real capture for this path. */
  captured: CaptureDevice[];
}

export interface HeatmapResponse {
  window: { from: string | null; to: string };
  filters: { source: string | null; campaign: string | null };
  state: HeatmapState;
  path: string | null;
  device: CaptureDevice;
  paths: HeatmapPathOption[];
  capture: {
    url: string;
    width: number | null;
    height: number | null;
    captured_at: string | null;
  } | null;
  /** The busiest spots, hottest first, capped at HEATMAP_MAX_DOTS. */
  dots: ClickDot[];
  /** How many distinct spots there ARE — `dots` may be a prefix of them, and
   *  the panel says so rather than letting the picture read as all of it. */
  spots: number;
  /** Busiest spot in the whole set — the panel scales dot size against it, so
   *  one hot spot never makes every other dot look identical. */
  max_clicks: number;
  clicks: { paired: number; unpaired: number };
  dot_grid_pct: number;
  /**
   * CVL-156 S10a/S10b — pointer movement over the SAME capture.
   *
   * `enabled: false` is the whole answer when the workspace has not switched
   * the lane on: the panel renders no overlay control at all rather than a
   * button that does nothing, which is the acceptance criterion and also the
   * house rule about dead affordances.
   *
   * Points ride CVL-71's device partition unchanged — they are read for the
   * same device class as the capture, so a desktop capture is never dusted
   * with mobile pointer positions.
   */
  pointer: {
    enabled: boolean;
    /** The lane is on, but a source/campaign filter is applied and pointer
     *  points carry no UTM — so no layer is drawn and the panel says why. */
    filtered_out: boolean;
    points: HeatmapPointBucket[];
    max_weight: number;
  };
}

function isDevice(value: string): value is CaptureDevice {
  return (CAPTURE_DEVICES as readonly string[]).includes(value);
}

function pathOptions(rows: ScreenshotRow[]): HeatmapPathOption[] {
  const byPath = new Map<string, HeatmapPathOption>();
  for (const row of rows) {
    const option = byPath.get(row.path) ?? { path: row.path, captured: [] };
    if (row.status === 'captured') option.captured.push(row.device);
    byPath.set(row.path, option);
  }
  return [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** Which page the panel opens on: the first page (alphabetically) that has a
 *  real capture for this device, else the first page the cron knows about —
 *  so a workspace whose only capture failed still lands on that failure. */
function defaultPath(rows: ScreenshotRow[], device: CaptureDevice): string | null {
  const options = pathOptions(rows);
  return (
    options.find((o) => o.captured.includes(device))?.path ?? options[0]?.path ?? null
  );
}

export async function GET(req: Request): Promise<Response> {
  const resolved = await resolveReportScope(req, ['replays:read', 'sessions:read']);
  if (!resolved.ok) return resolved.response;
  const { scope } = resolved;

  const url = new URL(req.url);
  const deviceParam = url.searchParams.get('device') ?? 'desktop';
  if (!isDevice(deviceParam)) {
    return Response.json(
      { error: `device must be one of ${CAPTURE_DEVICES.join(', ')}` },
      { status: 400 },
    );
  }
  const device: CaptureDevice = deviceParam;

  const db = (await getDb()).rawDriver();
  const [rows, siteUrl] = await Promise.all([
    listScreenshots(db, scope.workspaceId),
    workspaceSiteUrl(db, scope.workspaceId),
  ]);
  const path = url.searchParams.get('path') ?? defaultPath(rows, device);

  const base = {
    window: scope.window,
    filters: scope.filters,
    device,
    path,
    paths: pathOptions(rows),
    dot_grid_pct: HEATMAP_DOT_GRID_PCT,
  };
  const empty = (state: HeatmapState): Response =>
    Response.json({
      ...base,
      state,
      capture: null,
      dots: [],
      spots: 0,
      max_clicks: 0,
      clicks: { paired: 0, unpaired: 0 },
      pointer: { enabled: false, filtered_out: false, points: [], max_weight: 0 },
    } satisfies HeatmapResponse);

  // No page asked for, or a page the cron has never reported on. An unknown
  // `path` param lands here too — a page nobody captured has no honest answer
  // other than "not yet", and no answer at all when we have no address to
  // photograph.
  const row = path === null ? undefined : rows.find((r) => r.path === path && r.device === device);
  if (!row) return empty(siteUrl === null ? 'no_site_url' : 'pending');
  if (row.status === 'failed') return empty('failed');
  if (row.status !== 'captured' || !row.storage_path) return empty('pending');

  const signedUrl = await getCaptureSigner().sign(row.storage_path);
  if (!signedUrl) {
    return Response.json({ error: 'capture storage is not reachable' }, { status: 502 });
  }

  const [spots, clicks, pointerOn] = await Promise.all([
    clickDots(db, scope.workspaceId, row.path, device, scope.opts),
    clickCoverage(db, scope.workspaceId, row.path, device, scope.opts),
    heatmapEnabled(db, scope.workspaceId),
  ]);
  // Only read points for a workspace that captures them. A tenant with the lane
  // off pays no query for a feature it does not use.
  //
  // And only when the pointer layer can honour the SAME filters as the click
  // layer beneath it. Points carry no UTM, so a source/campaign filter cannot
  // narrow them — drawing an unfiltered layer over filtered dots would put two
  // different populations on one image, which is the defect the date window was
  // added to prevent. Refusing to draw is the honest answer; the panel reads
  // `filtered_out` and says so rather than showing a silently wrong overlay.
  const pointerFiltered = scope.filters.source !== null || scope.filters.campaign !== null;
  const pointerPoints = pointerOn && !pointerFiltered
    ? await heatmapPointsForPath(db, scope.workspaceId, row.path, device, scope.opts)
    : [];

  const body: HeatmapResponse = {
    ...base,
    state: spots.length > 0 ? 'ready' : 'no_clicks',
    capture: {
      url: signedUrl,
      width: row.viewport_w,
      height: row.viewport_h,
      captured_at: row.captured_at,
    },
    // Hottest first out of the query, so the cap keeps the spots that matter
    // and `max_clicks` is the real maximum either way.
    dots: spots.slice(0, HEATMAP_MAX_DOTS),
    spots: spots.length,
    max_clicks: spots.reduce((max, dot) => Math.max(max, dot.clicks), 0),
    clicks,
    pointer: {
      enabled: pointerOn,
      filtered_out: pointerOn && pointerFiltered,
      points: pointerPoints,
      // Scaled against the busiest bucket for the same reason max_clicks
      // exists: without it one hot spot flattens every other point.
      max_weight: pointerPoints.reduce((max, p) => Math.max(max, p.weight), 0),
    },
  };
  return Response.json(body);
}
