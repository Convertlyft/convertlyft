// CVL-1046 (owner Q111, 29 Nov: "fix, then rebuild night"): one night's rebuild of the built days' move rows.
// DAY_BUILD_SQL now keeps a move's day-row k3 as days on (rollup-day.mjs K3). A day built before that keeps the hours, so
// a 7-day-or-longer read whose last day it is counts the moves across that midnight. This rebuilds the move rows of every
// built day from its hours with the live build statement, and touches no other grain, no state row and no mark.
import { DAY_BUILD_SQL, DAY_BUILD_TIMEOUT_MS } from './rollup-day.mjs';

const ANCHOR = 'join rollup_hour r on r.workspace_id = $1 and ';
if (DAY_BUILD_SQL.split(ANCHOR).length !== 2) throw new Error('rollup-day-moves-rebuild: DAY_BUILD_SQL changed shape');
/** DAY_BUILD_SQL for the move grain only: $1 the site, $2 local midnights (timestamp[]), $3 the zone. */
export const MOVE_BUILD_SQL = DAY_BUILD_SQL.replace(ANCHOR, `${ANCHOR}r.grain = 'move' and `);
export const MOVE_DELETE_SQL = `delete from rollup_local_day where workspace_id = $1 and zone = $3 and hour = any ($2::timestamp[]) and grain = 'move'`;

/**
 * Read only. Site $1's built days that hold move rows, newest first: the day, its move rows, and how many of them are
 * in the old form (a k3 that is not 12 more than a whole number of days). `hourRows` is the move hours the rebuild reads.
 * One statement per site, so each has its own statement_timeout and --workspace / --except narrow the read itself.
 */
export const MOVE_SITES_SQL = 'select workspace_id::text ws, zone from rollup_local_day_state where days_hi is not null order by 1';
export const MOVE_DAYS_SQL = `select d.hour::text m, count(*)::int rows, count(*) filter (where (d.k3::int - 12) % 24 <> 0)::int old
  from rollup_local_day_state s join rollup_local_day d on d.workspace_id = s.workspace_id and d.zone = s.zone
    and d.grain = 'move' and d.hour < s.days_hi
  where s.workspace_id = $1
  group by 1 order by 1 desc`;
const HOUR_ROWS_SQL = `select count(*)::int n from rollup_hour where workspace_id = $1 and grain = 'move' and hour >= $2::timestamp
  and hour < (select days_hi from rollup_local_day_state where workspace_id = $1)`;

/** The plan: [{ ws, zone, days: [{ m, rows, old }] newest first, rows, old, hourRows }], by site id. */
export async function moveRebuildPlan(driver, { only = /** @type {string | null} */ (null), except = /** @type {string[]} */ ([]) } = {}) {
  const sites = [];
  for (const { ws, zone } of await driver.query(MOVE_SITES_SQL)) {
    if ((only && ws !== only) || except.includes(ws)) continue;
    const days = await driver.query(MOVE_DAYS_SQL, [ws]);
    if (!days.length) continue;
    const hourRows = (await driver.query(HOUR_ROWS_SQL, [ws, days.at(-1).m]))[0]?.n ?? 0;
    sites.push({ ws, zone, days, rows: days.reduce((n, d) => n + d.rows, 0), old: days.reduce((n, d) => n + d.old, 0), hourRows });
  }
  return sites;
}

/**
 * Whether the live writer already builds the fix: the site with the most move rows has a newest built day of at least
 * `min` move rows, none of them in the old form. A day the writer built before the release is in the old form.
 */
export function writerBuildsFix(plan, min = 20) {
  const big = [...plan].sort((a, b) => b.rows - a.rows || (a.ws < b.ws ? -1 : 1))[0];
  const newest = big?.days[0];
  return Boolean(newest && newest.rows >= min && newest.old === 0);
}

/**
 * Rebuild site `ws`'s move rows of `days` (local midnights, newest first) in `zone`, one day per transaction under the
 * [removed when published: a note that named a real site or a private business detail]
 * `lockWaitMs` apart, then the site stops ('busy'); no day is started at or after `deadline` ('deadline'). A day that is
 * no longer a built day in this zone (the writer changed the site's zone or moved days_hi back) throws, and so does any
 * statement error: nothing of that day is written, and the caller stops.
 */
export async function rebuildSiteMoves(driver, ws, zone, days, { deadline, lockWaitMs = 30_000, tries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const out = { rebuilt: 0, rows: 0, maxMs: 0, stopped: null };
  for (const m of days) {
    if (!(Date.now() < deadline)) return { ...out, stopped: 'deadline' };
    let rows = null;
    for (let k = 0; k < tries && rows === null; k++) {
      if (k) await sleep(lockWaitMs);
      const started = Date.now();
      rows = await driver.transaction(async (t) => {
        const [l] = await t.query(`select pg_try_advisory_xact_lock(hashtext('cvl_rollup_day'), hashtext($1)) ok`, [ws]);
        if (!l?.ok) return null;
        await t.exec(`set local statement_timeout = '${DAY_BUILD_TIMEOUT_MS}ms'`);
        const [st] = await t.query(`select zone, $3::timestamp < days_hi built from rollup_local_day_state where workspace_id = $1 and zone = $2`, [ws, zone, m]);
        if (!st?.built) throw new Error(`rollup-day-moves-rebuild: ${ws.slice(0, 8)} ${m} is not a built day in ${zone}`);
        await t.exec(MOVE_DELETE_SQL, [ws, [m], zone]);
        await t.exec(MOVE_BUILD_SQL, [ws, [m], zone]);
        const [c] = await t.query(`select count(*)::int n from rollup_local_day where workspace_id = $1 and zone = $2 and hour = $3::timestamp and grain = 'move'`, [ws, zone, m]);
        return c.n;
      });
      if (rows !== null) out.maxMs = Math.max(out.maxMs, Date.now() - started);
    }
    if (rows === null) return { ...out, stopped: 'busy' };
    out.rebuilt += 1;
    out.rows += rows;
  }
  return out;
}
