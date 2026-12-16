import { clientIp, rateLimit } from '../_lib/rate-limit.mjs';
import { json } from '../_lib/respond.mjs';
import { workspacePool } from '../_lib/workspace-key.mjs';

/**
 * CVL-787 VS5 (owner, 3 Nov) and VS5b (4 Nov): the home page's stats card under the hero, which the build writes into
 * the page (scripts/platform-stats-line.mjs). Four admin_platform_counters rows: events and visits (0561), websites and
 * SEO audits (0563); customers' sites only, never lower than before. Read here, server-side, on the request pool: the admin tables stay closed to anon.
 * CVL-820 (owner, 6 Nov): the card is a live ticker (Home Page/site/home.js re-reads this once a minute). Events,
 * websites and audits are read every 5 minutes, visits every hour (0566). Events and visits are served rounded DOWN to
 * the thousand, websites and audits exact, with the time of the newest read. Privacy (owner informed, owner's call):
 * one large customer's traffic now shows per 5 minutes to the nearest 1,000.
 */
export const PLATFORM_STATS_CACHE = 'public, s-maxage=60, stale-while-revalidate=86400';
/** Past the shared cache, per address. The home page re-reads once a minute while it is visible. */
export const PLATFORM_STATS_PER_IP_PER_MIN = 60;
const RATE_STORE = '__cvlPlatformStatsRate__';
const NO_STORE = { 'cache-control': 'no-store' };
/** The card's figures, in its order, their rows, and the step each is rounded down to. */
const METRICS = [['events', 'events_public', 1000], ['visits', 'visits_public', 1000], ['websites', 'websites_public', 1], ['audits', 'audits_public', 1]];

/* [removed when published: a note that named a real site or a private business detail] */
export function floorTo(n, step) {
  const floor = Math.floor(n / step) * step;
  return floor > 0 ? floor : Math.floor(n);
}

/* [removed when published: a note that named a real site or a private business detail] */
export const display = (floor) => `${floor.toLocaleString('en-US')}+`;

const figure = (row, step) => {
  const floor = floorTo(Number(row.value), step);
  return { display: display(floor), floor };
};

export default async function handler(req, res) {
  if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
    return json(res, 405, { error: 'this endpoint answers GET' }, { ...NO_STORE, allow: 'GET' });
  }
  const rl = rateLimit(`platform-stats-ip|${clientIp(req)}`, PLATFORM_STATS_PER_IP_PER_MIN, Date.now(), RATE_STORE);
  if (!rl.ok) return json(res, 429, { error: 'rate limited' }, { ...NO_STORE, 'retry-after': String(rl.retryAfter) });

  let rows;
  try {
    const pool = workspacePool();
    if (!pool) throw new Error('CONVERTLYFT_DB_PASSWORD is not set');
    rows = (await pool.query(
      `select metric, value::text as value, updated_at from admin_platform_counters where metric in ('events_public', 'visits_public', 'websites_public', 'audits_public')`,
    )).rows;
  } catch (cause) {
    console.error('[cvl-platform-stats] read failed:', cause);
    return json(res, 503, { error: 'not available' }, NO_STORE);
  }
  const found = METRICS.map(([, metric]) => rows.find((r) => r.metric === metric));
  // Before the first read (or on a fresh database) there is nothing to say: the page leaves the card out. The
  // card is all four tiles or none.
  if (!found.every((r) => Number(r?.value) > 0)) return json(res, 503, { error: 'not available' }, NO_STORE);
  const times = found.map((r) => new Date(r.updated_at).getTime());
  // as_of: the day of the oldest read, as before; updated_at: the newest read, to the minute ("Updated 14:35 UTC").
  return json(res, 200, { ...Object.fromEntries(METRICS.map(([key, , step], i) => [key, figure(found[i], step)])),
    as_of: new Date(Math.min(...times)).toISOString().slice(0, 10), updated_at: `${new Date(Math.max(...times)).toISOString().slice(0, 16)}Z` },
    { 'cache-control': PLATFORM_STATS_CACHE });
}
