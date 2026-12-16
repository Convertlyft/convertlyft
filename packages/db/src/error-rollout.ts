/**
 * The Errors room's rollout note, dismissed (docs/design/errors-room-2026-09-25.md §9.5, Q11; Task 18
 * fix round 1). The note is built from one `error_backfill_runs` row — the workspace's latest run
 * nobody has dismissed (apps/web/errors-sql.mjs) — and "one time" means one time for the WORKSPACE,
 * not for one browser, so the dismissal is written here, with who pressed it.
 *
 * EVERY UNDISMISSED RUN UP TO THE ONE SHOWN is dismissed, not only that one: the room shows the
 * latest UNDISMISSED run, so dismissing just the newest would bring an older run's note back on the
 * next read — on a first backfill followed by a repair run, the old room's headline would reappear.
 * `upTo` is the `ranAt` the room was shown (to the second, as the payload prints it), so a run that
 * landed after the owner read the page is left for them to see. Null dismisses every undismissed run.
 */
import type { PgDriver } from './driver';

/** Returns how many runs this dismissed; zero when there was nothing left to dismiss. */
export async function dismissRollout(
  driver: PgDriver, workspaceId: string, userId: string | null, at: string, upTo: string | null,
): Promise<number> {
  const rows = await driver.query<{ id: string }>(
    `UPDATE error_backfill_runs SET dismissed_at = $3::timestamptz, dismissed_by = $4
      WHERE workspace_id = $1 AND dismissed_at IS NULL
        AND ($2::timestamptz IS NULL OR date_trunc('second', ran_at) <= $2::timestamptz)
      RETURNING id`,
    [workspaceId, upTo, at, userId],
  );
  return rows.length;
}
