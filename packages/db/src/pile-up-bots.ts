import type { PgDriver } from './driver';

/**
 * CVL-889 S10 (owner 12 Nov 2026: YES; grill part 1: pile-up trigger only) — THE DRY RUN, read-only.
 *
 * THE SHAPE: a visit Home counts (a visit, not internal, not already a likely bot), on desktop, with no engaged time, no
 * result, and one page (entry_path = exit_path: sessions holds no page count, the night study measures how often that is
 * wrong), from a known place: a city, keyed with its country (London GB and London CA are two places).
 *
 * THE TRIGGER, per cell (N, R): for one site, one place and one day of the site's own report zone (as Home counts days,
 * so the before and after the owner reads match Home), n = its shape visits. The place's USUAL is the median of its daily
 * n over the CLEAN days among the BASELINE_DAYS before:
 *   - a day with city data: the site has visits with a city that day. A day before 0375 (city from 2026-10-19 on), or a day
 *     with no visit, says nothing about a place's usual: it is left out, never a 0;
 *   - on which this place was not flagged in this cell (on N and R, or on N alone). A block must never become its own
 *     usual: every day read is judged in order, its baseline included, and a flagged day leaves every later baseline.
 * base_days (on a pile-up) is how many clean days the usual came from. A place-day trips when the place had NO RESULT that
 * day (any device) and
 *   - with THIN_BASE_DAYS or more clean days: n >= N and n >= R x max(usual, 1);
 *   - with fewer (no usual to judge against): n >= N and at least X of the place's desktop visits that day are of the
 *     shape, counted apart (`n_only`), never folded into `flag`, and listed in `n_only_places`. So a block as old as the
 *     city data stays caught, and a busy place with no history and real desktop visitors does not.
 * Only that place-day's shape visits would be flagged; a lone visit of the same shape never is.
 *
 * The owner's pick (16 Nov 2026, grill Q12) is RULE: N 100, R 10, X 0.9. GRID stays for the record. The run counts
 * what every cell would flag and nothing else. It writes nothing (each read is its own READ ONLY transaction under an 8 s
 * statement_timeout) and no visit id leaves the database. A day that could not be read is named in `unread`, never counted
 * as zero; the marking days it would feed are named in `incomplete`.
 */
export const GRID = { N: [50, 100, 200, 500], R: [5, 10, 20] } as const;
/** The owner's pick from the dry run (16 Nov 2026, grill Q12). X: the shape share of the desktop visits, for places with no usual. */
export const RULE = { N: 100, R: 10, X: 0.9 } as const;
export const BASELINE_DAYS = 28;
/** Fewer base days than this: judged on N and X (proposal 12 Nov; the owner's X was asked on it). */
export const THIN_BASE_DAYS = 7;
export const READ_TIMEOUT = '8s';

export const SHAPE = `s.entry_device = 'desktop' and coalesce(s.engaged_ms, 0) = 0 and not s.converted
                     and s.entry_path is not distinct from s.exit_path`;

/** The site's report zone (0323), as Home reads it. */
export const ZONE = '(select w.report_timezone from workspaces w where w.id = $1)';

/** One site's day in `zone` (SQL), by place: $1 site, $2 the day. Every visit Home counts is in exactly one row (no city too). */
export const cityDaySql = (zone: string) => `select s.country, s.city,
  count(*) filter (where ${SHAPE})::int as shape,
  count(*) filter (where s.entry_device = 'desktop')::int as desktop,
  count(*) filter (where ${SHAPE} and coalesce(s.event_count, 0) <= 2)::int as shape_le2,
  count(*)::int as visits, count(*) filter (where s.converted)::int as results
from sessions s
where s.workspace_id = $1
  and s.started_at >= ($2::date)::timestamp at time zone ${zone}
  and s.started_at <  ($2::date + 1)::timestamp at time zone ${zone}
  and not s.is_internal and s.is_visit and not s.likely_bot
group by s.country, s.city`;
/** The site's report day, as Home counts it (the dry run). */
export const CITY_DAY_SQL = cityDaySql(ZONE);

export interface CityRow { country: string | null; city: string | null; shape: number; desktop: number; shape_le2: number; visits: number; results: number }
export type Read = (sql: string, params: unknown[]) => Promise<CityRow[]>;

const DAY_MS = 86_400_000;
export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
export const daysOf = (from: string, to: string) =>
  Array.from({ length: (Date.parse(to) - Date.parse(from)) / DAY_MS + 1 }, (_, i) => addDays(from, i));

/** The median of the values, the mean of the middle two when even. */
export function median(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length === 0 ? 0 : v.length % 2 ? v[m]! : (v[m - 1]! + v[m]!) / 2;
}

/** The trigger, one cell, with the usual known from base_days days; `desktop` is the place's desktop visits that day. */
export const trips = (n: number, base: number, results: number, N: number, R: number, baseDays = BASELINE_DAYS, desktop = n) =>
  results === 0 && n >= N && (baseDays < THIN_BASE_DAYS ? n >= RULE.X * desktop : n >= R * Math.max(base, 1));

export const cellKey = (N: number, R: number) => `N${N}_R${R}`;

export interface SiteDay {
  day: string;
  /** The visits Home counts that day (the site's report day), and their results. */
  visits: number; results: number;
  /** The site's days with city data in the 28 before. */
  base_days: number;
  /** Per cell, the visits flagged on N and R (places with THIN_BASE_DAYS or more base days). */
  flag: Record<string, number>;
  /** Per cell, the visits flagged on N and X (places with fewer base days): apart, never in `flag`. */
  n_only: Record<string, number>;
}
export interface PileUp {
  day: string; country: string | null; city: string; n: number; n_le2: number; base: number; base_days: number; ratio: number; city_visits: number;
}
/** Bands of a place-day's share of desktop visits that were empty one-page visits: output only (they helped pick X). */
export const SHARE_BANDS = ['<0.5', '0.5-0.8', '0.8-0.9', '0.9-0.95', '0.95-0.99', '>=0.99'] as const;
const BAND_FLOORS = [0.5, 0.8, 0.9, 0.95, 0.99];
/** The band of shape / desktop, from the exact share (an edge belongs to the upper band); no desktop visit is '<0.5'. */
export const bandOf = (shape: number, desktop: number) =>
  SHARE_BANDS[desktop ? BAND_FLOORS.filter((f) => shape >= f * desktop).length : 0]!;
export const shareBands = (places: ReadonlyArray<{ shape: number; desktop: number }>) => {
  const out = Object.fromEntries(SHARE_BANDS.map((b) => [b, 0])) as Record<(typeof SHARE_BANDS)[number], number>;
  for (const p of places) out[bandOf(p.shape, p.desktop)] += 1;
  return out;
};

export interface NOnlyPlace {
  day: string; country: string | null; city: string; visits: number; shape: number; desktop: number; share: number; results: number;
  clean_days: number;
}
export interface SiteDryRun {
  site: string;
  days: SiteDay[];
  /** The loosest cell's pile-ups judged on N and R on the marking days, biggest first, at most 10. */
  top: PileUp[];
  /** Every one of the loosest cell's pile-ups judged on N and R: the night study's groups. */
  pileups: PileUp[];
  /** The loosest cell's places flagged on N and X (fewer than THIN_BASE_DAYS clean days), per marking day. */
  n_only_places: NOnlyPlace[];
  /** How many of those place-days fall in each share band. */
  n_only_share_bands: Record<(typeof SHARE_BANDS)[number], number>;
  unread: Array<{ day: string; reason: 'too_slow' | 'stopped' }>;
  /** Marking days left out because a day they need (their own or a baseline day) was not read. */
  incomplete: string[];
}

const tooSlow = (err: unknown) => (err as { code?: string })?.code === '57014' || /statement timeout/.test((err as Error)?.message ?? '');
const placeKey = (r: Pick<CityRow, 'country' | 'city'>) => `${r.country ?? ''}\u0000${r.city}`;

/**
 * One site, the marking days from..to and the BASELINE_DAYS before, one day at a time. A read is not started after
 * `stopAt` (the slot's hard stop): that day is named 'stopped'. `cells` (default GRID) are judged, the first one the
 * loosest (top, pileups, n_only_places); `sql` (default CITY_DAY_SQL) is the day read.
 */
export async function dryRunSite(read: Read, site: string, from: string, to: string,
  opts: { stopAt?: number; now?: () => number; cells?: ReadonlyArray<{ N: number; R: number }>; sql?: string } = {}): Promise<SiteDryRun> {
  const now = opts.now ?? Date.now;
  const all = daysOf(addDays(from, -BASELINE_DAYS), to);
  const byDay = new Map<string, Map<string, CityRow>>();
  const unread: SiteDryRun['unread'] = [];
  for (const day of all) {
    if (opts.stopAt !== undefined && now() > opts.stopAt) { unread.push({ day, reason: 'stopped' }); continue; }
    try {
      const rows = await read(opts.sql ?? CITY_DAY_SQL, [site, day]);
      // Every row its own key: (US, no city) and (GB, no city) are two rows of the day's totals.
      byDay.set(day, new Map(rows.map((r) => [placeKey(r), r])));
    } catch (err) {
      if (!tooSlow(err)) throw err;
      unread.push({ day, reason: 'too_slow' });
    }
  }
  const geo = (day: string) => [...(byDay.get(day)?.values() ?? [])].some((r) => r.city !== null);
  const cells = (opts.cells ?? GRID.N.flatMap((N) => GRID.R.map((R) => ({ N, R })))).map((c) => ({ ...c, key: cellKey(c.N, c.R) }));
  // Per cell, the place-days already flagged: they leave every later baseline of that place in that cell.
  const tripped = new Map(cells.map((c) => [c.key, new Set<string>()]));
  const loose = cells[0]!.key;
  const days: SiteDay[] = [];
  const top: PileUp[] = [];
  const nOnlyPlaces: NOnlyPlace[] = [];
  const incomplete: string[] = [];
  for (const day of all) {
    const marking = day >= from;
    const window = daysOf(addDays(day, -BASELINE_DAYS), addDays(day, -1)).filter((d) => d >= all[0]!);
    if (!byDay.has(day) || (marking && window.some((d) => !byDay.has(d)))) {
      if (marking) incomplete.push(day);
      continue;
    }
    const geoDays = window.filter(geo);
    const out: SiteDay = { day, visits: 0, results: 0, base_days: geoDays.length, flag: {}, n_only: {} };
    for (const c of cells) { out.flag[c.key] = 0; out.n_only[c.key] = 0; }
    for (const r of byDay.get(day)!.values()) {
      out.visits += r.visits;
      out.results += r.results;
      if (r.city === null) continue;
      const k = placeKey(r);
      for (const c of cells) {
        const used = geoDays.filter((d) => !tripped.get(c.key)!.has(`${d}\u0000${k}`));
        const base = median(used.map((d) => byDay.get(d)?.get(k)?.shape ?? 0));
        if (!trips(r.shape, base, r.results, c.N, c.R, used.length, r.desktop)) continue;
        tripped.get(c.key)!.add(`${day}\u0000${k}`);
        if (!marking) continue;
        if (used.length < THIN_BASE_DAYS) {
          out.n_only[c.key]! += r.shape;
          if (c.key === loose) {
            nOnlyPlaces.push({ day, country: r.country, city: r.city, visits: r.visits, shape: r.shape, desktop: r.desktop,
              share: r.desktop ? Math.round((r.shape / r.desktop) * 1000) / 1000 : 0, results: r.results, clean_days: used.length });
          }
          continue;
        }
        out.flag[c.key]! += r.shape;
        if (c.key === loose) {
          top.push({ day, country: r.country, city: r.city, n: r.shape, n_le2: r.shape_le2, base, base_days: used.length,
            ratio: Math.round((r.shape / Math.max(base, 1)) * 10) / 10, city_visits: r.visits });
        }
      }
    }
    if (marking) days.push(out);
  }
  top.sort((a, b) => b.n - a.n || (a.day < b.day ? -1 : 1) || String(a.country).localeCompare(String(b.country)));
  nOnlyPlaces.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : b.shape - a.shape));
  return { site, days, top: top.slice(0, 10), pileups: [...top], n_only_places: nOnlyPlaces,
    n_only_share_bands: shareBands(nOnlyPlaces), unread, incomplete };
}

/** The read the run uses: each day its own READ ONLY transaction under READ_TIMEOUT. */
export const readOnly = (driver: PgDriver): Read => (sql, params) => driver.transaction(async (tx) => {
  await tx.exec('set transaction read only');
  await tx.exec(`select set_config('statement_timeout', '${READ_TIMEOUT}', true)`);
  return tx.query<CityRow>(sql, params);
});

/**
 * THE NIGHT SLOT (Orch, 12 Nov), one rule: a run may START 02:00–03:30 UTC (slotOpen); 03:45 UTC that night is the hard
 * stop (slotStop): no new read starts after it, and the days left are named 'stopped'.
 */
export const slotOpen = (now: Date) => {
  const m = now.getUTCHours() * 60 + now.getUTCMinutes();
  return m >= 120 && m < 210;
};
export const slotStop = (now: Date) => Date.parse(`${now.toISOString().slice(0, 10)}T03:45:00Z`);
