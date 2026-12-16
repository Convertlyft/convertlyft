import type { AnalyticsWindow } from './analytics';
import type { PgDriver } from './driver';
import { SESSION_CHANNEL } from './sessions-search';

/**
 * SEO S1 (CVL-89) — the click-id vocabulary and the per-landing-page read.
 *
 * New module over `rawDriver()` per db.ts's class doc: routes call these
 * functions directly rather than growing the routing table.
 *
 * rollup_daily_paths (migration 0034) is the CVL-91 GSC-join read target — the MV has no reader until that slice lands.
 */

/** The kinds sessions.entry_click_id_kind may hold, in PRIORITY order — the
 *  first key present on the pageview's properties wins. Mirrors the migration
 *  0034 check constraint. */
export const ENTRY_CLICK_ID_KINDS = ['gclid', 'fbclid', 'wbraid', 'gbraid', 'msclkid', 'ttclid'] as const;
export type EntryClickIdKind = (typeof ENTRY_CLICK_ID_KINDS)[number];

/**
 * The session's entry click id, read from event properties at ingest. The
 * tracker already extracts click ids from the landing URL's query params and
 * sends them as top-level pageview properties (CLICK_ID_KEYS) — so ingest
 * reads the promoted keys, never re-parses a URL. Capped at 255 like the
 * tracker's own paramsFrom, against oversized server-sent values.
 */
export function extractEntryClickId(
  properties: Record<string, unknown>,
): { id: string; kind: EntryClickIdKind } | null {
  for (const kind of ENTRY_CLICK_ID_KINDS) {
    const value = properties[kind];
    if (typeof value === 'string' && value.length > 0) {
      return { id: value.slice(0, 255), kind };
    }
  }
  return null;
}

export interface PathChannelRow {
  /** The session's landing page. */
  path: string;
  channel: string;
  sessions: number;
  engaged_ms_avg: number;
  conversions: number;
  crashes: number;
}

export type PathChannelTable =
  | { status: 'ok'; rows: PathChannelRow[] }
  | {
      /** The requested window reaches back past the workspace's data floor
       *  AND the workspace has pre-floor history — numbers from before the
       *  floor would be wrong (path/channel not yet fully populated), so
       *  none are returned. */
      status: 'before_data_floor';
      /** First fully-populated day, YYYY-MM-DD. */
      data_floor: string;
    };

/**
 * Per-landing-page table: path × channel × sessions × engaged time ×
 * conversions × crashes, from external (non-internal) sessions windowed on
 * started_at. Floor-aware, CLAMPED to real history: the marker fires only
 * when there is something to hide — the workspace predates its floor
 * (created_at::date < data_floor, so pre-floor sessions with unpopulated
 * path/channel can exist) AND the window's start is open-ended or earlier
 * than the floor. A workspace created on/after its floor has no earlier
 * data, so any window — including the open-ended and 28-day default
 * presets — serves numbers.
 *
 * Source/campaign filters compare the session's entry UTM (the session-level
 * mirror of the event filters every report route honors), so the shipped
 * filter bar never silently no-ops here.
 */
export async function pathChannelTable(
  db: PgDriver,
  workspaceId: string,
  opts: AnalyticsWindow,
): Promise<PathChannelTable> {
  const floorRows = await db.query<{ floor: string; has_pre_floor: boolean }>(
    `SELECT to_char(data_floor, 'YYYY-MM-DD') AS floor,
            ((created_at AT TIME ZONE 'utc')::date < data_floor) AS has_pre_floor
     FROM workspaces WHERE id = $1`,
    [workspaceId],
  );
  if (!floorRows[0]) throw new Error(`pathChannelTable: unknown workspace ${workspaceId}`);
  const { floor, has_pre_floor } = floorRows[0];
  if (
    has_pre_floor &&
    (opts.from === null || Date.parse(opts.from) < Date.parse(`${floor}T00:00:00.000Z`))
  ) {
    return { status: 'before_data_floor', data_floor: floor };
  }

  const rows = await db.query<PathChannelRow>(
    `SELECT entry_path AS path,
            COALESCE(${SESSION_CHANNEL}, 'unknown') AS channel,
            count(*)::int AS sessions,
            COALESCE(round(avg(engaged_ms)), 0)::int AS engaged_ms_avg,
            count(*) FILTER (WHERE converted)::int AS conversions,
            count(*) FILTER (WHERE crashed)::int AS crashes
     FROM sessions
     WHERE workspace_id = $1
       AND entry_path IS NOT NULL
       AND is_visit
       AND NOT likely_bot -- CVL-498: Home's visit
       AND ($2::int = 1 OR is_internal = false)
       AND ($3::timestamptz IS NULL OR started_at >= $3::timestamptz)
       AND ($4::timestamptz IS NULL OR started_at <= $4::timestamptz)
       AND ($5::text IS NULL OR LOWER(entry_utm_source) = $5::text)
       AND ($6::text IS NULL OR LOWER(entry_utm_campaign) = $6::text)
     GROUP BY 1, 2
     ORDER BY sessions DESC, path ASC, channel ASC`,
    [
      workspaceId,
      opts.includeInternal ? 1 : 0,
      opts.from,
      opts.to,
      opts.source ?? null,
      opts.campaign ?? null,
    ],
  );
  return { status: 'ok', rows };
}
