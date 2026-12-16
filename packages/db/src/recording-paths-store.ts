/**
 * Q51 — the one write behind "Pages to mask / skip in recordings": the
 * Settings section (via /connect/recording-paths), the REST route and the MCP
 * tool `cvl_set_recording_paths` all call `setRecordingPaths`.
 *
 * WHERE IT GOES: `workspaces.tracker_config.mask_paths` / `.skip_paths`, the
 * keys the tag reads (packages/tracker/src/tracker.ts, CVL-357). The column
 * also carries swaps and the capture flags, so only these two keys are
 * replaced, never the column; an empty list removes its key, so a site with
 * nothing set ships no bytes for it.
 *
 * HOW IT REACHES A BROWSER: the serve route (`/k/<key>/tracker.js`,
 * .archive/web/app/api/public/tracker/route.ts) bakes `tracker_config` into
 * the tag on every uncached request, and its CDN copy is tagged
 * `cvl-tag-<workspace>`. A save ends in `purgeTrackerCache`, as a swap save
 * does, so the next page view is served the new lists.
 *
 * A PREVIEW UNLESS `confirm: true`: what would be saved, and which of the
 * site's known pages each pattern matches. Nothing is written without it.
 */
import type { PgDriver } from './driver';
import { purgeTrackerCache } from './cdn-purge';
import { checkPatterns, matchPreview, RECORDING_PATH_KINDS, type PatternMatches, type RecordingPathKind } from './recording-paths';

type Db = Pick<PgDriver, 'query'>;

export type RecordingPaths = Record<RecordingPathKind, string[]>;

/** How many known pages the preview matches against. */
export const KNOWN_PAGES_LIMIT = 1000;

const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export async function readRecordingPaths(db: Db, workspaceId: string): Promise<RecordingPaths> {
  const [row] = await db.query<{ tracker_config: Record<string, unknown> | null }>(
    'SELECT tracker_config FROM workspaces WHERE id = $1',
    [workspaceId],
  );
  const cfg = row?.tracker_config ?? {};
  return { mask_paths: listOf(cfg.mask_paths), skip_paths: listOf(cfg.skip_paths) };
}

/**
 * The site's known pages: paths visitors reached in the last 30 days (most
 * visited first), then pages our crawler found that nobody reached. A path
 * holding `*` is a page already masked — its pattern, not a page — and is left out.
 */
export async function knownPaths(db: Db, workspaceId: string): Promise<string[]> {
  // CVL-397: raw page views only for the hours the rollup has not reached (2 days of them took 13.7 s on a big
  // site; 4 ms from the rollup's newest hour). Its own query so the bound reaches the index as a value.
  const [bound] = await db.query<{ since: Date | string }>(
    `SELECT greatest(now() - interval '2 days', max(hour) AT TIME ZONE 'UTC') AS since
       FROM rollup_hour WHERE workspace_id = $1 AND grain = 'path'`,
    [workspaceId],
  );
  const [seen, crawled] = await Promise.all([
    db.query<{ path: string }>(
      `WITH s AS (
         SELECT k1 AS path, m AS n FROM rollup_hour -- K4: the hourly rollup, UTC hours from the same UTC date
          WHERE workspace_id = $1 AND grain = 'path' AND m > 0 AND k1 IS NOT NULL AND hour >= (current_date - 30)::timestamp
         UNION ALL
         SELECT path, 1 FROM events_v2
          WHERE workspace_id = $1 AND event_key = 'pageview' AND NOT is_internal AND path IS NOT NULL
            AND occurred_at >= $3::timestamptz
       )
       SELECT path FROM s WHERE left(path, 1) = '/' AND strpos(path, '*') = 0
        GROUP BY path ORDER BY sum(n) DESC, path LIMIT $2`,
      [workspaceId, KNOWN_PAGES_LIMIT, bound!.since],
    ),
    db.query<{ url: string }>('SELECT url FROM page_types WHERE workspace_id = $1 ORDER BY url LIMIT $2', [
      workspaceId,
      KNOWN_PAGES_LIMIT,
    ]),
  ]);
  const out = new Set(seen.map((r) => r.path));
  for (const { url } of crawled) {
    if (out.size >= KNOWN_PAGES_LIMIT) break;
    try {
      out.add(new URL(url).pathname);
    } catch {
      /* not an address: not a page */
    }
  }
  return [...out];
}

export interface SetRecordingPathsInput {
  /** Omitted keeps the saved list; [] clears it. */
  mask_paths?: unknown;
  skip_paths?: unknown;
  confirm?: boolean;
}

export interface SetRecordingPathsBody {
  status: 'preview' | 'saved';
  mask_paths: string[];
  skip_paths: string[];
  before: RecordingPaths;
  changed: boolean;
  known_pages: number;
  matches: Record<RecordingPathKind, PatternMatches[]>;
  message: string;
}

export type SetRecordingPathsResult =
  | { status: 200; body: SetRecordingPathsBody }
  | { status: 400; body: { error: 'invalid_patterns'; field: RecordingPathKind; message: string } };

export async function setRecordingPaths(
  db: Db,
  workspaceId: string,
  input: SetRecordingPathsInput,
): Promise<SetRecordingPathsResult> {
  const before = await readRecordingPaths(db, workspaceId);
  const next: RecordingPaths = { ...before };
  for (const kind of RECORDING_PATH_KINDS) {
    if (input[kind] === undefined) continue;
    const checked = checkPatterns(input[kind], kind);
    if (!checked.ok) return { status: 400, body: { error: 'invalid_patterns', field: kind, message: checked.error } };
    next[kind] = checked.patterns;
  }
  const changed = RECORDING_PATH_KINDS.some((k) => next[k].join('\n') !== before[k].join('\n'));
  const known = await knownPaths(db, workspaceId);
  const matches = {
    mask_paths: matchPreview(next.mask_paths, known),
    skip_paths: matchPreview(next.skip_paths, known),
  };
  const base = { ...next, before, changed, known_pages: known.length, matches };

  if (input.confirm !== true) {
    return {
      status: 200,
      body: {
        ...base,
        status: 'preview',
        message: changed
          ? 'Nothing is saved yet. Send the same lists with confirm: true to save them.'
          : 'These are the saved lists. Nothing would change.',
      },
    };
  }

  if (changed) {
    const set: Record<string, string[]> = {};
    for (const kind of RECORDING_PATH_KINDS) if (next[kind].length) set[kind] = next[kind];
    // Only these two keys move: swaps and the capture flags share the column.
    await db.query(
      `UPDATE workspaces
          SET tracker_config = nullif((coalesce(tracker_config, '{}'::jsonb) - 'mask_paths' - 'skip_paths') || $2::jsonb, '{}'::jsonb)
        WHERE id = $1`,
      [workspaceId, JSON.stringify(set)],
    );
    // The CDN copy of the tag goes now, so the next page view is served these lists.
    await purgeTrackerCache(workspaceId);
  }
  return {
    status: 200,
    body: {
      ...base,
      status: 'saved',
      message: changed
        ? 'Saved. Your site uses these from its next page view, where its tag is loaded from your own tag address.'
        : 'Nothing changed: these lists were already saved.',
    },
  };
}
