import type { PgDriver } from './driver';
import {
  CAPTURE_DEVICES,
  CAPTURE_ORPHAN_GRACE_DAYS,
  CAPTURE_VIEWPORTS,
  HEATMAP_TOP_PATHS,
  captureUrl,
  storageKey,
  type CaptureJob,
  type CapturePlan,
} from './heatmap';

export { HEATMAP_TOP_PATHS };

/**
 * WHICH PAGES GET PHOTOGRAPHED - the planning half of the heatmap lane.
 *
 * Split out of `heatmap.ts` in CVL-317, which was already over the 500-line
 * ceiling before this work added to it. Planning and reading are genuinely
 * different jobs: one decides what a browser will visit tonight, the other
 * answers a dashboard request.
 *
 * THE COVERAGE BUG THIS FILE FIXES. The planner took the top
 * `HEATMAP_TOP_PATHS` pages by pageview; the reader offered up to 60
 * (path, device) pairs from the points table. Those are different populations,
 * so a page could collect pointer samples forever and never be photographed.
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * hits and could never become a candidate at any traffic level, because 174
 * was not top-five.
 *
 * Three changes, and they are separate ideas:
 *
 * [removed when published: a note that named a real site or a private business detail]
 *  2. A page can be REQUESTED by name, which bypasses the cap entirely - a
 *     traffic count is a guess at what matters and an explicit ask is not.
 *  3. The sweep no longer decides "cold" from traffic rank alone. Rank answers
 *     "is this among the busiest"; it does not answer "is anyone there". A
 *     page outside the top-N with live pointer activity used to have its
 *     capture deleted after the grace window, which is how a page people were
 *     still using ended up drawing trails over nothing.
 */

export interface PlanOptions {
  /** Only pageviews at or after this instant count toward "busiest pages". */
  since: string;
  /** N — how many paths per workspace. Defaults to HEATMAP_TOP_PATHS. */
  topPaths?: number;
}

/**
 * What tonight's run will photograph.
 *
 * Deliberately READ-ONLY: it writes no rows, so a run that dies before the
 * browser starts leaves no trace claiming a capture was coming. Rows are born
 * from an actual attempt (recordCaptureSuccess / recordCaptureFailure).
 */
export async function planCaptures(db: PgDriver, opts: PlanOptions): Promise<CapturePlan> {
  const limit = opts.topPaths ?? HEATMAP_TOP_PATHS;
  const workspaces = await db.query<{ id: string; site_url: string | null }>(
    'SELECT id, site_url FROM workspaces ORDER BY created_at ASC, id ASC',
  );
  const plan: CapturePlan = {
    jobs: [], skipped_no_site_url: [], skipped_unsafe_path: [], skipped_recorded: [], skipped_rollup_not_ready: [], failed: [],
  };

  for (const workspace of workspaces) {
    const siteUrl = workspace.site_url?.trim();
    if (!siteUrl) {
      plan.skipped_no_site_url.push(workspace.id);
      continue;
    }
    // 2026-10-17: one site's read costs that site, named, never the night. Each read says which it
    // was; nothing of a failed site joins the plan.
    let read = 'requested paths';
    let requested: string[];
    let ranked: string[] | null;
    let recorded: Set<string>;
    let fresh: Set<string>;
    let todoPages: string[];
    try {
      // Busiest pages, plus any page somebody asked for by name. Requested
      // paths come FIRST and are not subject to the cap: an explicit ask is a
      // stronger signal than a pageview count, and honouring it is the whole
      // point of having an ask.
      requested = await requestedCapturePaths(db, workspace.id);
      read = 'top paths';
      ranked = await topCapturePaths(db, workspace.id, { since: opts.since, limit });
      // F9: the photo is the fallback. A page a kept recording shows is drawn from the recording
      // (the click map), and a photo younger than PHOTO_FRESH_DAYS is not retaken; a page somebody
      // asked for is taken whatever else holds.
      read = 'recorded paths';
      // CVA-144: only the ranked pages are ever tested against it (requested and to-do pages are taken anyway).
      recorded = await recordedPaths(db, workspace.id, ranked ?? []);
      read = 'fresh photos';
      fresh = await freshPhotos(db, workspace.id);
      read = 'to-do pages';
      todoPages = await todoPhotoPaths(db, workspace.id);
    } catch (error) {
      plan.failed.push({ workspace_id: workspace.id, read, error: String((error as Error)?.message ?? error).slice(0, 200) });
      continue;
    }
    // Rollups not ready (a rebuild runs oldest-first): no ranking tonight, requested pages still go.
    if (ranked === null) plan.skipped_rollup_not_ready.push(workspace.id);
    const paths = [...new Set([...requested, ...todoPages, ...(ranked ?? [])])];
    for (const path of paths) {
      const asked = requested.includes(path);
      if (!asked && !todoPages.includes(path) && recorded.has(path)) {
        plan.skipped_recorded.push({ workspace_id: workspace.id, path });
        continue;
      }
      const url = captureUrl(siteUrl, path);
      if (url === null) {
        plan.skipped_unsafe_path.push({ workspace_id: workspace.id, path });
        continue;
      }
      for (const device of CAPTURE_DEVICES) {
        if (!asked && fresh.has(`${path}|${device}`)) continue;
        plan.jobs.push({
          workspace_id: workspace.id,
          site_url: siteUrl,
          path,
          device,
          url,
          viewport: CAPTURE_VIEWPORTS[device],
          storage_path: storageKey(workspace.id, path, device),
        });
      }
    }
  }
  return plan;
}

/** F9: a photo younger than this is not retaken by the nightly run (Refresh still retakes it). */
export const PHOTO_FRESH_DAYS = 7;

/**
 * F9: which of `paths` a kept /rec.js recording of the last 30 days showed (the click map draws on those).
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * only tests the pages it is about to photograph, so it asks about those alone: per page, the first page view of it on
 * the last 31 days (idx_events_v2_ws_path_received, partitions pruned) whose visit has such a recording (the recordings'
 * primary key), stopping at the first (EXPLAIN cost 811 for three pages). The answer for an asked page is unchanged.
 */
export async function recordedPaths(db: Pick<PgDriver, 'query'>, workspaceId: string, paths: readonly string[]): Promise<Set<string>> {
  if (paths.length === 0) return new Set();
  const rows = await db.query<{ path: string }>(
    `SELECT p.path FROM unnest($2::text[]) AS p(path)
      WHERE EXISTS (
        SELECT 1 FROM events_v2 e
          JOIN replay_recordings r ON r.workspace_id = e.workspace_id AND r.session_id = e.session_id
           AND r.format = 'rec1' AND r.started_at > now() - interval '30 days' AND e.received_at >= r.started_at - interval '1 day'
         WHERE e.workspace_id = $1 AND e.path = p.path AND e.event_key = 'pageview'
           -- implied by the two bounds above (a recording of the last 30 days, a page view at most a day before it); it
           -- lets the planner prune the partitions and range the (workspace_id, path, received_at) index
           AND e.received_at > now() - interval '31 days')`,
    [workspaceId, [...new Set(paths)]],
  );
  return new Set(rows.map((r) => r.path));
}

/** A night photographs at most this many to-do pages a site (× CAPTURE_DEVICES), so many open to-dos never stretch the run. */
export const TODO_PHOTO_PAGES = 10;

/**
 * The pages of a site's open rage and dead-click to-dos, highest rank first, at most TODO_PHOTO_PAGES: the to-do's
 * element crop (element-crop.ts, GET /connect/todos/crop) needs a PHOTO of the page, so these are photographed even
 * where a kept recording shows the page (F9's skip). The fresh-photo rule still holds. The path is the one
 * cropTargetOf reads: a friction finding's subject, or a watch alert's `<path>::<words>`.
 */
export async function todoPhotoPaths(db: Pick<PgDriver, 'query'>, workspaceId: string): Promise<string[]> {
  const rows = await db.query<{ path: string }>(
    `SELECT path FROM (
       SELECT coalesce(i.subject, split_part(substring(t.problem_key from '^watch:(?:rage|dead)_clicks:(.*)$'), '::', 1)) AS path,
              max(t.rank) AS rank
         FROM todos t
         LEFT JOIN insights i ON i.workspace_id = t.workspace_id AND 'insight:' || i.stable_key = t.problem_key
          AND i.rule_id IN ('friction.rage', 'friction.dead-cta', 'friction.dead-block')
        WHERE t.workspace_id = $1 AND t.status IN ('to_do', 'came_back')
          AND (i.rule_id IS NOT NULL OR t.problem_key ~ '^watch:(rage|dead)_clicks:.+::')
        GROUP BY 1) p
      WHERE path LIKE '/%'
      ORDER BY rank DESC, path ASC
      LIMIT $2`,
    [workspaceId, TODO_PHOTO_PAGES],
  );
  return rows.map((r) => r.path);
}

/** F9: `path|device` of every photo taken in the last PHOTO_FRESH_DAYS. */
export async function freshPhotos(db: Pick<PgDriver, 'query'>, workspaceId: string): Promise<Set<string>> {
  const rows = await db.query<{ k: string }>(
    `SELECT path || '|' || device AS k FROM screenshots
      WHERE workspace_id = $1 AND storage_path IS NOT NULL AND captured_at > now() - interval '${PHOTO_FRESH_DAYS} days'`,
    [workspaceId],
  );
  return new Set(rows.map((r) => r.k));
}

/** Per planning read: the nightly run is at a quiet hour, but one slow site must not hold it. */
export const PLAN_STATEMENT_TIMEOUT_MS = 30_000;

/**
 * The workspace's busiest pages by real (non-internal, non-bot) pageviews, from the rollups, or NULL
 * when its rollups are not ready (no ranking tonight; a rebuild goes oldest-first, so a partial one
 * would rank the wrong pages).
 *
 * 2026-10-17 03:35Z: the raw version (events_v2 on occurred_at, every partition) passed the statement
 * [removed when published: a note that named a real site or a private business detail]
 * reads and parity checks: k1 = path, m = pageviews (n is every event on the path, not this), already
 * `not is_internal` and bot-free; hour is the occurred_at UTC hour, the clock the raw read used.
 * `having sum(m) > 0` keeps out paths that only had clicks. 0.18 s on that site (prod EXPLAIN).
 */
export async function topCapturePaths(
  db: PgDriver,
  workspaceId: string,
  opts: { since: string; limit: number },
): Promise<string[] | null> {
  const [state] = await db.query<{ status: string }>('SELECT status FROM rollup_state WHERE workspace_id = $1', [workspaceId]);
  if (state?.status !== 'ready') return null;
  const rows = await db.transaction(async (tx) => {
    await tx.exec(`set local statement_timeout = '${PLAN_STATEMENT_TIMEOUT_MS}ms'`);
    return tx.query<{ path: string }>(
      `SELECT k1 AS path, sum(m)::int AS views
         FROM rollup_hour
        WHERE workspace_id = $1 AND grain = 'path' AND k1 IS NOT NULL
          AND hour >= date_trunc('hour', $2::timestamptz AT TIME ZONE 'UTC')
        GROUP BY k1
       HAVING sum(m) > 0
        ORDER BY views DESC, k1 ASC
        LIMIT $3`,
      [workspaceId, opts.since, opts.limit],
    );
  });
  return rows.map((r) => r.path);
}

/** A capture whose path is no longer worth keeping. */
export interface OrphanedCapture {
  workspace_id: string;
  path: string;
  device: string;
  /** The object to remove from the bucket. Null when no capture ever succeeded. */
  storage_path: string | null;
}

export interface OrphanPlanOptions {
  /** Same window the planner uses to decide "busiest pages". */
  since: string;
  /** N — how many paths per workspace stay. Defaults to HEATMAP_TOP_PATHS. */
  topPaths?: number;
  /** Defaults to CAPTURE_ORPHAN_GRACE_DAYS. */
  graceDays?: number;
}

/**
 * Captures for paths that have left the workspace's top-N and gone cold.
 *
 * READ-ONLY, exactly like `planCaptures`, and for the same reason: a run that
 * dies between planning and deleting must leave no trace claiming a deletion
 * happened. The caller deletes, and only what this returned.
 *
 * A row qualifies on BOTH counts, never one:
 *
 *  - it is not in the workspace's current top-N, computed by the same
 *    `topCapturePaths` the capture run plans from — so the two can never
 *    disagree about which paths matter, and
 *  - it has not been touched inside the grace window.
 *
 * Requiring both is what stops a path that is merely FAILING from being swept:
 * it stays in the top-N on traffic, so its row survives its retry streak.
 */
export async function planOrphanedCaptures(
  db: PgDriver,
  opts: OrphanPlanOptions,
): Promise<OrphanedCapture[]> {
  const limit = opts.topPaths ?? HEATMAP_TOP_PATHS;
  const graceDays = opts.graceDays ?? CAPTURE_ORPHAN_GRACE_DAYS;
  const cutoff = new Date(Date.now() - graceDays * 86_400_000).toISOString();

  const workspaces = await db.query<{ id: string }>(
    'SELECT id FROM workspaces ORDER BY created_at ASC, id ASC',
  );
  const orphans: OrphanedCapture[] = [];

  for (const workspace of workspaces) {
    // Scoped per workspace rather than one clever cross-workspace query: the
    // top-N is per workspace, and a sweep that reaches across tenants is the
    // one failure this ticket's criteria single out.
    // 2026-10-17: a ranking that is unknown (rollups not ready, or the read failed) keeps EVERYTHING
    // for that site tonight. An empty "top-N" would read as "all cold" and delete live pages.
    let top: string[] | null;
    try {
      top = await topCapturePaths(db, workspace.id, { since: opts.since, limit });
    } catch {
      top = null;
    }
    if (top === null) continue;
    const keep = new Set(top);
    // CVL-317. Traffic rank is not the same question as "is anyone there".
    // A page can fall out of the top-N and still be a page people use, and
    // deleting its capture is exactly how a live page ends up drawing pointer
    // trails over a blank rectangle - the owner's complaint arriving through
    // [removed when published: a note that named a real site or a private business detail]
    // had activity on 35 paths against 5 captured, so most of its pages sat on
    // the wrong side of this line.
    for (const p of await pathsWithActivity(db, workspace.id, opts.since)) keep.add(p);
    // And never sweep a page somebody has explicitly asked for.
    for (const p of await requestedCapturePaths(db, workspace.id)) keep.add(p);
    const rows = await db.query<{
      path: string;
      device: string;
      storage_path: string | null;
    }>(
      `SELECT path, device, storage_path
         FROM screenshots
        WHERE workspace_id = $1
          AND coalesce(captured_at, attempted_at) IS NOT NULL
          AND coalesce(captured_at, attempted_at) < $2::timestamptz
        ORDER BY path ASC, device ASC`,
      [workspace.id, cutoff],
    );
    for (const row of rows) {
      if (keep.has(row.path)) continue;
      orphans.push({
        workspace_id: workspace.id,
        path: row.path,
        device: row.device,
        storage_path: row.storage_path,
      });
    }
  }
  return orphans;
}


/**
 * Paths with pointer activity inside the window, whatever their traffic rank.
 *
 * This is the "is anyone there" question, and it reads the POINTS table rather
 * than pageviews on purpose: a page with samples on it is a page whose heatmap
 * would be looked at, which is exactly the row a sweep must not delete.
 */
export async function pathsWithActivity(db: PgDriver, workspaceId: string, since: string): Promise<string[]> {
  const rows = await db.query<{ path: string }>(
    `SELECT DISTINCT path FROM heatmap_points
      WHERE workspace_id = $1 AND occurred_at >= $2::timestamptz
      ORDER BY path ASC`,
    [workspaceId, since],
  );
  return rows.map((r) => r.path);
}

/**
 * Paths somebody has asked to have photographed.
 *
 * A request is a `screenshots` row in the `requested` state rather than a
 * table of its own: that row already carries the primary key a capture writes
 * back to, so an answered request becomes the capture in place, with no second
 * thing to keep in step. `recordCaptureSuccess` upserts onto it and the state
 * becomes `captured`; a failure leaves the state and the reason exactly where
 * the panel already knows to read them.
 */
export async function requestedCapturePaths(db: PgDriver, workspaceId: string): Promise<string[]> {
  const rows = await db.query<{ path: string }>(
    `SELECT DISTINCT path FROM screenshots
      WHERE workspace_id = $1 AND status = 'requested'
      ORDER BY path ASC`,
    [workspaceId],
  );
  return rows.map((r) => r.path);
}

/**
 * The seam `requestCapture` writes through, deliberately NARROWER than
 * `PgDriver`.
 *
 * The caller is the connect service, which carries its own two-method driver
 * (`apps/connect-server/lib/connections-store.ts`) rather than a dependency on
 * this package's `driver.ts` — so a `PgDriver` parameter would force one of the
 * two to grow a dependency on the other purely to satisfy a `close()` this
 * function never calls. Same reason, and same shape, as `FunnelDriver` in
 * `funnels.ts`. A real `PgDriver` still satisfies it.
 */
export interface CaptureRequestDriver {
  exec(sql: string, params?: unknown[]): Promise<void>;
}

/**
 * Ask for one page to be photographed on the next run.
 *
 * Idempotent. F9: it re-arms a page that already has a photo too ("Refresh"):
 * the status goes back to requested and the stored image stays, so the page
 * keeps showing the old photo until the new one lands (the serving read takes
 * any row with an image). A page whose capture FAILED is re-armed with the
 * failure counter cleared, because "try this one again" is the main reason a
 * person would press the button at all.
 */
export async function requestCapture(
  db: CaptureRequestDriver,
  workspaceId: string,
  path: string,
  devices: readonly string[] = CAPTURE_DEVICES,
): Promise<void> {
  for (const device of devices) {
    await db.exec(
      `INSERT INTO screenshots (workspace_id, path, device, status, consecutive_failures)
       VALUES ($1, $2, $3, 'requested', 0)
       ON CONFLICT (workspace_id, path, device) DO UPDATE
         SET status = 'requested', consecutive_failures = 0, last_error = NULL`,
      [workspaceId, path, device],
    );
  }
}

/**
 * Delete exactly the rows named. Returns how many went.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * can hold the same path, and a sweep that matched on path alone would take
 * both.
 */
export async function deleteCaptureRows(
  db: PgDriver,
  orphans: readonly OrphanedCapture[],
): Promise<number> {
  let deleted = 0;
  for (const orphan of orphans) {
    await db.exec(
      'DELETE FROM screenshots WHERE workspace_id = $1 AND path = $2 AND device = $3',
      [orphan.workspace_id, orphan.path, orphan.device],
    );
    deleted++;
  }
  return deleted;
}

/** The night's job_runs marker (job 'heatmap-sweep', the one row the run writes). */
export interface NightMarker {
  outcome: 'ok' | 'failed';
  counts: Record<string, unknown>;
  detail: string | null;
}

/**
 * 2026-10-17: a planning failure is a FAILED night, never silence. One site that failed to plan
 * fails the run (the others were still captured) and is named with the read that failed; the counts
 * stay, so heatmap_nothing_captured still sees planned/captured.
 */
export function nightMarker(input: {
  swept: Record<string, number> | null;
  nightly: { planned: number; captured: number };
  plan: Pick<CapturePlan, 'failed' | 'skipped_rollup_not_ready'>;
}): NightMarker {
  const lines = [
    ...(input.swept ? [] : ['the sweep threw; see the run log']),
    ...input.plan.failed.map((f) => `${f.workspace_id.slice(0, 8)} ${f.read}: ${f.error}`),
  ];
  return {
    outcome: input.swept && input.plan.failed.length === 0 ? 'ok' : 'failed',
    counts: {
      ...(input.swept ?? {}), ...input.nightly,
      plan_failed: input.plan.failed.length, rollup_not_ready: input.plan.skipped_rollup_not_ready.length,
    },
    detail: lines.length ? lines.join('; ').slice(0, 2000) : null,
  };
}

/** Planning threw before any site was planned (the workspaces read, a dead pool): still a marker. */
export function planningCrashedMarker(error: unknown): NightMarker {
  return {
    outcome: 'failed',
    counts: { planned: 0, captured: 0, plan_failed: 1 },
    detail: `planning failed: ${String((error as Error)?.message ?? error).slice(0, 300)}`,
  };
}

/**
 * CVL-492 (alert CVA-71): a site whose host does not resolve (a lapsed domain, or the prod demo workspace's reserved
 * northwind-supply.example) would otherwise be 20 failed captures a night and a "captured nothing" page. Before the
 * browser starts, each site's host is looked up once; every job of a host that does not resolve leaves the plan, and
 * the site is named. `resolves` answers false only when the name certainly does not exist; a lookup that throws (a
 * resolver hiccup) keeps the site planned. Mutates `plan.jobs`.
 */
export async function dropUnresolvedHosts(
  plan: CapturePlan,
  resolves: (host: string) => Promise<boolean>,
): Promise<Array<{ workspace_id: string; host: string }>> {
  const hostOf = (j: CaptureJob) => new URL(j.url).hostname;
  const sites = new Map<string, { workspace_id: string; host: string }>();
  for (const j of plan.jobs) sites.set(`${j.workspace_id} ${hostOf(j)}`, { workspace_id: j.workspace_id, host: hostOf(j) });
  const gone: Array<{ workspace_id: string; host: string }> = [];
  for (const site of sites.values()) {
    const ok = await resolves(site.host).catch(() => true);
    if (!ok) gone.push(site);
  }
  if (gone.length > 0) {
    const out = new Set(gone.map((g) => `${g.workspace_id} ${g.host}`));
    plan.jobs = plan.jobs.filter((j) => !out.has(`${j.workspace_id} ${hostOf(j)}`));
  }
  return gone;
}
