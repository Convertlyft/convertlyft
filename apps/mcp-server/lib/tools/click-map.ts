/**
 * CVL-898: cvl_click_map — one page's clicks, element by element, for a connected app.
 *
 * THE READ IS THE HEATMAPS PAGE'S OWN (apps/web/heat-sql.mjs HEAT_CLICK_SQL, what /heat-click answers the signed-in
 * dashboard with), so the door and the page cannot give two counts. It reads the click rollups only (rollup_heat_hour
 * and the rollup_hour sketches); the window is at most HEAT_MAX_DAYS.
 *
 * WHAT IS LEFT OUT, ON PURPOSE. The page's statement also picks recordings to draw on (`snapshots`). Recording ids are
 * not this door's to hand out here (cvl_replays_list has its own scope), and that part is the only one that reads
 * recordings and raw events, so this tool runs HEAT_CLICK_COUNTS_SQL: the same statement without it. The segments
 * (channel, campaign, new or returning, country) are not offered: no caller of this door asks for them.
 *
 * VISITS, VISITORS AND CONVERTED ARE COUNTED FOR CLICKS ONLY. The statement's `list` is the 50 most-clicked elements
 * of kind click whatever kind was asked, so it is joined to the elements only for kind click: a rage or dead row
 * never borrows the figures of the clicks on the same element.
 */
import { HEAT_CLICK_COUNTS_SQL, HEAT_MAX_DAYS, HEAT_RECORDING_DAYS } from '../../../web/heat-sql.mjs';
import { zoned } from '../../../web/report-tz-sql.mjs';
import { RESULTS } from '../../../../packages/db/src/owner-words';
import { CLICK_MAP_KINDS } from '../../../../packages/tools/src/click-map-tool-specs';
import { ToolFailure, readWindow, spec, type McpTool } from '../registry';

type Kind = (typeof CLICK_MAP_KINDS)[number];
type Blob = {
  clicks?: number; sessions?: number | null; sessions_estimated?: boolean;
  elements?: Array<{ el: string; clicks: number; bins: number[][] }>;
  list?: Array<{ el: string; visitors: number | null; sessions: number | null; converted: number | null }>;
  since?: string | null; recording?: boolean; last_day?: string | null; sample?: number | null;
  clicks_scaled?: number; capped_today?: boolean;
};

const DAY_MS = 86_400_000;
/** The kind's own words, as cvl_rage_clicks and cvl_dead_clicks say them. */
const WORDS: Record<Kind, string> = { click: 'clicks', rage: 'rage clicks', dead: 'dead clicks' };

export const clickMap: McpTool = {
  ...spec('cvl_click_map'),
  async run(ctx, args) {
    const path = typeof args.path === 'string' ? args.path.trim() : '';
    if (!path.startsWith('/') || path.length > 300) {
      throw new ToolFailure('path must be a page on the site, starting with /, like /pricing.', { code: 'bad_path' });
    }
    const device = args.device ?? 'desktop';
    if (device !== 'desktop' && device !== 'mobile') {
      throw new ToolFailure('device is desktop or mobile (phones and tablets). Leave it out for desktop.', { code: 'bad_device' });
    }
    const kind = (args.kind ?? 'click') as Kind;
    if (!CLICK_MAP_KINDS.includes(kind)) {
      throw new ToolFailure('kind is click, rage or dead. Leave it out for click.', { code: 'bad_kind' });
    }
    // The rollups keep their days after a month's raw events are archived, so the window is not refused for that.
    const window = readWindow(args, ctx.reportZone);
    if ((Date.parse(window.to) - Date.parse(window.from)) / DAY_MS + 1 > HEAT_MAX_DAYS) {
      throw new ToolFailure(`This reading covers at most ${HEAT_MAX_DAYS} days. Narrow from and to.`, { code: 'bad_window', max_days: HEAT_MAX_DAYS });
    }

    const rows = await ctx.db.query<{ blob: Blob }>(zoned(HEAT_CLICK_COUNTS_SQL, window.time_zone), [
      ctx.workspaceId, path, device, kind, window.from, window.to, null, null, null, null,
    ]);
    const blob = rows[0]?.blob ?? {};
    // CVL-572: the site's type, as Home reads it (a Confirmed or Estimated one), for "converted" in its own words.
    const [typed] = await ctx.db.query<{ type: string | null }>(
      `select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`, [ctx.workspaceId]);
    const did = (RESULTS[(typed?.type ?? 'unknown') as keyof typeof RESULTS] ?? RESULTS.unknown).did;

    const clicks = Number(blob.clicks ?? 0);
    const recording = blob.recording === true;
    const behind = new Map(kind === 'click' ? (blob.list ?? []).map((r) => [r.el, r] as const) : []);
    const elements = (blob.elements ?? []).map((e) => {
      const b = behind.get(e.el);
      return { key: e.el, clicks: e.clicks, spots: e.bins, visits: b?.sessions ?? null, visitors: b?.visitors ?? null, converted: b?.converted ?? null };
    });

    const status = clicks > 0 ? 'ready' : recording ? 'no_clicks' : 'not_recording';
    const sample = blob.sample ?? null;
    const notes: string[] = [];
    if (status === 'not_recording') {
      notes.push('Heatmaps are not recording click positions on this site yet, so no clicks are counted here. That is not a zero: a click is counted here only when the tag stored its position, which it does where heatmaps are on.');
    } else if (status === 'no_clicks') {
      notes.push(`No ${WORDS[kind]} with a stored position on ${path} on ${device} in this window.`);
    } else {
      if (blob.since && blob.since > window.from) notes.push(`This page’s stored click positions start on ${blob.since}, after the window’s first day, so the counts cover ${blob.since} onwards.`);
      if (!recording && blob.last_day) notes.push(`No new clicks recorded on this page since ${blob.last_day}: the site has stored no click positions in the last ${HEAT_RECORDING_DAYS} days.`);
      if (sample !== null && sample > 0 && sample < 1) {
        notes.push(`Counted from about 1 in ${Math.round(1 / sample)} visits: the site keeps click positions for a sample of its visitors. clicks_scaled (${Number(blob.clicks_scaled ?? clicks)}) is the estimate for all of them.`);
      }
    }

    return {
      evidence: 'measured',
      path,
      window,
      device,
      kind,
      status,
      clicks,
      visits: blob.sessions ?? null,
      visits_estimated: blob.sessions_estimated === true,
      elements,
      converted_means: did,
      counts: `clicks are the ${WORDS[kind]} on this page and device that the tag stored a position for; a click sent without one is not here, so cvl_heatmap can count more. An element’s clicks, visits, visitors and converted are for its own key. converted counts the visitors who clicked it and are among the visitors whose visit ${did} in the window, whether before or after the click.`,
      since: blob.since ?? null,
      recording,
      last_day: blob.last_day ?? null,
      sample,
      clicks_scaled: Number(blob.clicks_scaled ?? clicks),
      capped_today: blob.capped_today === true,
      ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
    };
  },
};
