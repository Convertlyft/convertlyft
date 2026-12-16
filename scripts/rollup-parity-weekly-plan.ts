/**
 * CVL-1044: what the weekly parity run reads, and how a difference is named. Pure: no database.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * ~3 GB temporary spills on the production database, 1 read timed out and 3 not compared, and the big-site jobs that
 * [removed when published: a note that named a real site or a private business detail]
 * four endpoints over 7 days and ONE over 30 days, rotating by week: every 30-day read comes round once in four weeks.
 */
/** The reads that take day rows from 7 days on (rollup-read.mjs DAY_READS) and need no parameter but the window. */
export const WEEKLY_ENDPOINTS = ['summary', 'analytics', 'paths', 'pages'] as const;
export type WeeklyEndpoint = (typeof WEEKLY_ENDPOINTS)[number];
export type WeeklyRead = { days: 7 | 30; endpoint: WeeklyEndpoint };

const WEEK_MS = 7 * 86_400_000;
/** Monday 5 Jan 1970 00:00 UTC: weeks are counted from it, so a week turns at Monday 00:00 UTC (a Sunday run is in the week before). */
const FIRST_MONDAY = Date.UTC(1970, 0, 5);
/** Whole weeks since Monday 5 Jan 1970 00:00 UTC. */
export const weekOf = (now: Date) => Math.floor((now.getTime() - FIRST_MONDAY) / WEEK_MS);

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
export function weeklyReads(week: number, site: number): WeeklyRead[] {
  const n = WEEKLY_ENDPOINTS.length;
  return [
    ...WEEKLY_ENDPOINTS.map((endpoint) => ({ days: 7 as const, endpoint })),
    { days: 30 as const, endpoint: WEEKLY_ENDPOINTS[(((week + site) % n) + n) % n]! },
  ];
}

/** Maps whose keys are values (a page, a channel, a device, a country...): their keys are never printed. */
const VALUE_MAPS = new Set(['movesOut', 'channels', 'devices', 'countries', 'browsers', 'oses', 'statusCounts', 'pathTypes', 'groupCounts', 'facts']);
const FIELD = /^[a-z][A-Za-z0-9]{0,39}$/;

/**
 * Each differing leaf as its shape, with how many share it: `slowPages[].channels.<k> ×2`. An index is `[]`; a key under a
 * value-keyed map, or any key that is not a plain field name, is `<k>` and nothing after it is read (a page path can hold
 * dots and brackets). So a value, which can be a URL, is never printed (the detail is posted to the platform errors table).
 */
export function leafShapes(diff: Array<{ path: string }>, max = 8): string {
  const counts = new Map<string, number>();
  for (const { path } of diff) {
    let shape = '';
    let parent = '';
    for (const m of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) {
      const [, name, index] = m;
      // An element of a list is a record: its keys are field names again (channels[].sessions), not a map's values.
      // jsonDiff writes a list's index straight after its name (channels[2]) and a key after a dot as it is: ".[1]x" is a key.
      if (index !== undefined && path[m.index! - 1] !== '.') { shape += '[]'; parent = ''; continue; }
      const masked = index !== undefined || VALUE_MAPS.has(parent) || !(FIELD.test(name!) || (shape === '' && name === '(root)'));
      shape += `${shape ? '.' : ''}${masked ? '<k>' : name}`;
      if (masked) break;
      parent = name!;
    }
    counts.set(shape, (counts.get(shape) ?? 0) + 1);
  }
  const shapes = [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([s, c]) => (c > 1 ? `${s} ×${c}` : s));
  return shapes.length > max ? [...shapes.slice(0, max), `+${shapes.length - max} more`].join(', ') : shapes.join(', ');
}
