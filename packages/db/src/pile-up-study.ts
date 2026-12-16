import { GRID, RULE, type Read, SHAPE, ZONE, dryRunSite, trips } from './pile-up-bots';

/**
 * CVL-889 S10 — THE NIGHT STUDY (plan: CVL-889 comment vncl45flf0hnjdrf94ctsqgb, section 4), read-only. Is there a second
 * signal for the SPREAD-OUT part: empty one-page desktop visits that are not in a pile-up?
 *
 * For one site and a few of its report days, three groups of desktop visits Home counts:
 *   pileup   the shape visits (pile-up-bots.ts SHAPE) of the places (country and city) the dry run flagged that day, on
 *            N and R or on N and X, in its loosest cell, that also meet STUDY_CELL's N (and its R, when judged on R);
 *   spread   the shape visits of every other place (and of no city);
 *   engaged  visits with any engaged time: the control.
 * Each group is a sample of at most `sample` visits (ordered by md5 of the session id, so a re-run reads the same ones).
 * For each, its FIRST page view: browser, browser and major, OS and version, screen, viewport, language, the tracker's
 * bot-signal mask (_bsm) and the server's score (_bs), and its page-view count (1, 2, 3+: is "entry = exit" one page?).
 *
 * OUT: counts and shares only, per day and group, the top TOP values of each signal. No session or visitor id, no IP and
 * no page text leaves the database. A signal common in `spread` and in `pileup` and near 0 in `engaged` is a candidate;
 * any rule built on it is the owner's own decision. A read refused for time, or not started before `stopAt`, is named.
 */
/** The owner's pick (pile-up-bots.ts RULE). */
export const STUDY_CELL = { N: RULE.N, R: RULE.R } as const;
export const SAMPLE = 2000;
export const TOP = 10;
export const GROUPS = ['pileup', 'spread', 'engaged'] as const;
export type Group = (typeof GROUPS)[number];
/** What the pileup group is, written into the output so it is not read as STUDY_CELL's own count. */
export const PILEUP_GROUP = `the loosest cell (N${Math.min(...GRID.N)} R${Math.min(...GRID.R)}) pile-ups that also meet `
  + `N${STUDY_CELL.N} R${STUDY_CELL.R}, plus places flagged on N and X with at least ${STUDY_CELL.N} shape visits: `
  + `approximate, not N${STUDY_CELL.N} R${STUDY_CELL.R}'s own count`;

/** A place as the dry run keys it: country and city (pile-up-bots.ts placeKey), here in SQL. */
const PLACE = `coalesce(s.country, '') || chr(1) || s.city`;
export const placeOf = (p: { country: string | null; city: string }) => `${p.country ?? ''}\u0001${p.city}`;

const GROUP_SQL: Record<Group, string> = {
  pileup: `${SHAPE} and ${PLACE} = any($3::text[])`,
  spread: `${SHAPE} and (s.city is null or not (${PLACE} = any($3::text[])))`,
  // $3 is typed here too: every group's statement takes the same parameters.
  engaged: `s.entry_device = 'desktop' and coalesce(s.engaged_ms, 0) > 0 and $3::text[] is not null`,
};

/** One group's sample on one report day: $1 site, $2 day, $3 the day's pile-up places, $4 the sample size. */
export const studySql = (g: Group) => `with v as materialized (select s.session_id from sessions s
  where s.workspace_id = $1
    and s.started_at >= ($2::date)::timestamp at time zone ${ZONE}
    and s.started_at <  ($2::date + 1)::timestamp at time zone ${ZONE}
    and not s.is_internal and s.is_visit and not s.likely_bot and ${GROUP_SQL[g]}
  order by md5(s.session_id) limit $4::int),
pv as (select e.session_id, e.properties p, count(*) over (partition by e.session_id) pages,
    row_number() over (partition by e.session_id order by e.occurred_at, e.event_id) rk
  from events_v2 e
  where e.workspace_id = $1 and e.event_key = 'pageview' and e.session_id in (select session_id from v)
    and e.received_at >= ($2::date)::timestamp at time zone ${ZONE} - interval '5 minutes'
    and e.received_at <  ($2::date + 2)::timestamp at time zone ${ZONE}),
f as (select * from pv where rk = 1)
select '_sampled' signal, null::text value, (select count(*) from v)::int n
union all select '_with_pageview', null, (select count(*) from f)::int
union all select x.signal, x.value, count(*)::int from f cross join lateral (values
  ('browser', f.p->>'browser'),
  ('browser_major', concat_ws(' ', f.p->>'browser', substring(f.p->>'browser_version' from '^[0-9]{1,4}'))),
  ('os', concat_ws(' ', f.p->>'os', f.p->>'os_version')),
  ('screen', concat_ws('x', f.p->>'screen_w', f.p->>'screen_h')),
  ('viewport', concat_ws('x', f.p->>'viewport_w', f.p->>'viewport_h')),
  ('language', f.p->>'language'),
  ('bsm', f.p->>'_bsm'),
  ('bs', f.p->>'_bs'),
  ('pages', case when f.pages >= 3 then '3+' else f.pages::text end)) x(signal, value)
group by 1, 2`;

export interface SignalRow { signal: string; value: string | null; n: number }
export type StudyRun = (sql: string, params: unknown[]) => Promise<unknown[]>;
export interface GroupStudy {
  day: string; group: Group; sampled: number; with_pageview: number;
  signals: Record<string, Array<{ value: string | null; n: number; share: number }>>;
}
export interface SiteStudy {
  pileup_group: string;
  days: GroupStudy[];
  /** How many places were in the pileup group that day. */
  pileup_places: Record<string, number>;
  unread: Array<{ day: string; group: Group | 'baseline'; reason: 'too_slow' | 'stopped' }>;
  /** Study days the dry run could not judge (a day of it or of its baseline unread): no group read for them. */
  incomplete: string[];
}

const tooSlow = (err: unknown) => (err as { code?: string })?.code === '57014' || /statement timeout/.test((err as Error)?.message ?? '');

export function summarise(day: string, group: Group, rows: readonly SignalRow[]): GroupStudy {
  const one = (s: string) => rows.find((r) => r.signal === s)?.n ?? 0;
  const with_pageview = one('_with_pageview');
  const signals: GroupStudy['signals'] = {};
  for (const r of rows) {
    if (r.signal.startsWith('_')) continue;
    (signals[r.signal] ??= []).push({ value: r.value, n: r.n, share: with_pageview ? Math.round((r.n / with_pageview) * 1000) / 1000 : 0 });
  }
  for (const k of Object.keys(signals)) {
    signals[k] = signals[k]!.sort((a, b) => b.n - a.n || String(a.value).localeCompare(String(b.value))).slice(0, TOP);
  }
  return { day, group, sampled: one('_sampled'), with_pageview, signals };
}

/** The study for one site and its days (each with the 28 days before it read for the pile-ups), one read at a time. */
export async function studySite(run: StudyRun, site: string, days: readonly string[],
  opts: { sample?: number; stopAt?: number; now?: () => number } = {}): Promise<SiteStudy> {
  const now = opts.now ?? Date.now;
  const out: SiteStudy = { pileup_group: PILEUP_GROUP, days: [], pileup_places: {}, unread: [], incomplete: [] };
  const sorted = [...days].sort();
  const dry = await dryRunSite(run as Read, site, sorted[0]!, sorted.at(-1)!, opts);
  for (const u of dry.unread) out.unread.push({ day: u.day, group: 'baseline', reason: u.reason });
  out.incomplete = dry.incomplete;
  for (const day of sorted) {
    if (dry.incomplete.includes(day)) continue;
    const places = [
      ...dry.pileups.filter((p) => p.day === day && trips(p.n, p.base, 0, STUDY_CELL.N, STUDY_CELL.R, p.base_days)).map(placeOf),
      ...dry.n_only_places.filter((p) => p.day === day && p.shape >= STUDY_CELL.N).map(placeOf),
    ];
    out.pileup_places[day] = places.length;
    for (const group of GROUPS) {
      if (opts.stopAt !== undefined && now() > opts.stopAt) { out.unread.push({ day, group, reason: 'stopped' }); continue; }
      try {
        out.days.push(summarise(day, group, await run(studySql(group), [site, day, places, opts.sample ?? SAMPLE]) as SignalRow[]));
      } catch (err) {
        if (!tooSlow(err)) throw err;
        out.unread.push({ day, group, reason: 'too_slow' });
      }
    }
  }
  return out;
}
