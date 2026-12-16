import type { PgDriver } from './driver';
import { NEW_ISSUE_WINDOW_HOURS, type ErrorStateFinding } from './digest';

/**
 * Errors room Task 13 (docs/design/errors-room-2026-09-25.md §12) — the issues in the owner's own code
 * that ESCALATED, or CAME BACK after they were marked fixed, inside the digest's error window. What the
 * `error_escalating` and `error_came_back` alert conditions read (alerts.ts).
 *
 * One of the detectors `digest-detectors.ts` runs. Read-only and side-effect free like the rest of them.
 *
 * READ OFF THE LIFECYCLE'S OWN STATE ROWS, never re-derived: `issue_activity` holds every move the
 * sweep (escalation, the fix verdict) and ingest (a resolved issue seen again) made, stamped with when.
 * One finding per issue per kind, at its latest move in the window — an issue that flapped
 * escalating → ongoing → escalating escalated once, as far as a morning briefing is concerned.
 *
 * ONLY THE SITE'S OWN PROBLEMS (Ruling R9): "your code", not set aside now, not resolved since, not
 * merged away. The issue as it is NOW decides, as it does for the notifier
 * (apps/connect-server/lib/error-notify.ts) and as `newIssues` leaves a resolved issue out: an owner who
 * set it aside or resolved it since has already answered.
 *
 * `asOf` is the window's END, exactly as `newIssues` reads it.
 */
export async function errorStateFindings(
  db: PgDriver,
  workspaceId: string,
  asOf: string,
): Promise<ErrorStateFinding[]> {
  const since = new Date(Date.parse(asOf) - NEW_ISSUE_WINDOW_HOURS * 3_600_000).toISOString();
  const rows = await db.query<{ fingerprint: string; title: string; to_value: string; at: Date | string }>(
    `SELECT DISTINCT ON (a.to_value, a.fingerprint) a.fingerprint, g.title, a.to_value, a.at
     FROM issue_activity a
     JOIN issue_groups g ON g.workspace_id = a.workspace_id AND g.fingerprint = a.fingerprint
     WHERE a.workspace_id = $1 AND a.kind = 'state' AND a.actor = 'system'
       AND a.to_value IN ('escalating', 'regressed')
       AND a.at > $2::timestamptz AND a.at <= $3::timestamptz
       AND g.owner = 'yours' AND g.status NOT IN ('ignored', 'resolved') AND g.merged_into IS NULL
     ORDER BY a.to_value, a.fingerprint, a.at DESC`,
    [workspaceId, since, asOf],
  );
  return rows
    .map((r): ErrorStateFinding => ({
      type: r.to_value === 'escalating' ? 'error_escalating' : 'error_came_back',
      fingerprint: r.fingerprint,
      title: r.title,
      at: new Date(r.at).toISOString(),
      window_end: asOf,
    }))
    // Newest first, as a morning read wants it.
    .sort((a, b) => b.at.localeCompare(a.at) || a.fingerprint.localeCompare(b.fingerprint));
}
