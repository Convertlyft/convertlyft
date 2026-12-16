/**
 * CVL-519 slice 2 — the automatic reviews (G1: every site, monthly and weekly). Each run of the site-reviews job
 * queues, for every site that existed for the whole period (added before its first day, so a review never covers
 * days before the site was there; a new site's first review is its first whole week and month):
 *   - the monthly review of the last whole UTC month, and
 *   - the weekly review of the last whole Monday–Sunday (UTC, G8),
 * unless that site already has a review of that kind for exactly those days, in any state. So a run queues
 * nothing twice, a run on Tuesday still queues the week a Monday run missed, and an automatic review that failed
 * is not queued again every five minutes (its retries are the job's, S6). No backfill: only the latest period.
 */
import type { PgDriver } from './driver';

const DAY_MS = 86_400_000;
const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number): string => dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS));

/** The last whole UTC month before `now`. */
export function lastMonth(now: Date): { from: string; to: string } {
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const to = addDays(dayOf(first), -1);
  return { from: `${to.slice(0, 8)}01`, to };
}

/** The last whole Monday–Sunday (UTC) before `now`: on a Sunday it is the week before, its own is not over. */
export function lastWeek(now: Date): { from: string; to: string } {
  const today = dayOf(now);
  const weekday = now.getUTCDay(); // 0 = Sunday
  const sunday = addDays(today, -(weekday === 0 ? 7 : weekday));
  return { from: addDays(sunday, -6), to: sunday };
}

async function queueKind(
  driver: PgDriver,
  kind: 'monthly' | 'weekly',
  period: { from: string; to: string },
  now: Date,
  workspaceId: string | null = null,
): Promise<number> {
  const rows = await driver.query<{ id: string }>(
    `INSERT INTO site_reviews (workspace_id, kind, period_from, period_to, created_at)
     SELECT w.id, $1, $2::date, $3::date, $4::timestamptz FROM workspaces w
      WHERE w.created_at < $5::timestamptz -- added before the period's first day
        AND NOT w.site_reviews_off -- our test and internal sites (0503)
        AND ($6::uuid IS NULL OR w.id = $6::uuid)
        AND NOT EXISTS (SELECT 1 FROM site_reviews r
                         WHERE r.workspace_id = w.id AND r.kind = $1 AND r.period_from = $2::date AND r.period_to = $3::date)
     ON CONFLICT (workspace_id, kind, period_from, period_to) WHERE status <> 'failed' DO NOTHING
     RETURNING id`,
    [kind, period.from, period.to, now.toISOString(), `${period.from}T00:00:00Z`, workspaceId],
  );
  return rows.length;
}

/**
 * G17 from the other side: a member who asks for exactly the dates of the site's due monthly or weekly review
 * before the job has queued it gets that review, queued now as the automatic one, not a second review of the same
 * days. Called by askReview under its per-site lock; the unique key makes a job run at the same moment queue nothing.
 * True when the dates are a due automatic period for this site (queued now or already there).
 */
export async function queueDueFor(driver: PgDriver, workspaceId: string, dates: { from: string; to: string }, now: Date): Promise<boolean> {
  for (const [kind, period] of [['monthly', lastMonth(now)], ['weekly', lastWeek(now)]] as const) {
    if (period.from !== dates.from || period.to !== dates.to) continue;
    await queueKind(driver, kind, period, now, workspaceId);
    return true;
  }
  return false;
}

/** Queue every site's due monthly and weekly review; returns how many of each were queued. */
export async function queueDueReviews(driver: PgDriver, now: Date): Promise<{ monthly: number; weekly: number }> {
  return {
    monthly: await queueKind(driver, 'monthly', lastMonth(now), now),
    weekly: await queueKind(driver, 'weekly', lastWeek(now), now),
  };
}
