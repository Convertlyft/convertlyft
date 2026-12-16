import { adminRoute } from '../_lib/admin-guard.mjs';
import { WINDOW_DAYS, windowDays } from '../_lib/admin-ops-store.mjs';
import { AdminStoreUnavailable, adminPool } from '../_lib/admin-store.mjs';
import { json } from '../_lib/respond.mjs';
import { MIN_SAMPLES, speedTable } from '../_lib/rum.mjs';

/**
 * GET /api/admin/speed?days=7 — L1 (docs/design/SPEED-SCALE-BUILD.md; master plan
 * 4.2): how fast rooms open for real people, from the dashboard's own timings (0321
 * rum_room_speed, a daily histogram). Per room and kind: the samples in the window and
 * the p75 (the upper edge of the bucket it lands in). Under MIN_SAMPLES a p75 is
 * returned but marked not enough, and the page says "too few" instead of a number.
 * Read only, as cvl_admin. Whole UTC days, from today − days + 1.
 */
export const SOURCE = 'rum_room_speed (the dashboard\'s own room timings, a daily histogram; time from the switch, or from page load, to the room being drawn)';
export const BUDGETS = Object.freeze({ warmMs: 100, coldMs: 1000 }); // master plan Q14, p75

export default adminRoute(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://admin');
  const days = windowDays(url.searchParams.get('days'));
  if (days === null) return json(res, 400, { error: 'bad_window', allowed: WINDOW_DAYS });
  const pool = adminPool();
  if (!pool) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  const { rows } = await pool.query(
    `select room, kind, bucket, sum(n)::int as n, (now() at time zone 'UTC')::date - ($1::int - 1) as from_day, now() as at
       from rum_room_speed
      where day >= (now() at time zone 'UTC')::date - ($1::int - 1)
      group by room, kind, bucket`,
    [days],
  );
  const bounds = rows[0] ?? (await pool.query(`select (now() at time zone 'UTC')::date - ($1::int - 1) as from_day, now() as at`, [days])).rows[0];
  return json(res, 200, {
    at: new Date(bounds.at).toISOString(),
    window: { days, from: String(bounds.from_day instanceof Date ? bounds.from_day.toISOString().slice(0, 10) : bounds.from_day).slice(0, 10) },
    source: SOURCE,
    budgets: BUDGETS,
    minSamples: MIN_SAMPLES,
    rooms: speedTable(rows),
  });
});
