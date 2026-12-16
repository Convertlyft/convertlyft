import type { PgDriver } from './driver';

/**
 * Is this workspace recording visits (MCP/API backlog 75)?
 *
 * `cvl_install_verify` said whether the tag sends events and nothing about
 * replays, so "why is there no recording of this visit" had no answer short of
 * opening the dashboard. Two facts answer it: the switch (`replay_enabled`) and
 * whether recordings have actually arrived lately. Recordings with no events
 * (the `session_id` never matched a visit) are counted like any other — this
 * says what was stored, not what is playable.
 */
export const REPLAY_RECENT_DAYS = 7;

export interface ReplayStatus {
  enabled: boolean;
  recordings_last_7_days: number;
  last_recorded_at: string | null;
  /** Switched on AND a recording arrived in the last seven days. */
  recording: boolean;
  note: string;
}

export async function replayStatus(db: PgDriver, workspaceId: string): Promise<ReplayStatus> {
  const rows = await db.query<{ enabled: boolean | null; recent: number; last_at: string | null }>(
    `SELECT (SELECT replay_enabled FROM workspaces WHERE id = $1) AS enabled,
            (SELECT count(*)::int FROM replay_recordings
              WHERE workspace_id = $1 AND last_at >= now() - ($2::int * interval '1 day')) AS recent,
            (SELECT to_char(max(last_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
               FROM replay_recordings WHERE workspace_id = $1) AS last_at`,
    [workspaceId, REPLAY_RECENT_DAYS],
  );
  const row = rows[0] ?? { enabled: false, recent: 0, last_at: null };
  const enabled = row.enabled === true;
  const recording = enabled && row.recent > 0;
  return {
    enabled,
    recordings_last_7_days: row.recent,
    last_recorded_at: row.last_at,
    recording,
    note: !enabled
      ? 'Visit recording is switched off for this site, so no replays are kept. The owner can switch it on in Settings.'
      : recording
        ? 'Visit recording is on and recordings are arriving.'
        : row.last_at === null
          ? 'Visit recording is switched on and no recording has ever arrived. The tag may predate recording, or no visit has been long enough to record yet.'
          : `Visit recording is switched on and no recording has arrived in the last ${REPLAY_RECENT_DAYS} days.`,
  };
}
