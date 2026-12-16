import type { PgDriver } from './driver';
import type { ChannelReauthFinding } from './digest';

/**
 * CVL-127 / Connect S5 — the broken-channel detector (PRD CVL-122 story 22).
 *
 * A channel in needs_reauth has POSITIVELY stopped accepting our access
 * (vault classification or reconciliation saw it — never a default bucket),
 * so naming it is stating a stored fact, not a judgement: no thresholds, no
 * baselines. Never-connected and cleanly disconnected channels are NOT
 * findings — "we cannot measure this yet" is operator-report wording, and a
 * digest line exists only for something that broke.
 *
 * Environment is deliberately not filtered: v1 runs one Pipedream
 * environment at a time, and a needs_reauth row in either is a channel the
 * tenant believes is connected and is not.
 */
export async function channelReauthFindings(
  db: PgDriver,
  workspaceId: string,
): Promise<ChannelReauthFinding[]> {
  const rows = await db.query<{ provider: string }>(
    `SELECT provider FROM connections
      WHERE workspace_id = $1 AND status = 'needs_reauth'
      ORDER BY provider ASC`,
    [workspaceId],
  );
  return rows.map((r) => ({ type: 'channel_reauth', provider: r.provider }));
}
