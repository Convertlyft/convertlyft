import { adminRoute } from '../_lib/admin-guard.mjs';
import { ingestionData } from '../_lib/admin-reporting.mjs';
import { intParam, urlOf } from '../_lib/admin-route-helpers.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * Tab 6, Ingestion health (decisions doc §1.1, §5, R19).
 *   GET /api/admin/ingestion?days=30&tz=UTC
 * Events per day in the chosen zone, summed from the UTC hourly rollup: exact for any
 * zone whose offset is a whole number of hours, labelled approximate otherwise.
 * Silent trackers use install-verify's rule ('silent_for_a_day': events before, none in
 * the last 24 hours); paused sites are the ones with ingest_disabled_at set.
 */

/** A zone the runtime knows, else UTC. */
export function safeZone(zone) {
  if (typeof zone !== 'string' || zone.length === 0 || zone.length > 64) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: zone });
    return zone;
  } catch {
    return 'UTC';
  }
}

/** UTC offset in minutes of `zone` at `at`. */
export function offsetMinutes(zone, at) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(at).map((x) => [x.type, x.value]));
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  return Math.round((local - Math.floor(at.getTime() / 60000) * 60000) / 60000);
}

/* [removed when published: a note that named a real site or a private business detail] */
export function zoneIsWholeHour(zone, now = new Date()) {
  const half = 182 * 86400000;
  return [now, new Date(now.getTime() - half), new Date(now.getTime() + half)].every((t) => offsetMinutes(zone, t) % 60 === 0);
}

export default adminRoute(async (req, res) => {
  const url = urlOf(req);
  const days = intParam(url, 'days', 30, 400);
  const zone = safeZone(url.searchParams.get('tz') ?? 'UTC');
  const d = await ingestionData({ days, zone });
  return json(res, 200, {
    zone,
    zoneExact: zoneIsWholeHour(zone),
    days,
    window: `last ${days} days in ${zone}`,
    source: 'admin_hourly (UTC hourly rollup of events_v2), workspaces.ingest_disabled_at',
    series: d.series,
    sites: d.sites,
    silent: d.sites.filter((s) => s.silent).length,
    neverReceived: d.sites.filter((s) => s.never_received).length,
    paused: d.sites.filter((s) => s.ingest_disabled_at).length,
    state: d.state,
    rollup: d.rollup,
  });
});
