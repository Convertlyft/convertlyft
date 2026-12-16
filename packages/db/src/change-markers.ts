import type { PgDriver } from './driver';

/**
 * CVL-77 / T2 — "I changed something today."
 *
 * The button is the primary path and the reason this table exists. The frozen
 * tracker stamps `release` on every event ONLY when the site sets
 * `data-release` on the script tag, and a site somebody built by describing it
 * to an AI has no build step to put a version there — so the owner-facing
 * answer to "did it help?" cannot depend on it. `syncReleaseMarkers` is the
 * optional automatic path for the repo-connected sites that do set it.
 *
 * The verdict computed against these markers lives in `verdict.ts`.
 */

export type ChangeMarkerSource = 'button' | 'release';

export interface ChangeMarkerRow {
  id: string;
  /** When the change happened, as the owner marked it. */
  marked_at: string;
  /** The owner's own words on a button marker; the release string on a
   *  release marker. Null when the owner said nothing. */
  note: string | null;
  source: ChangeMarkerSource;
}

/** How many characters of note we keep. Long enough for "moved the reviews up
 *  the product page", short enough that the panel row stays a row. */
export const CHANGE_MARKER_NOTE_MAX = 200;

/**
 * How far back `syncReleaseMarkers` looks for a release string it has not seen.
 *
 * Without a floor the CTE re-aggregates every workspace's ENTIRE event history
 * every night to rediscover releases it already has markers for. A release
 * that has been live for a while is not news, and the marker for it was
 * written the first night it appeared.
 *
 * CVL-991: 3 days, not 30. The sync runs every morning, so 3 days covers that
 * [removed when published: a note that named a real site or a private business detail]
 * statement cap every morning (and so wrote no marker at all).
 * ponytail: the ceiling is a gap of more than 3 nights in a row without a run:
 * a release that first appeared inside the gap is then dated from the first day
 * still in the window (late), and one that was replaced again inside the gap is
 * missed. The upgrade is a per-site watermark: scan from the last run that
 * finished for that site. The owner accepted this trade (23 Nov).
 */
export const RELEASE_MARKER_SCAN_DAYS = 3;

const MARKER_COLUMNS =
  `id, to_char(marked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS marked_at, note, source`;

export async function createChangeMarker(
  db: PgDriver,
  workspaceId: string,
  input: {
    markedAt: string;
    note: string | null;
    source: ChangeMarkerSource;
    /**
     * CVL-191 — the proposal this marker belongs to, when the marker was
     * written by the approval queue rather than by the owner's button.
     *
     * `0064` added the column and its partial unique index for CVL-150 and
     * then stopped, because the INSERT that fills it lives here and here was
     * another lane's path. This is that INSERT. It stays OPTIONAL: the two
     * existing callers write owner markers, which have no proposal and are
     * allowed to repeat as often as an owner presses the button.
     */
    proposalId?: string | null;
  },
): Promise<ChangeMarkerRow> {
  const rows = await db.query<ChangeMarkerRow>(
    `INSERT INTO change_markers (workspace_id, marked_at, note, source, proposal_id)
     VALUES ($1, $2::timestamptz, $3, $4, $5)
     RETURNING ${MARKER_COLUMNS}`,
    [workspaceId, input.markedAt, input.note, input.source, input.proposalId ?? null],
  );
  return rows[0]!;
}

/**
 * The marker a proposal wrote, or null. This is the queue adapter's whole
 * view of "vendor" state for a change marker: the vendor is our own table,
 * and the entity is the one row `0064`'s partial unique index allows per
 * (workspace, proposal).
 *
 * Workspace-scoped like every other read here, so a proposal id from another
 * tenant reads as absent rather than as a row.
 */
export async function getChangeMarkerByProposal(
  db: PgDriver,
  workspaceId: string,
  proposalId: string,
): Promise<ChangeMarkerRow | null> {
  const rows = await db.query<ChangeMarkerRow>(
    `SELECT ${MARKER_COLUMNS} FROM change_markers
      WHERE workspace_id = $1 AND proposal_id = $2`,
    [workspaceId, proposalId],
  );
  return rows[0] ?? null;
}

/**
 * Undo: remove the marker a proposal wrote. Returns how many rows went.
 *
 * `0064` chose `on delete set null` so that cleaning up a queue row never
 * erases the record that the site changed on a date. This deletion is the
 * other direction and is not that rewrite: the owner's agent asked for this
 * specific marker to be taken back, and `fix_ledger` keeps `fix_applied` and
 * `fix_reverted` hash-chained either way, so what happened stays readable.
 */
export async function deleteChangeMarkerByProposal(
  db: PgDriver,
  workspaceId: string,
  proposalId: string,
): Promise<number> {
  const rows = await db.query<{ id: string }>(
    `DELETE FROM change_markers
      WHERE workspace_id = $1 AND proposal_id = $2
      RETURNING id`,
    [workspaceId, proposalId],
  );
  return rows.length;
}

/** The workspace's markers, newest first. */
export async function listChangeMarkers(
  db: PgDriver,
  workspaceId: string,
  limit = 10,
): Promise<ChangeMarkerRow[]> {
  return db.query<ChangeMarkerRow>(
    `SELECT ${MARKER_COLUMNS}
     FROM change_markers
     WHERE workspace_id = $1
     ORDER BY marked_at DESC, id ASC
     LIMIT $2::int`,
    [workspaceId, limit],
  );
}

/**
 * The optional automatic path: one marker per release the site has ever
 * stamped on its events, dated from the first event carrying it.
 *
 * Idempotent by the partial unique index migration 0029 adds — running this
 * every night can only ever add releases that are genuinely new, however many
 * times it runs. Release markers and button markers do not compete: a site
 * that sets `data-release` gets both, and the owner's own note is the one that
 * reads like a sentence.
 *
 * Run from the job rather than from ingest deliberately: the ingest path is
 * the hot one, and a per-event lookup to discover a release we have already
 * seen a million times would be paid on every pageview on the internet.
 *
 * `properties.release` IS CLIENT-SUPPLIED and the ingest boundary caps a
 * payload at 64 keys and 16 KB in TOTAL with no per-value limit — so a single
 * ~16 KB string arrives intact and, uncapped here, becomes a panel row title.
 * The note is truncated to the same `CHANGE_MARKER_NOTE_MAX` the button path
 * enforces at its route, which also keeps the value stable across nights so
 * the partial unique index goes on making this idempotent.
 *
 * `asOf` anchors the scan window. It defaults to now for the cron and is
 * passed explicitly by callers that reason about a fixed day.
 */
export async function syncReleaseMarkers(
  db: PgDriver,
  workspaceId: string,
  asOf: string = new Date().toISOString(),
): Promise<number> {
  const rows = await db.query<{ n: number }>(
    `WITH first_seen AS (
       SELECT left(e.properties->>'release', $2::int) AS release, MIN(e.received_at) AS at
       FROM events_v2 e
       WHERE e.workspace_id = $1
         AND e.is_internal = false
         AND e.received_at >= $3::timestamptz - ($4::int * interval '1 day')
         AND e.properties->>'release' IS NOT NULL
         AND e.properties->>'release' <> ''
       GROUP BY 1
     ), inserted AS (
       INSERT INTO change_markers (workspace_id, marked_at, note, source)
       SELECT $1, f.at, f.release, 'release' FROM first_seen f
       ON CONFLICT (workspace_id, note) WHERE source = 'release' DO NOTHING
       RETURNING 1
     )
     SELECT COUNT(*)::int AS n FROM inserted`,
    [workspaceId, CHANGE_MARKER_NOTE_MAX, asOf, RELEASE_MARKER_SCAN_DAYS],
  );
  return rows[0]?.n ?? 0;
}
