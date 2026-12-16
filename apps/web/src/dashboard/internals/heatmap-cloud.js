/**
 * The heatmap page's canvas and the two answers it gets from other services:
 * how the movement cloud is drawn, why a page has no photo, and what pressing
 * "Photograph this page" did.
 *
 * Split out of `HeatmapGrid.jsx` in CVL-317. There is no React test harness in
 * this repo (vitest runs in `node` and `.test.tsx` is not collected), so copy
 * that lives inside a component is copy nothing can assert on. Copy that lives
 * here is held to the voice rules by `heatmap-copy.test.ts`. The rest of the
 * page's sentences are in `heatmapPage.js` (redesign, app audit 2026-09-30).
 */
import { utcClockAtSite } from './reportZone';
import { ROOMS } from '../../../../../packages/db/src/owner-words';

/**
 * The movement cloud (Heatmaps redesign, 2026-10-06).
 *
 * WHY THIS IS NOT A LIBRARY. The two canonical ones are both abandoned:
 * heatmap.js last published 2016-09-05 and simpleheat 2017-01-19, and
 * heatmap.js ships no `license` field in its package.json at all. The
 * algorithm is the few lines below.
 *
 * ONE HUE, FOUR STEPS. It used to run a linear red-to-amber scale, and red says
 * [removed when published: a note that named a real site or a private business detail]
 * the alpha floor and the whole photo turned red. Each cell is now a spot in
 * the primary hue, its step set by its RANK among the cells drawn
 * (`cloudSteps`, heatmapPage.js). Each step is drawn on its own layer and laid
 * on at that step's alpha, faint first, so overlapping spots never add up past
 * their step: a shade always means one step of the legend.
 *
 * `cells` are [x %, y px on the photo, step]; `pageH` is the photo's height and
 * `natW` its natural width, so a spot is 9 px across at natural size. `rgb` is
 * the primary colour resolved from the live scheme by the caller ("r,g,b"):
 * a canvas takes no CSS variable.
 */
/** The four rank steps, faint to strong; the legend swatches use the same. */
const STEP_ALPHA = [0.18, 0.35, 0.6, 0.85];

function drawCloud(canvas, cells, { pageH, natW, rgb }) {
  // A canvas inside a collapsed container has zero dimensions, and drawing
  // into one throws (IndexSizeError in Chromium, NS_ERROR_FAILURE in Firefox).
  const { width, height } = canvas;
  if (!width || !height || !pageH) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, width, height);
  const r = Math.max(1, 9 * (width / (natW || width)));
  const size = Math.ceil(r * 2) + 2;
  const spot = document.createElement('canvas');
  spot.width = size;
  spot.height = size;
  const g = spot.getContext('2d');
  // Solid to 90% of the radius (rows are 16 px, the spot 18 across), then a short fade.
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, r);
  grad.addColorStop(0, `rgba(${rgb},1)`);
  grad.addColorStop(0.9, `rgba(${rgb},1)`);
  grad.addColorStop(1, `rgba(${rgb},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const layer = document.createElement('canvas');
  layer.width = width;
  layer.height = height;
  const lc = layer.getContext('2d');
  STEP_ALPHA.forEach((alpha, step) => {
    lc.clearRect(0, 0, width, height);
    let any = false;
    for (const [x, y, st] of cells) {
      if (st !== step) continue;
      any = true;
      lc.drawImage(spot, (x / 100) * width - size / 2, (y / pageH) * height - size / 2);
    }
    if (!any) return;
    ctx.globalAlpha = alpha;
    ctx.drawImage(layer, 0, 0);
    ctx.globalAlpha = 1;
  });
}

/** "a phone" / "a computer": which photo a device's request is for. */
const photoOf = (d) => (d === 'mobile' ? 'a phone' : d === 'desktop' ? 'a computer' : d);
/** "on a phone or tablet" / "on a computer", as the rest of the page says it. */
const onDevice = (d) => (d === 'mobile' ? 'on a phone or tablet' : d === 'desktop' ? 'on a computer' : `on ${d}`);

/**
 * Why this page has no photo — said plainly, from the capture row.
 *
 * Four different situations used to share one sentence: never planned,
 * planned and not yet run, tried and failed, and photographed but the image
 * would not load. Only one of them is "wait".
 */
function captureState(data, sel) {
  const shot = data.screenshot;
  const where = `${sel.path} ${onDevice(sel.device)}`;
  if (!shot) {
    // HEATMAP_TOP_PATHS (25) over CAPTURE_LOOKBACK_DAYS (7), packages/db/src/heatmap.ts.
    return `We have no photo of ${where}. Each night we photograph your 25 busiest pages of the past week on a phone and on a computer, and this one is not among them.`;
  }
  if (shot.status === 'failed') {
    const why = shot.last_error ? ` The last attempt said: ${shot.last_error}` : '';
    const n = shot.consecutive_failures;
    return `We tried to photograph ${where} and could not${n ? `, ${n} ${n === 1 ? 'time' : 'times'} in a row` : ''}${shot.attempted_at ? `, most recently ${shot.attempted_at}` : ''}.${why}`;
  }
  if (shot.status === 'requested') return `${where} is queued to be photographed on the next run.`;
  if (shot.status === 'pending') return `${where} is planned for the next run and has not been photographed yet.`;
  return `We have a photo of ${where} on record, but it would not load just now.`;
}

/**
 * What pressing "Photograph this page" actually did — one sentence, from the
 * service's own answer.
 *
 * The owner asked for "an option for a user to generate a heatmap as a job".
 * The job is real (a `requested` row the nightly planner honours ahead of its
 * top-N cap), so the button reports what the write LEFT rather than that it
 * was pressed. Asking for a page that already has a working photo is a NO-OP
 * by design, and every refusal names the one thing the owner can do about it.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * capture.ts`), read as UTC, and the owner asked for it outright (OBS-23). A
 * page asked for after 03:30 UTC waits for the following night's run, and the
 * sentence says so. What is still not promised is a PHOTO: a run can fail, and
 * `captureState` is what reports that.
 */
function requestOutcome(res) {
  if (!res) return '';
  if (res.status === 0) {
    return 'We could not reach the service that queues this, so nothing was queued.';
  }
  if (res.status === 200) {
    const devices = Array.isArray(res.body?.devices) ? res.body.devices : [];
    const queued = devices.filter((d) => d.status === 'requested');
    const kept = devices.filter((d) => d.status === 'captured');
    if (queued.length === 0) {
      return kept.length > 0
        ? 'This page already has a picture, so nothing was queued — asking again would not replace one that works.'
        : 'Nothing was queued for this page.';
    }
    const which = queued.map((d) => photoOf(d.device)).join(' and ');
    const keptNote = kept.length
      ? ` The photo we already have on ${kept.map((d) => photoOf(d.device)).join(' and ')} is kept.`
      : '';
    return (
      `Queued for ${which}. The next capture run starts at ${utcClockAtSite('03:30')} and takes asked-for ` +
      `pages first, so this should be photographed within a day — if you asked just after a run started, ` +
      `it waits for the next one, almost a full day. The movement already ` +
      `stored for this page will then be drawn over a real photo of it.${keptNote}`
    );
  }
  const reason = res.body?.error;
  if (reason === 'no_site_url') {
    return 'We do not have your site address on record, so there is nothing to photograph. Add it in Settings and try again.';
  }
  if (reason === 'bad_path') {
    return 'We can only photograph pages on your own site, and that was not one — nothing was queued.';
  }
  if (reason === 'not_migrated') {
    return 'This needs a database change that has not been applied yet, so nothing was queued.';
  }
  if (res.status === 401) {
    return `That request was refused. Open ${ROOMS.connections.menu} to reconnect, then try again.`;
  }
  // heatmap-routes.ts asks for the 'experiments' role.
  if (res.status === 403) {
    return 'Your role in this workspace can’t ask for photos, so nothing was queued.';
  }
  return 'That did not queue, and nothing was changed.';
}

export { STEP_ALPHA, drawCloud, captureState, requestOutcome };
