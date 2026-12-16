import type { PgDriver } from './driver';

/**
 * CVL-388 CVA-6: a history rewrite (the errors backfill, a session relabel) changes rows the rollup writer has
 * already folded, and the writer never re-reads an in-place UPDATE, so the site's rollups must be rebuilt.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * the off-peak window, 02:00–04:00 UTC. Inside it the request is -1 (rebuild on the next run, as form-kind
 * asks); outside it -2, a PENDING rebuild the writer (apps/web/rollup-writer.mjs) honours only in the window.
 * A -1 already there is never weakened to -2.
 */
export const REBUILD_NOW = -1;
export const REBUILD_PENDING = -2;

export const offPeak = (now = new Date()): boolean => now.getUTCHours() >= 2 && now.getUTCHours() < 4;

/** One rollup version column's SET, by that rule, over the row's own value: -1 inside the window, -2 outside, and a -1
 *  already there kept. SQL, so a rewrite can ask inside its own statement (form-kind.ts's backfills, CVL-642). */
export const rebuildSet = (col: string, now = new Date()): string =>
  `${col} = case when ${col} = ${REBUILD_NOW} then ${REBUILD_NOW} else ${offPeak(now) ? REBUILD_NOW : REBUILD_PENDING} end`;

export async function requestRebuild(
  db: Pick<PgDriver, 'exec'>,
  workspaceId: string,
  opts: { sessions?: boolean; now?: Date } = {},
): Promise<void> {
  await db.exec(
    `UPDATE rollup_state SET ${rebuildSet('events_v', opts.now)}${opts.sessions ? `, ${rebuildSet('sessions_v', opts.now)}` : ''} WHERE workspace_id = $1`,
    [workspaceId],
  );
  // CVL-388 S17: the site's funnels counted once a day (funnel_daily) are derived from the rewritten rows too.
  // Deleting them is the honest "pending": readers find days missing and count live (S16's size guard), and the
  // nightly funnel-daily job builds the missing days again. Correct at any hour, no marker to race for.
  await db.exec('DELETE FROM funnel_daily WHERE workspace_id = $1', [workspaceId]);
}
