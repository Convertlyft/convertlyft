import type { PgDriver } from './driver';
import { recordJobRun } from './job-runs';
import { isFlagOn } from './runtime-flags';

/**
 * CVL-691 (owner 2026-10-31: "ship R-age", from today on) — a visit the tracker's bot signals cannot see.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * always Firefox 135 on Linux, never flagged (the tracker's signals look for headless Chrome), 11% of its Home visits
 * and of its bill. THE RULE: a DESKTOP visit with NO engaged time whose browser is OLD_BROWSER_LAG_MAJORS or more
 * major versions behind that browser's current release is a likely bot. The current release is the newest major seen
 * in at least CURRENT_MIN_VISITS of the day's visits on at least CURRENT_MIN_SITES sites. A phone is never caught (an
 * old iPhone cannot update Safari), nor a visit that spent any time on the page, nor a browser too rare to have a
 * current release.
 *
 * THE VERSIONS ARE WHAT VISITORS SEND (review of #1878, owner OK 2026-10-31): 100 forged "chrome 999" page views would
 * otherwise make every real Chrome visit on every site 12+ behind. So the sites floor above, and a browser's current
 * release may rise at most ONE major above the last ok run's (job_runs counts.baseline). A browser that rose further,
 * or that no earlier run saw, is held: it marks nothing that run. Review r2 (owner 2026-10-31): a baseline rises at most
 * once per BASELINE_RISE_DAYS, held runs included (counts.baseline_rose), and never drops on a dip, so a ramp of +1 a
 * day never reaches +12. A browser that tries to rise again inside the 14 days is held and named in counts.ramp, and
 * the ops alert old_browser_ramp pages on it (ops-alerts-checks.ts).
 *
 * THE WINDOW (Orchestrator's rule, 2026-10-31: the study's day reads at peak cost 4 dashboard timeouts). It reads prod
 * only 02:00–04:00 UTC (a run outside fails, unread), and each read and mark runs in its own transaction under
 * SET LOCAL statement_timeout, so a slow one fails the run instead of holding a connection.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * rollups derive) and never an earlier day. The owner's "from today on": a day before FIRST_DAY is only counted, never
 * marked, so October does not move. The rollups derive a day's visit grains only once it reaches sessions_through
 * (today - 2), so a visit marked yesterday lands before that and nothing is rebuilt. A site that has already derived
 * the day (the job ran late) is skipped and said so. Raw reads, the meter (usage-counters) and workspace_stats (0482's
 * [removed when published: a note that named a real site or a private business detail]
 * day already final, so the same statement marks each visit's UTC start day dirty (as CVL-498's backfill does).
 *
 * Behind the runtime flag OLD_BROWSER_FLAG (default off): off, the run only counts what it would mark (the dry run in
 * job_runs); on, it marks (0532 grants cvl_cron that one column and the dirty-day mark). A visit already flagged,
 * internal, or not one Home counts is never touched.
 */
export const OLD_BROWSER_FLAG = 'likely_bot_old_browser';
export const OLD_BROWSER_LAG_MAJORS = 12;
export const CURRENT_MIN_VISITS = 100;
export const CURRENT_MIN_SITES = 3;
/* [removed when published: a note that named a real site or a private business detail] */
export const FIRST_DAY = '2026-11-01';
/** A browser's baseline rises at most once per this many days (owner 2026-10-31); real releases are ~4 weeks apart. */
export const BASELINE_RISE_DAYS = 14;
/** job_runs' name for the run (scripts/likely-bot-old-browser.ts records it); the last ok one holds the baseline. */
export const OLD_BROWSER_FIRM_JOB = 'likely-bot-old-browser-firm';
/** The job's state is the newest ok row of either name: a run, or a person's firmBaseline (its own name, so it never
 *  passes for a run in cron-health). */
export const OLD_BROWSER_STATE_JOBS: readonly string[] = ['likely-bot-old-browser', OLD_BROWSER_FIRM_JOB];
export const OLD_BROWSER_JOB = 'likely-bot-old-browser';

/** One of the day's visits Home counts, as its first page view describes it. */
export interface DayVisit {
  ws: string;
  sessionId: string;
  browser: string | null;
  major: number | null;
  device: string | null;
  engaged: boolean;
}

/** The current release per browser: the newest major in CURRENT_MIN_VISITS+ of the day's visits on CURRENT_MIN_SITES+ sites. */
export function currentMajors(visits: readonly DayVisit[]): Map<string, number> {
  const seen = new Map<string, { n: number; sites: Set<string> }>();
  for (const v of visits) {
    // Review of #1902 (R21): only the tracker's own labels (tracker.ts) get a release, so a visitor-sent name never
    // reaches a baseline, a ramp or the ops page that quotes it.
    if (!v.browser || v.major === null || !TRACKER_BROWSERS.includes(v.browser)) continue;
    const key = `${v.browser}\u0000${v.major}`;
    const s = seen.get(key) ?? { n: 0, sites: new Set<string>() };
    s.n += 1;
    s.sites.add(v.ws);
    seen.set(key, s);
  }
  const current = new Map<string, number>();
  for (const [key, { n, sites }] of seen) {
    if (n < CURRENT_MIN_VISITS || sites.size < CURRENT_MIN_SITES) continue;
    const [browser, major] = key.split('\u0000') as [string, string];
    current.set(browser, Math.max(current.get(browser) ?? 0, Number(major)));
  }
  return current;
}

/** The browser labels the tracker itself sends (packages/tracker/src/tracker.ts): the only ones that get a release. */
export const TRACKER_BROWSERS: readonly string[] = ['chrome', 'edge', 'firefox', 'safari', 'opera'];

/**
 * A browser held for the ops page: one that tried to rise again inside BASELINE_RISE_DAYS (the day's major, its baseline
 * and the day it last rose), or, `first`, one with a baseline still provisional (seen first on `rose`).
 */
export interface Ramp { major: number; baseline: number; rose: string; first?: true }

const daysFrom = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/**
 * The day's releases against the last ok run's baseline and the day each one last rose (`rose`, YYYY-MM-DD). `current`
 * (the browsers that may mark) is each one at or below its baseline, or one major above it when that baseline has not
 * risen in BASELINE_RISE_DAYS; `held` names the rest with the day's major, and `ramp` those held for rising again too
 * soon. The next baseline keeps every earlier browser, never drops, and rises one major at most once per
 * BASELINE_RISE_DAYS, held runs included (a first sighting starts at the day's major, and counts as its rise).
 *
 * Review of #1902 (r2, Orch ruling option 1): a FIRST SIGHTING is provisional (`provisional`: the day it was first
 * seen) until a PERSON makes it firm (firmBaseline, at a major they give), except on the job's very first run
 * (`firstRun`; switch-on step 3 reads that one by hand). Never on time alone: Opera's real traffic is on fewer than 3
 * sites, so no honest dip ever comes, and one forged day would otherwise fix 999 for good. While provisional the
 * browser is held, a dip lowers its baseline to the day's major, and it is in `ramp` (`first`), so it pages.
 */
export function capCurrent(
  day: ReadonlyMap<string, number>, baseline: Readonly<Record<string, number>>, rose: Readonly<Record<string, string>>, today: string,
  provisional: Readonly<Record<string, string>> = {}, firstRun = false,
) {
  const current = new Map<string, number>();
  const held: Record<string, number> = {};
  const ramp: Record<string, Ramp> = {};
  const next: Record<string, number> = { ...baseline };
  const nextRose: Record<string, string> = { ...rose };
  const nextProvisional: Record<string, string> = { ...provisional };
  for (const [browser, major] of day) {
    const base = baseline[browser];
    const last = rose[browser];
    const since = nextProvisional[browser];
    if (base === undefined) {
      held[browser] = major;
      next[browser] = major;
      nextRose[browser] = today;
      if (!firstRun) {
        nextProvisional[browser] = today;
        ramp[browser] = { major, baseline: major, rose: today, first: true };
      }
    } else if (since !== undefined) {
      held[browser] = major;
      if (major < base) next[browser] = major;
      ramp[browser] = { major, baseline: next[browser]!, rose: since, first: true };
    } else if (major <= base) {
      current.set(browser, major);
    } else if (last !== undefined && daysFrom(last, today) < BASELINE_RISE_DAYS) {
      held[browser] = major;
      ramp[browser] = { major, baseline: base, rose: last };
    } else {
      next[browser] = base + 1;
      nextRose[browser] = today;
      if (major === base + 1) current.set(browser, major);
      else held[browser] = major;
    }
  }
  return { current, held, ramp, baseline: next, rose: nextRose, provisional: nextProvisional };
}

export function isOldBrowserBot(v: DayVisit, current: ReadonlyMap<string, number>): boolean {
  if (v.device !== 'desktop' || v.engaged || !v.browser || v.major === null) return false;
  const cur = current.get(v.browser);
  return cur !== undefined && v.major <= cur - OLD_BROWSER_LAG_MAJORS;
}

/* [removed when published: a note that named a real site or a private business detail] */
export function yesterdayInDubai(now: Date): string {
  return new Date(now.getTime() + 4 * 3_600_000 - 86_400_000).toISOString().slice(0, 10);
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * views are read from the day's start (less ingest's 5-minute clamp) to a day after its end (a late page view). The
 * version is stored as sent: only 1 to 4 leading digits are read, so a longer one is no version (never a failed run).
 */
export const DAY_VISITS_SQL = `
  with day as (select ($2::date)::timestamp at time zone 'Asia/Dubai' as lo, ($2::date + 1)::timestamp at time zone 'Asia/Dubai' as hi),
  pv as (select distinct on (e.session_id) e.session_id, e.properties->>'browser' as browser,
      nullif(substring(e.properties->>'browser_version' from '^[0-9]{1,4}(?![0-9])'), '')::int as major
    from events_v2 e cross join day
   where e.workspace_id = $1 and e.event_key = 'pageview' and not e.is_internal
     and e.received_at >= day.lo - interval '5 minutes' and e.received_at < day.hi + interval '1 day'
   order by e.session_id, e.occurred_at)
  select s.session_id, pv.browser, pv.major, s.entry_device as device, coalesce(s.engaged_ms, 0) > 0 as engaged
    from sessions s cross join day join pv on pv.session_id = s.session_id
   where s.workspace_id = $1 and s.started_at >= day.lo and s.started_at < day.hi
     and s.is_visit and not s.likely_bot and not s.is_internal and not s.converted`; // CVL-1016: a visit that bought is never one

export interface OldBrowserSite { ws: string; visits: number; flagged: number; marked: number; skipped: 'derived' | null }
export interface OldBrowserRun {
  day: string;
  apply: boolean;
  beforeFirstDay: boolean;
  current: Record<string, number>;
  held: Record<string, number>;
  ramp: Record<string, Ramp>;
  baseline: Record<string, number>;
  rose: Record<string, string>;
  provisional: Record<string, string>;
  sites: OldBrowserSite[];
}

/** Marks the visits, and in the same statement their UTC start days dirty (likely-bot-backfill.ts). */
export const MARK_SQL = `
  with u as (
    update sessions set likely_bot = true
     where workspace_id = $1 and session_id = any($2::text[]) and not likely_bot and is_visit and not is_internal
       and not converted -- CVL-1016: a visit that bought is never a likely bot
     returning session_id, workspace_id, started_at),
  d as (
    insert into rollup_daily_dirty (workspace_id, day)
    select distinct workspace_id, (started_at at time zone 'UTC')::date from u
    on conflict (workspace_id, day) do update set marked_at = clock_timestamp())
  select session_id from u`;

/** The UTC hours [from, to) a run may read prod in. */
export const READ_WINDOW_UTC: readonly [number, number] = [2, 4];
/* [removed when published: a note that named a real site or a private business detail] */
const STATEMENT_TIMEOUT = '90s';
export const inReadWindow = (now: Date): boolean => now.getUTCHours() >= READ_WINDOW_UTC[0] && now.getUTCHours() < READ_WINDOW_UTC[1];
const bounded = <T>(db: PgDriver, fn: (tx: PgDriver) => Promise<T>): Promise<T> => db.transaction(async (tx) => {
  await tx.exec(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`);
  return fn(tx);
});

export async function runOldBrowserBots(db: PgDriver, opts: { now: Date; apply?: boolean }): Promise<OldBrowserRun> {
  if (!inReadWindow(opts.now)) {
    const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
    throw new Error(`reads prod only ${hh(READ_WINDOW_UTC[0])}–${hh(READ_WINDOW_UTC[1])} UTC; ${opts.now.toISOString()} is outside, nothing read`);
  }
  const day = yesterdayInDubai(opts.now);
  const beforeFirstDay = day < FIRST_DAY;
  const apply = !beforeFirstDay && (opts.apply ?? (await isFlagOn(db as never, OLD_BROWSER_FLAG)));
  const [last] = await db.query<{ baseline: Record<string, number> | null; rose: Record<string, string> | null; provisional: Record<string, string> | null }>(
    `select counts->'baseline' as baseline, counts->'baseline_rose' as rose, counts->'baseline_provisional' as provisional
       from job_runs where job = any($1::text[]) and outcome = 'ok'
      order by ran_at desc limit 1`, [OLD_BROWSER_STATE_JOBS]);
  const sites = await db.query<{ ws: string; derived: boolean }>(
    `select w.id::text as ws, coalesce(r.sessions_through >= $1::date, false) as derived
       from workspaces w left join rollup_state r on r.workspace_id = w.id order by w.id`, [day]);
  const visits = new Map<string, DayVisit[]>();
  for (const s of sites) {
    const rows = await bounded(db, (tx) => tx.query<{ session_id: string; browser: string | null; major: number | null; device: string | null; engaged: boolean }>(
      DAY_VISITS_SQL, [s.ws, day]));
    visits.set(s.ws, rows.map((r) => ({ ws: s.ws, sessionId: r.session_id, browser: r.browser, major: r.major, device: r.device, engaged: r.engaged })));
  }
  const { current, held, ramp, baseline, rose, provisional } = capCurrent(
    currentMajors([...visits.values()].flat()), last?.baseline ?? {}, last?.rose ?? {}, day, last?.provisional ?? {}, last === undefined);
  const out: OldBrowserSite[] = [];
  for (const s of sites) {
    const mine = visits.get(s.ws) ?? [];
    const bots = mine.filter((v) => isOldBrowserBot(v, current)).map((v) => v.sessionId);
    let marked = 0;
    if (apply && !s.derived && bots.length > 0) {
      marked = (await bounded(db, (tx) => tx.query<{ session_id: string }>(MARK_SQL, [s.ws, bots]))).length;
    }
    if (mine.length > 0 || bots.length > 0) {
      out.push({ ws: s.ws, visits: mine.length, flagged: bots.length, marked, skipped: s.derived && bots.length > 0 ? 'derived' : null });
    }
  }
  return { day, apply, beforeFirstDay, current: Object.fromEntries(current), held, ramp, baseline, rose, provisional, sites: out };
}

/**
 * Review r2 of #1902 (Orch ruling, option 1): a PERSON makes a provisional baseline firm, at the major they give (the
 * real current release, read off the browser's own release notes, never the forged one). Logged as an ok job_runs row
 * under OLD_BROWSER_FIRM_JOB carrying the job's state, which the next run reads: the browser's baseline is `major`, its
 * rise day today, it is no longer provisional, and it leaves `ramp`, so the page recovers.
 */
export async function firmBaseline(db: PgDriver, input: { browser: string; major: number; by: string; now?: Date }): Promise<Record<string, unknown>> {
  const { browser, major, by } = input;
  if (!TRACKER_BROWSERS.includes(browser)) throw new Error(`firm: ${browser} is not one of ${TRACKER_BROWSERS.join(', ')}`);
  if (!Number.isInteger(major) || major < 1 || major > 9999) throw new Error(`firm: the major must be a whole number from 1 to 9999, not ${major}`);
  if (!/^[\w.@ -]{1,64}$/.test(by)) throw new Error('firm: --by names who made it firm (letters, digits, . @ - and spaces, at most 64)');
  // Review r3 of #1902: the database's clock, as the runs use (an operator's machine may be minutes off), and never
  // while a run may be in progress, so a run that read the state before the firm cannot write over it.
  const now = input.now ?? new Date(Number((await db.query<{ ms: string }>(`select (extract(epoch from now()) * 1000)::text as ms`))[0]!.ms));
  if (now.getUTCHours() >= 2 && now.getUTCHours() < 5) throw new Error('firm: not between 02:00 and 05:00 UTC, while the job may be running; try after 05:00 UTC');
  const state = () => db.query<{ counts: Record<string, any> }>(
    `select counts from job_runs where job = any($1::text[]) and outcome = 'ok' order by ran_at desc limit 1`, [OLD_BROWSER_STATE_JOBS]);
  const [last] = await state();
  if (!last) throw new Error('firm: the job has no ok run yet; run it first (switch-on step 3)');
  const since = last.counts.baseline_provisional?.[browser];
  if (since === undefined) throw new Error(`firm: ${browser} has no provisional baseline to make firm`);
  const { [browser]: _gone, ...provisional } = last.counts.baseline_provisional ?? {};
  const { [browser]: _paged, ...ramp } = last.counts.ramp ?? {};
  const day = yesterdayInDubai(now);
  const counts = {
    ...last.counts, ramp, held: {}, current: {},
    baseline: { ...last.counts.baseline, [browser]: major },
    baseline_rose: { ...last.counts.baseline_rose, [browser]: day },
    baseline_provisional: provisional,
    firmed: { browser, major, by, provisional_since: since, provisional_major: last.counts.baseline?.[browser] ?? null },
  };
  await recordJobRun(db, {
    job: OLD_BROWSER_FIRM_JOB, outcome: 'ok', counts, ranAt: input.now?.toISOString(),
    // The code whose state it edits, never 'unknown' from a shell: cron-health's provenance step reads every job's newest row.
    deployedSha: typeof last.counts.deployed_sha === 'string' ? last.counts.deployed_sha : undefined,
    detail: `firm by hand (${by}): ${browser} ${major}, provisional since ${since} at ${last.counts.baseline?.[browser] ?? '?'}`,
  });
  const [after] = await state();
  if (after?.counts?.firmed?.browser !== browser || after.counts.firmed.major !== major) {
    throw new Error('firm: written, but a newer run is now the state, so it did not take; run it again after 05:00 UTC');
  }
  return counts;
}
