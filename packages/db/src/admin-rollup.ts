import type { PgDriver } from './driver';

/**
 * The admin console's UTC hourly rollup (admin module A5, migration 0257): one call per
 * pass of the existing 5-minute rollup job (scripts/rollup-cron.ts), as cvl_cron,
 * which may EXECUTE admin_rollup_pass() and touch none of its tables.
 *
 * A pass re-rolls the UTC hours from the watermark (less five minutes) to now, at most
 * `maxHours` of them, then the lifetime counters and the people mirror. `hoursRolled` 0
 * means another pass or the one-time backfill held the lock; the next tick catches up.
 */
export const ADMIN_ROLLUP_MAX_HOURS = 48;

export interface AdminRollupResult {
  hoursRolled: number;
  rowsUpserted: number;
  watermark: string | null;
}

export async function runAdminRollup(db: PgDriver, maxHours: number = ADMIN_ROLLUP_MAX_HOURS): Promise<AdminRollupResult> {
  const [row] = await db.query<{ hours_rolled: number; rows_upserted: string | number; watermark: Date | string | null }>(
    'select hours_rolled, rows_upserted, watermark from admin_rollup_pass($1)',
    [maxHours],
  );
  const wm = row?.watermark ?? null;
  return {
    hoursRolled: Number(row?.hours_rolled ?? 0),
    rowsUpserted: Number(row?.rows_upserted ?? 0),
    watermark: wm === null ? null : new Date(wm).toISOString(),
  };
}
