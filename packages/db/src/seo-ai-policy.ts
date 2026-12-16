/**
 * THE OWNER'S CONFIRMATION OF HIS AI ACCESS POLICY (S15).
 *
 * He confirms once. He is not asked every week — a Needs-you tile that never
 * goes away is a tile people learn to ignore, and the next one that matters is
 * ignored with it.
 *
 * BUT THE CONFIRMATION IS ABOUT ONE SPECIFIC robots.txt. When that file
 * changes, the policy he agreed to may no longer be the policy in force, and
 * the most common way that happens is somebody else on the team editing it. So
 * it is keyed to the file's fingerprint and a different fingerprint reopens
 * the question — with the screen saying WHY, because "confirm this again" with
 * no reason is what teaches people to click through without reading.
 */

import { createHash } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * The fingerprint of a robots.txt.
 *
 * NORMALISED FIRST: line endings and trailing whitespace change when a file is
 * opened in a different editor, and reopening a confirmed policy because
 * somebody's editor rewrote the newlines would be exactly the false alarm that
 * makes people stop reading these.
 *
 * Case is NOT normalised. `Disallow` and `disallow` are the same directive to
 * a crawler, but a robots.txt whose case changed has been edited, and this
 * question is "has somebody changed this file" rather than "does it parse the
 * same".
 */
export function robotsFingerprint(body: string | null | undefined): string | null {
  if (body == null) return null;
  const normalised = body.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim();
  return createHash('sha256').update(normalised).digest('hex');
}

export interface PolicyAck {
  readonly robotsFingerprint: string;
  readonly acknowledgedAt: string;
  readonly acknowledgedBy: string | null;
}

export async function readPolicyAck(db: PgDriver, workspaceId: string): Promise<PolicyAck | null> {
  const rows = await db.query<{ robots_fingerprint: string; acknowledged_at: string; acknowledged_by: string | null }>(
    `select robots_fingerprint, acknowledged_at::text as acknowledged_at, acknowledged_by
       from seo_ai_policy_ack where workspace_id = $1`,
    [workspaceId],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    robotsFingerprint: row.robots_fingerprint,
    acknowledgedAt: row.acknowledged_at,
    acknowledgedBy: row.acknowledged_by,
  };
}

/**
 * Record a confirmation.
 *
 * REPLACES rather than appends: the question is "is the CURRENT file
 * confirmed", and a history of previously-confirmed files answers a question
 * nobody asks.
 */
export async function acknowledgePolicy(
  db: PgDriver,
  workspaceId: string,
  fingerprint: string,
  by: string | null = null,
): Promise<void> {
  await db.exec(
    `insert into seo_ai_policy_ack (workspace_id, robots_fingerprint, acknowledged_by)
     values ($1, $2, $3)
     on conflict (workspace_id) do update set
       robots_fingerprint = excluded.robots_fingerprint,
       acknowledged_at = now(),
       acknowledged_by = excluded.acknowledged_by`,
    [workspaceId, fingerprint, by],
  );
}
