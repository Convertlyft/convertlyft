import type { PgDriver } from './driver';
import type { CaptureDevice } from './heatmap';

/**
 * AGENT SURFACE S7 (D10) — the two reads `cvl_heatmap` adds to the Heatmaps
 * page's own (`apps/web/heatmap-sql.mjs` HEATMAP_EVIDENCE_SQL, which it runs
 * unchanged): which screenshot to draw on, and where on it each clicked
 * element sits.
 *
 * WHERE AN ELEMENT SITS. A click event carries only a position on the SCREEN
 * (`x_pct`/`y_pct` of the viewport, tracker.ts), so it cannot be placed on a
 * full-page photo. The pointer samples (`heatmap_points`) carry a PAGE
 * position and the element under the pointer. So an element is placed at the
 * median of the pointer samples taken over it: where people's pointers sat on
 * that element. The two chains are written differently — a click names its
 * target and parent as `tag.class<tag.class`; a pointer sample names up to
 * three levels as `tag#id.class<…`, starting from the innermost element — so
 * a sample matches when its chain, ids removed, CONTAINS the click's chain.
 *
 * Chrome that rides with the screen (`target_fixed`): a bar in the top half of
 * the screen is drawn where a full-page capture shows it, at the top of the
 * page; one lower down has no single place on the page and is left unplaced.
 */

export interface ElementPosition {
  chain: string;
  /** Percent of the page width. */
  x_pct: number;
  /** Pixels from the top of the page. */
  y_px: number;
  samples: number;
}

/** $1 ws, $2 path, $3 device, $4 from, $5 to (days in $7, the site's report zone — K2), $6 click chains. */
const POSITIONS_SQL = `
with hp as (
  select regexp_replace(element_chain, '#[^.<]*', '', 'g') chain3,
    coalesce(x_pct_doc, x_pct)::float8 x,
    case
      when coalesce(target_fixed, false) then case when y_pct < 50 then (y_pct * viewport_h / 100.0)::float8 end
      when y_abs is not null then y_abs::float8
      when page_y_pct is not null and doc_h is not null then (page_y_pct * doc_h / 100.0)::float8
    end y
  from heatmap_points
  where workspace_id = $1 and path = $2 and device = $3 and element_chain is not null
    and occurred_at >= ($4::date)::timestamp at time zone $7::text
    and occurred_at < ($5::date + 1)::timestamp at time zone $7::text
    and received_at >= ($4::date)::timestamp at time zone $7::text - interval '1 day')
select c.chain, count(*)::int samples,
  percentile_cont(0.5) within group (order by hp.x) x_pct,
  percentile_cont(0.5) within group (order by hp.y) y_px
from unnest($6::text[]) c(chain)
join hp on hp.y is not null and strpos('<' || hp.chain3 || '<', '<' || c.chain || '<') > 0
group by c.chain`;

export async function elementPositions(
  db: PgDriver,
  workspaceId: string,
  path: string,
  device: CaptureDevice,
  window: { from: string; to: string; time_zone: string },
  chains: readonly string[],
): Promise<Map<string, ElementPosition>> {
  if (chains.length === 0) return new Map();
  const rows = await db.query<{ chain: string; samples: number; x_pct: number; y_px: number }>(POSITIONS_SQL, [
    workspaceId, path, device, window.from, window.to, [...chains], window.time_zone,
  ]);
  return new Map(rows.map((r) => [r.chain, { chain: r.chain, samples: r.samples, x_pct: Number(r.x_pct), y_px: Math.round(Number(r.y_px)) }]));
}

export interface LatestScreenshot {
  status: 'pending' | 'requested' | 'captured' | 'failed';
  storage_path: string | null;
  page_h: number | null;
  captured_at: string | null;
  last_error: string | null;
}

/** The newest screenshot row for one page and device — the one the Heatmaps page draws on. */
export async function latestScreenshot(
  db: PgDriver,
  workspaceId: string,
  path: string,
  device: CaptureDevice,
): Promise<LatestScreenshot | null> {
  const rows = await db.query<LatestScreenshot>(
    `select status, storage_path, page_h,
            to_char(captured_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') captured_at, last_error
       from screenshots where workspace_id = $1 and path = $2 and device = $3
      order by captured_at desc nulls last limit 1`,
    [workspaceId, path, device],
  );
  return rows[0] ?? null;
}
