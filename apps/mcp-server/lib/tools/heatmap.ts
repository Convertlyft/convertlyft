/**
 * AGENT SURFACE S7 — `cvl_heatmap` (docs/design/AGENT-SURFACE-DECISIONS.md D10,
 * layers 1 and 2).
 *
 *   data     the Heatmaps page's own read, HEATMAP_EVIDENCE_SQL, run unchanged:
 *            the most-clicked elements, scroll reach, dead and rage clicks.
 *   picture  the page's newest screenshot with the clicks on each element
 *            drawn where it sits, the top 5 numbered to match `top_elements`
 *            (`../render/heatmap-image.ts`). Sent under `screenshot`, which
 *            the production door lifts into an MCP image block (liftImage).
 *
 * Under 30 clicks: "not enough data", the real count, and no picture. No
 * screenshot yet: the data, and the page is put in the capture queue the
 * Heatmaps page's "Photograph this page" uses (`requestCapture`). A drawn
 * answer is kept for the rest of the site's report day per page, device and window.
 */
import { HEATMAP_EVIDENCE_SQL } from '../../../web/heatmap-sql.mjs';
import { zoned } from '../../../web/report-tz-sql.mjs';
import { CAPTURE_BUCKET, captureUrl, workspaceSiteUrl, type CaptureDevice } from '../../../../packages/db/src/heatmap';
import { requestCapture } from '../../../../packages/db/src/heatmap-plan';
import { elementPositions, latestScreenshot, type LatestScreenshot } from '../../../../packages/db/src/heatmap-agent';
import { drawHeatmap, type PlacedElement } from '../render/heatmap-image';
import { UnsupportedImage } from '../render/png';
import { DayCache, reportDay } from '../render/day-cache';
import { MIN_SAMPLE } from '../../../../packages/db/src/behaviour-rules';
import { ROOMS } from '../../../../packages/db/src/owner-words';
import { ToolFailure, readWindowChecked, spec, type McpTool, type ToolContext } from '../registry';

/** Below this many clicks on the page and device, nothing is drawn (D10) —
 *  the one minimum sample every behaviour reading shares (backlog 50). */
export const HEATMAP_MIN_CLICKS = MIN_SAMPLE;

type Label = { text: string; n: number };
type Element = { chain: string; clicks: number; visits: number; dead: number; nLabels: number; labels: Label[] };
type Side = {
  reach?: { opened: number; noDepth: number; reached: Array<{ depth: number; visits: number }> };
  taps?: { totals: Partial<Record<'clicks' | 'visits' | 'dead' | 'deadVisits' | 'rage' | 'rageVisits', number>>; elements: Element[] };
};
/** The dashboard's device words, as the screenshot rows name them. */
const SIDE: Record<CaptureDevice, 'computer' | 'phone'> = { desktop: 'computer', mobile: 'phone' };

type Answer = Record<string, unknown>;
type Drawn = { payload: Answer; image: string; captured_at: string | null };
const drawn = new DayCache<Drawn>();

/** Test seam: forget every drawn picture. */
export function clearHeatmapCache(): void {
  drawn.clear();
}

/** Backlog 11: one sentence for every element with no known place, said once, not per row. */
export const NOT_PLACED_NOTE = 'An element marked not_placed had no pointer samples over it in the window, so where it sits is not known and it is not drawn.';

/** `picture: false`, or a `fields` list naming neither picture nor screenshot: the data only. */
export function pictureWanted(args: Record<string, unknown>): boolean {
  if (args.picture === false || args.picture === 'false') return false;
  const fields = args.fields;
  if (Array.isArray(fields) && fields.length > 0) return fields.includes('picture') || fields.includes('screenshot');
  return true;
}

const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 1000 : 0);

async function storageEnv(): Promise<{ url: string; key: string } | null> {
  const { resolveEnv } = await import('../../../connect-server/lib/config.ts');
  const env = resolveEnv();
  const url = (env.SUPABASE_URL || env.CONVERTLYFT_SUPABASE_URL || '').replace(/\/$/, '');
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.CONVERTLYFT_SUPABASE_SERVICE_KEY || '';
  return url && key ? { url, key } : null;
}

/** The screenshot's bytes from the private bucket, or a sentence saying why not. */
export async function screenshotBytes(storagePath: string): Promise<Uint8Array | string> {
  const env = await storageEnv();
  if (!env) return 'This server has no access to the screenshot store, so the picture cannot be drawn here. The data above stands on its own.';
  try {
    const res = await fetch(`${env.url}/storage/v1/object/${CAPTURE_BUCKET}/${storagePath}`, {
      headers: { apikey: env.key, authorization: `Bearer ${env.key}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return `The screenshot store answered ${res.status} for this page's picture, so none was drawn. The data above stands on its own.`;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return 'The screenshot store did not answer in time, so no picture was drawn. The data above stands on its own.';
  }
}

/** Put the page in the capture queue for this device, the way "Photograph this page" does. */
async function askForCapture(ctx: ToolContext, path: string, device: CaptureDevice, shot: LatestScreenshot | null): Promise<Answer> {
  const site = await workspaceSiteUrl(ctx.db, ctx.workspaceId);
  if (!site) return { status: 'none', requested_now: false, why: 'This workspace has no site address, so there is no page to photograph. Add one in Settings.' };
  if (captureUrl(site, path) === null) return { status: 'none', requested_now: false, why: `${path} does not resolve to a page on ${site}, so it cannot be photographed.` };
  try {
    await requestCapture(ctx.db, ctx.workspaceId, path, [device]);
  } catch {
    return { status: shot?.status ?? 'none', requested_now: false, why: 'The capture request could not be recorded. Try again later, or press "Photograph this page" on the Heatmaps page.' };
  }
  return {
    status: 'requested',
    requested_now: true,
    ...(shot?.status === 'failed' && shot.last_error ? { last_error: shot.last_error } : {}),
    why: 'The page is in the capture queue; the next capture run photographs it. Call again after that for the picture.',
  };
}

export const heatmap: McpTool = {
  ...spec('cvl_heatmap'),
  async run(ctx, args) {
    const path = typeof args.path === 'string' ? args.path.trim() : '';
    if (!path.startsWith('/') || path.length > 300) {
      throw new ToolFailure('path must be a page on the site, starting with /, like /pricing.', { code: 'bad_path' });
    }
    const asked = args.device ?? null;
    if (asked !== null && asked !== 'desktop' && asked !== 'mobile') {
      throw new ToolFailure('device is desktop or mobile (phones and tablets). Leave it out to use the one with more visits.', { code: 'bad_device' });
    }
    const window = await readWindowChecked(args, ctx, ctx.reportZone);
    const wantsPicture = pictureWanted(args);
    const key = [ctx.workspaceId, path, asked ?? 'auto', window.from, window.to, window.time_zone, reportDay(window.time_zone)].join('|');
    const hit = wantsPicture ? drawn.get(key) : undefined;
    if (hit) {
      const device = hit.payload.device as CaptureDevice;
      // Only while it is still the newest screenshot: a new capture is drawn again.
      if ((await latestScreenshot(ctx.db, ctx.workspaceId, path, device))?.captured_at === hit.captured_at) {
        return { ...hit.payload, picture: { ...(hit.payload.picture as Answer), cached: true }, screenshot: { mime_type: 'image/jpeg', data_base64: hit.image } };
      }
      drawn.delete(key);
    }

    const rows = await ctx.db.query<{ blob: Partial<Record<'computer' | 'phone' | 'no_device', Side>> }>(zoned(HEATMAP_EVIDENCE_SQL, window.time_zone), [
      ctx.workspaceId, path, window.from, window.to,
    ]);
    const blob = rows[0]?.blob ?? {};
    const visits = { desktop: blob.computer?.reach?.opened ?? 0, mobile: blob.phone?.reach?.opened ?? 0 };
    const device: CaptureDevice = (asked as CaptureDevice | null) ?? (visits.mobile > visits.desktop ? 'mobile' : 'desktop');
    const side = blob[SIDE[device]] ?? {};
    const totals = side.taps?.totals ?? {};
    const clicks = totals.clicks ?? 0;
    const opened = side.reach?.opened ?? 0;
    // BACKLOG 53: a scroll share is of the visits that sent a depth reading. A
    // visit with no reading has no depth at all, and counting it as one that
    // reached nothing pulled every share down (16 of 56 on one page).
    const noDepth = side.reach?.noDepth ?? 0;
    const withDepth = Math.max(0, opened - noDepth);
    const elements = side.taps?.elements ?? [];

    const payload: Answer = {
      evidence: 'measured',
      path,
      window,
      device,
      device_chosen_by: asked ? 'asked' : 'more_visits',
      visits_by_device: visits,
      status: 'ready',
      sample: { clicks, visits: opened, visits_that_clicked: totals.visits ?? 0, minimum_clicks: HEATMAP_MIN_CLICKS },
      counts: `clicks are taps and clicks on links, buttons and other elements, from visits that opened this page on this device; an element’s share is of all those clicks. A scroll depth’s share is of the visits that sent a depth reading (visits_with_scroll_reading). Dead clicks are the tag’s own, minus the ones a link or a call answered — the count cvl_dead_clicks and the ${ROOMS.friction.menu} page give. Rank follows the Heatmaps page: visits that clicked the element, most first.`,
      top_elements: elements.map((e, i) => ({
        rank: i + 1,
        selector: e.chain,
        label: e.labels[0]?.text ?? null,
        clicks: e.clicks,
        visits: e.visits,
        share: share(e.clicks, clicks),
        dead_clicks: e.dead,
      })),
      scroll_depth: (side.reach?.reached ?? [])
        .filter((r) => r.depth !== 90)
        .map((r) => ({ depth_pct: r.depth, visits: r.visits, share: share(r.visits, withDepth) })),
      visits_with_scroll_reading: withDepth,
      visits_without_scroll_reading: noDepth,
      rage_clicks: { clicks: totals.rage ?? 0, visits: totals.rageVisits ?? 0 },
      dead_clicks: { clicks: totals.dead ?? 0, visits: totals.deadVisits ?? 0 },
      picture: null,
    };

    if (clicks < HEATMAP_MIN_CLICKS) {
      return {
        ...payload,
        status: 'not_enough_data',
        note: `Not enough data: ${clicks} click${clicks === 1 ? '' : 's'} on ${path} on ${device} in this window, under the ${HEATMAP_MIN_CLICKS} needed to draw a picture. The counts above are real; read them as a small sample.`,
      };
    }

    if (!wantsPicture) {
      return { ...payload, status: 'data_only', note: 'No picture: this call asked for the data only (picture: false).' };
    }

    const shot = await latestScreenshot(ctx.db, ctx.workspaceId, path, device);
    if (!shot || shot.status !== 'captured' || !shot.storage_path) {
      return { ...payload, status: 'no_screenshot', capture: await askForCapture(ctx, path, device, shot), note: `There is no ${device} screenshot of ${path} yet, so no picture. The data above is complete without it.` };
    }
    const bytes = await screenshotBytes(shot.storage_path);
    if (typeof bytes === 'string') return { ...payload, status: 'picture_unavailable', note: bytes };

    const positions = await elementPositions(ctx.db, ctx.workspaceId, path, device, window, elements.map((e) => e.chain));
    const placed: PlacedElement[] = elements.map((e, i) => {
      const at = positions.get(e.chain);
      return { rank: i + 1, clicks: e.clicks, x_pct: at?.x_pct ?? null, y_px: at?.y_px ?? null };
    });
    let picture;
    try {
      picture = drawHeatmap(bytes, placed);
    } catch (error) {
      if (!(error instanceof UnsupportedImage)) throw error;
      return { ...payload, status: 'picture_unavailable', note: `The screenshot could not be read (${error.message}), so no picture was drawn.` };
    }
    const shows = picture.shows;
    const unplaced = placed.some((p) => p.y_px === null);
    const ready: Answer = {
      ...payload,
      top_elements: (payload.top_elements as Answer[]).map((e, i) => {
        const p = placed[i]!;
        const on = p.y_px !== null && p.y_px >= shows.from_px && p.y_px < shows.to_px;
        return { ...e, on_picture: on, ...(p.y_px === null ? { not_placed: true } : {}) };
      }),
      ...(unplaced ? { not_placed_note: NOT_PLACED_NOTE } : {}),
      picture: {
        width: picture.width,
        height: picture.height,
        bytes: picture.bytes.length,
        quality: picture.quality,
        numbered: picture.numbered,
        shows,
        screenshot_taken_at: shot.captured_at,
        drawn: 'Spots are clicks on each element, larger and stronger for more clicks, drawn where people’s pointers sat on that element. Numbers 1–5 are top_elements ranks.',
        cached: false,
      },
    };
    const image = Buffer.from(picture.bytes).toString('base64');
    drawn.set(key, { payload: ready, image, captured_at: shot.captured_at }, image.length);
    return { ...ready, screenshot: { mime_type: picture.mime_type, data_base64: image } };
  },
};
