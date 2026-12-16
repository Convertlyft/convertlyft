import type { PgDriver } from './driver';
import { OCCURRED_AT_MAX_AHEAD_MS, OCCURRED_AT_MAX_BEHIND_MS } from './ingest-caps';

/**
 * CVL-156 S10a — the pointer heatmap lane.
 *
 * Separate from CVL-71's click heatmap in every respect: different source
 * (pointer movement, not click events), different storage (its own table, never
 * events_v2), different transport (batched, exempted from the no-batching rule).
 * The only thing shared is CVL-71's device-partition contract on the read, so
 * desktop points never render over a mobile capture.
 */

/**
 * Caps, and why they are constants here rather than owner settings.
 *
 * These are PLATFORM SAFETY NETS, not product settings — the same distinction
 * CVL-86 S3a drew for the operator budget guardrail. Their purpose is that a
 * misconfigured tenant cannot write unbounded data through a public endpoint
 * before anyone notices. The owner-facing numbers named in the PRD's
 * Non-Functional Requirements fold (points cap per session, per-workspace
 * ingest rate limit) are still owner input; when they land they REPLACE these
 * as configuration, and this slice is not Done until they do.
 *
 * Nothing here is presented to a tenant as a limit they chose.
 */
export const HEATMAP_MAX_POINTS_PER_SESSION = 2_000;
export const HEATMAP_MAX_BATCH_POINTS = 200;

export interface HeatmapPoint {
  session_id: string;
  path: string;
  x_pct: number;
  y_pct: number;
  /** Position on the FULL page ((clientY+scrollY)/docHeight*100). Null from older trackers. */
  page_y_pct: number | null;
  /** Document scrollHeight in px at sample time. Null from older trackers.
   *  It is the denominator `page_y_pct` was taken against, which is what lets
   *  the reader rescale a pre-CVL-317 row into page pixels. */
  doc_h: number | null;
  /**
   * Absolute page pixels from the document top. Null from every tracker before
   * CVL-317, which is every row already stored.
   *
   * `page_y_pct` divides by the page height AT SAMPLE TIME, and that height
   * grows while a page settles. This does not divide by anything, so nothing
   * that happens to the page afterwards can move the point. The old column is
   * NOT reinterpreted — it keeps its meaning, and the reader prefers this one
   * only where it exists.
   */
  y_abs?: number | null;
  /** Horizontal position against clientWidth, which excludes the scrollbar
   *  `x_pct` counts. Null from older trackers. */
  x_pct_doc?: number | null;
  /** The sample landed on chrome that rides with the viewport (a sticky
   *  header). False for older rows, which could not tell. */
  target_fixed?: boolean;
  viewport_w: number;
  viewport_h: number;
  device: 'desktop' | 'mobile';
  element_chain: string | null;
  /** The words on the element — page copy only, never a typed value. Owner
   *  decision 2026-08-23; the tracker's `elementText` enforces the boundary. */
  element_text?: string | null;
  occurred_at: string;
}

/** Longest element label worth storing; the column is sized to match. */
const ELEMENT_TEXT_MAX = 120;

/**
 * One wire sample, validated and PROJECTED — never spread.
 *
 * Lifted out of the ingest route in CVL-317 so the shape lives beside the
 * INSERT that writes it. While it lived in the route, adding a column meant
 * editing a handler in another package, and until that edit landed the new
 * field was dropped in silence.
 *
 * A malformed point is dropped whole; an unusable OPTIONAL field only nulls
 * itself, because the rest of the sample is still true.
 */
export function readHeatmapPoint(raw: unknown): HeatmapPoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

  const x = num(p.x_pct);
  const y = num(p.y_pct);
  const vw = num(p.viewport_w);
  const vh = num(p.viewport_h);
  const session = str(p.session_id);
  const path = str(p.path);
  const device = p.device === 'desktop' || p.device === 'mobile' ? p.device : null;
  const occurred = str(p.occurred_at);
  if (x === null || y === null || vw === null || vh === null) return null;
  if (x < 0 || x > 100 || y < 0 || y > 100) return null;
  // Viewport dims are int4 columns. A finite `viewport_w: 1e12` passed
  // validation and then threw inside the insert loop — a 500 with a
  // half-written batch. Hostile numbers are malformed input, dropped here.
  if (vw < 1 || vw > 20_000 || vh < 1 || vh > 20_000) return null;
  if (!session || !path || !device || !occurred || Number.isNaN(Date.parse(occurred))) return null;

  // Page-relative position — optional. An out-of-range value nulls the PAIR
  // rather than dropping the point: the viewport half is still valid alone.
  let pageY = num(p.page_y_pct);
  let docH = num(p.doc_h);
  if (pageY === null || docH === null || pageY < 0 || pageY > 100 || docH < 1 || docH > 200_000) {
    pageY = null;
    docH = null;
  }

  let yAbs = num(p.y_abs);
  if (yAbs === null || yAbs < 0 || yAbs > 200_000) yAbs = null;
  let xDoc = num(p.x_pct_doc);
  if (xDoc === null || xDoc < 0 || xDoc > 100) xDoc = null;

  const rawText = typeof p.element_text === 'string' ? p.element_text.trim() : '';

  // CVL-895: clamped as event ingest clamps it (ingest-caps.ts), so a visitor's wrong clock cannot put a point a year
  // ahead. Date.now() here, not a parameter: the door calls this through Array.map, which passes an index second.
  const nowMs = Date.now();
  const occurredMs = Date.parse(occurred);
  const floorMs = nowMs - OCCURRED_AT_MAX_BEHIND_MS;
  const ceilMs = nowMs + OCCURRED_AT_MAX_AHEAD_MS;
  const occurredAt = occurredMs < floorMs || occurredMs > ceilMs
    ? new Date(Math.min(Math.max(occurredMs, floorMs), ceilMs)).toISOString()
    : occurred;

  return {
    session_id: session.slice(0, 128),
    path: path.slice(0, 1024),
    x_pct: x,
    y_pct: y,
    page_y_pct: pageY,
    doc_h: docH === null ? null : Math.round(docH),
    y_abs: yAbs === null ? null : Math.round(yAbs),
    x_pct_doc: xDoc,
    target_fixed: p.target_fixed === true,
    viewport_w: Math.round(vw),
    viewport_h: Math.round(vh),
    device,
    element_chain: str(p.element_chain)?.slice(0, 512) ?? null,
    element_text: rawText ? rawText.slice(0, ELEMENT_TEXT_MAX) : null,
    occurred_at: occurredAt,
  };
}

/** Is the pointer lane switched on for this workspace? The kill switch. */
export async function heatmapEnabled(driver: PgDriver, workspaceId: string): Promise<boolean> {
  const rows = await driver.query<{ heatmap_enabled: boolean }>(
    `SELECT heatmap_enabled FROM workspaces WHERE id = $1`,
    [workspaceId],
  );
  return rows[0]?.heatmap_enabled === true;
}

/** How many points this session has already stored (the per-session cap's input). */
export async function sessionPointCount(
  driver: PgDriver,
  workspaceId: string,
  sessionId: string,
): Promise<number> {
  const rows = await driver.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM heatmap_points WHERE workspace_id = $1 AND session_id = $2`,
    [workspaceId, sessionId],
  );
  return rows[0]?.n ?? 0;
}

/**
 * Owner bug 10-19 (QA-105, 0400): the most click positions one site stores in one UTC day.
 * OWNER DECISION 2026-10-20 ("we track everything"): every visit's positions are captured on every plan (tracker-config
 * [removed when published: a note that named a real site or a private business detail]
 * every visit (est.). Measured on prod: ~513 B a point with indexes, so a site at the cap every day for the 90 days
 * [removed when published: a note that named a real site or a private business detail]
 * The one constant: the live door (staging/api/heatmap/ingest.mjs) and the archived route both admit through
 * admitHeatmapPoints' default.
 */
export const HEATMAP_SITE_DAY_CAP = 600_000;

/**
 * Count a batch against its site's day (heatmap_site_day) and say how many of its points may be stored: all of them
 * under the cap, the remainder at the edge, none past it. Records the day's sample rate (QA-121: the highest, with the
 * rate it rose from and when) and whether it reached the cap, which the click map reads to say so.
 */
export async function admitHeatmapPoints(
  driver: PgDriver,
  workspaceId: string,
  n: number,
  rate: number,
  cap = HEATMAP_SITE_DAY_CAP,
): Promise<{ admit: number; capped: boolean }> {
  const [row] = await driver.query<{ points: number; capped: boolean }>(
    `insert into heatmap_site_day as d (workspace_id, day, points, rate, capped)
       values ($1, (now() at time zone 'UTC')::date, $2::int, $3::real, $2::int > $4::int)
     on conflict (workspace_id, day) do update
       set points = d.points + excluded.points,
         -- QA-121 (0405): within a day the rate only RISES. A rise (the owner's every-visit switch, #1116) keeps the rate
         -- it rose from and when, so the hours before stay scaled by it; a lower rate (a tag still on its cached config)
         -- never lowers a day, which would scale the day's every-visit clicks as if sampled.
         rate = greatest(d.rate, excluded.rate),
         rate_before = case when excluded.rate > d.rate and d.switched_at is null then d.rate else d.rate_before end,
         switched_at = case when excluded.rate > d.rate and d.switched_at is null then now() else d.switched_at end,
         capped = d.capped or d.points + excluded.points > $4::int
     returning points, capped`,
    [workspaceId, n, rate, cap],
  );
  const before = Number(row!.points) - n;
  return { admit: Math.max(0, Math.min(n, cap - before)), capped: Boolean(row!.capped) };
}

/**
 * Store a batch, bounded by what the session has left of its cap.
 *
 * Returns what was actually written and what was refused. The caller reports
 * the refusal to the client rather than swallowing it — a silently dropped
 * batch reads to the sender as a successful write, and the next thing anyone
 * notices is a heatmap that is quietly missing half a page.
 */
export async function insertHeatmapPoints(
  driver: PgDriver,
  workspaceId: string,
  points: HeatmapPoint[],
): Promise<{ stored: number; dropped: number; capped: boolean }> {
  if (points.length === 0) return { stored: 0, dropped: 0, capped: false };

  const sessionId = points[0]!.session_id;

  /**
   * Counted and written under a per-session advisory lock, in one transaction.
   *
   * Found by review, and reproduced rather than argued: read-then-write let
   * three parallel 100-point batches all read the same `already` at 1900 and
   * store 2200 rows against a 2000 cap, each replying `dropped: 0`. The lane
   * permits 120 batches a minute, so the cap was not a bound at all — it was a
   * bound against one client that happened not to overlap itself, which is the
   * one attacker who was never the concern.
   *
   * The lock is keyed on (workspace, session): two sessions never block each
   * other, and the transaction also makes the insert loop all-or-nothing
   * instead of leaving a half-written batch behind a mid-loop throw.
   */
  return driver.transaction(async (tx) => {
    await tx.exec(`SELECT pg_advisory_xact_lock(hashtext($1 || '|' || $2))`, [workspaceId, sessionId]);

    const already = await sessionPointCount(tx, workspaceId, sessionId);
    const room = Math.max(0, HEATMAP_MAX_POINTS_PER_SESSION - already);
    const keep = points.slice(0, room);
    const dropped = points.length - keep.length;

    for (const p of keep) {
      await tx.exec(
        `INSERT INTO heatmap_points
           (workspace_id, session_id, path, x_pct, y_pct, page_y_pct, doc_h, viewport_w, viewport_h,
            device, element_chain, occurred_at, y_abs, x_pct_doc, target_fixed, element_text)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
        [
          workspaceId, p.session_id, p.path, p.x_pct, p.y_pct, p.page_y_pct ?? null, p.doc_h ?? null,
          p.viewport_w, p.viewport_h, p.device, p.element_chain, p.occurred_at,
          p.y_abs ?? null, p.x_pct_doc ?? null, p.target_fixed === true, p.element_text ?? null,
        ],
      );
    }

    return { stored: keep.length, dropped, capped: room === 0 };
  });
}

export interface HeatmapPointBucket {
  x_pct: number;
  y_pct: number;
  weight: number;
}

/**
 * The overlay's read: points for one path and one device class.
 *
 * Device is bound in the WHERE clause rather than filtered afterwards, because
 * CVL-71's contract is that a desktop capture is never overlaid with mobile
 * points — a mixed overlay is not a slightly-wrong heatmap, it is a picture of
 * a page that never existed at that width.
 */
export async function heatmapPointsForPath(
  driver: PgDriver,
  workspaceId: string,
  path: string,
  device: 'desktop' | 'mobile',
  window: { from: string | null; to: string | null },
  limit = 5_000,
): Promise<HeatmapPointBucket[]> {
  // The window is not optional, and it is not decoration. This overlay is drawn
  // ON TOP of CVL-71's click dots, which honour the panel's date range — an
  // unwindowed pointer layer would put every point we have ever stored over
  // clicks from the last 7 days, on one image, with nothing saying the two
  // halves describe different months.
  return driver.query<HeatmapPointBucket>(
    `SELECT round(x_pct)::real AS x_pct, round(y_pct)::real AS y_pct, count(*)::int AS weight
       FROM heatmap_points
      WHERE workspace_id = $1 AND path = $2 AND device = $3
        AND ($4::timestamptz IS NULL OR occurred_at >= $4::timestamptz)
        AND ($5::timestamptz IS NULL OR occurred_at <= $5::timestamptz)
      GROUP BY round(x_pct), round(y_pct)
      ORDER BY weight DESC
      LIMIT $6`,
    [workspaceId, path, device, window.from, window.to, limit],
  );
}

/**
 * F10 (SPEED-SCALE-BUILD): the movement lane is kept, for 90 days. Points received before the
 * cutoff are deleted in batches (by ctid, found through the received_at BRIN), so one night's
 * backlog never holds a long lock. The rollup has already folded them into its day rows.
 */
export const HEATMAP_RETENTION_DAYS = 90;
const HEATMAP_SWEEP_BATCH = 5000;
const HEATMAP_SWEEP_MAX_BATCHES = 400;

const heatmapCutoff = (at: Date): string => new Date(at.getTime() - HEATMAP_RETENTION_DAYS * 86_400_000).toISOString();

export async function countOldHeatmapPoints(driver: Pick<PgDriver, 'query'>, at: Date): Promise<number> {
  const [row] = await driver.query<{ n: number }>(`select count(*)::int n from heatmap_points where received_at < $1::timestamptz`, [heatmapCutoff(at)]);
  return row?.n ?? 0;
}

/* [removed when published: a note that named a real site or a private business detail] */
export async function sweepOldHeatmapPoints(driver: Pick<PgDriver, 'query'>, at: Date, batch = HEATMAP_SWEEP_BATCH): Promise<number> {
  let total = 0;
  for (let i = 0; i < HEATMAP_SWEEP_MAX_BATCHES; i++) {
    const rows = await driver.query<{ n: number }>(
      `with gone as (delete from heatmap_points where ctid = any(array(
         select ctid from heatmap_points where received_at < $1::timestamptz limit $2)) returning 1)
       select count(*)::int n from gone`,
      [heatmapCutoff(at), batch],
    );
    const n = rows[0]?.n ?? 0;
    total += n;
    if (n < batch) break;
  }
  return total;
}
