// CVL-388 S2-1: a time a person reads, in the site's report zone (0323). A sentence built here also
// [removed when published: a note that named a real site or a private business detail]
import { REPORT_ZONE_SQL } from './report-tz-sql.mjs';
import { zoneIso, zoneWords } from './src/dashboard/internals/reportZone.js';

export async function siteZone(pool, ws) {
  const { rows } = await pool.query(REPORT_ZONE_SQL, [ws]);
  return rows?.[0]?.tz ?? 'UTC';
}

/* [removed when published: a note that named a real site or a private business detail] */
export const siteClock = (at, zone) => `${zoneIso(new Date(at).getTime(), zone).slice(11, 16)} ${zoneWords(zone)}`;

/** The next UTC midnight (when a UTC-day count starts again), on the site's clock. */
export function nextUtcMidnight(zone, now = new Date()) {
  const d = new Date(now);
  d.setUTCHours(24, 0, 0, 0);
  return siteClock(d, zone);
}
