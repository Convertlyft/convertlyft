import type { PgDriver } from './driver';
import { IDLE_COUNT_SQL, IDLE_FLAG, IDLE_MARK_SQL } from './idle-bots';
import { inReadWindow, READ_WINDOW_UTC, yesterdayInDubai } from './old-browser-bots';
import { RULE, SHAPE, cityDaySql, dryRunSite, readOnly, type NOnlyPlace, type PileUp, type Read } from './pile-up-bots';
import { isFlagOn } from './runtime-flags';

/**
 * CVL-889 S10 — THE DAILY PILE-UP JOB (owner 16 Nov 2026, grill Q12: N 100, R 10, X 0.9; plan step 4).
 *
 * [removed when published: a note that named a real site or a private business detail]
 * at RULE, one site at a time: the day and the BASELINE_DAYS before, each read its own READ ONLY transaction under 8 s
 * (dryRunSite). The places that trip, on N and R or on N and X, have that day's shape visits marked likely_bot.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * sessions_through (today - 2), and rollup_session_hour never re-reads a derived day for a likely_bot change. Yesterday's
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * anyway (sessions_through >= the day: the run was late) is skipped, as is a site with a day it could not read (8 s
 * each) or did not start before the window's end (04:00 UTC: no read starts after it). A skipped site makes the run
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Marked visits leave every later read (`not likely_bot`), so a place's flagged days count in its usual as the visits
 * left on them; a re-run the same night finds nothing more to mark. The same statement marks each visit's UTC start
 * day dirty (rollup_daily_dirty), as CVL-691 and CVL-498 do. 0532 grants cvl_cron both.
 *
 * Behind the runtime flag PILEUP_FLAG (default off): off, the run only counts what it would mark (its job_runs row is
 * the dry run); on, it marks. Turning it on is a production write: the owner's go, through the Orchestrator.
 *
 * CVL-926: a SECOND PASS per site, the idle rule (idle-bots.ts), behind its own flag IDLE_FLAG: one READ ONLY count of
 * [removed when published: a note that named a real site or a private business detail]
 * past the window's end is skipped 'idle_unread' (the run fails, and the page names the pass); a derived site is
 * counted, never marked. Marks are never cleared: a visitor who engages later keeps that first visit marked.
 */
export const PILEUP_FLAG = 'likely_bot_pileup';
export const PILEUP_JOB = 'likely-bot-pileup';
const DUBAI = `'Asia/Dubai'`;
const MARK_TIMEOUT = '90s';

/** Marks the day's shape visits of the given places, and in the same statement their UTC start days dirty. */
export const MARK_SQL = `
  with u as (
    update sessions s set likely_bot = true
     where s.workspace_id = $1
       and s.started_at >= ($2::date)::timestamp at time zone ${DUBAI}
       and s.started_at <  ($2::date + 1)::timestamp at time zone ${DUBAI}
       and not s.is_internal and s.is_visit and not s.likely_bot
       and (coalesce(s.country, ''), s.city) in (select * from unnest($3::text[], $4::text[]))
       and ${SHAPE}
     returning s.workspace_id, s.started_at),
  d as (
    insert into rollup_daily_dirty (workspace_id, day)
    select distinct workspace_id, (started_at at time zone 'UTC')::date from u
    on conflict (workspace_id, day) do update set marked_at = clock_timestamp())
  select count(*)::int as n from u`;

export interface PileUpSite {
  ws: string;
  /** The day's visits Home counts, the shape visits the rule flags, and those marked (0 with the flag off). */
  visits: number; flagged: number; marked: number;
  /** The idle rule's (CVL-926): the visits it flags, and those marked (0 with likely_bot_idle off). */
  idle: number; idle_marked: number;
  places: Array<{ country: string | null; city: string; n: number; on: 'R' | 'X' }>;
  /** 'idle_unread': the pile-up pass read the site, the idle pass could not (CVL-926; the run fails all the same).
   *  'held' (CVL-1027 catch-up only): writeAndRedo refused the site or threw; nothing of it stays marked. */
  skipped: 'derived' | 'unread' | 'idle_unread' | 'held' | null;
}
/** CVL-1027: a skipped site-day judged by a later run. `skipped` null: judged; else skipped again, still pending.
 *  `held`: why writeAndRedo refused it, or what it threw; `redone`: the days it re-derived (none: no stored rollups). */
export type CaughtUpSite = PileUpSite & { day: string; held?: string; redone?: string[] };

/** CVL-1027: the catch-up's marks of one site-day, run by writeAndRedo inside its transaction (tx). */
export type CatchUpWrite = (tx: PgDriver) => Promise<{ days: string[]; marked: number; idle: number; idle_marked: number }>;
/** CVL-1028's writeAndRedo for one site (apps/web/rollup-day-redo.mjs): guard, write, redo of its days, one transaction. */
export type WriteAndRedo = (ws: string, write: CatchUpWrite) => Promise<{
  refused: string | null; wrote: { marked: number; idle: number; idle_marked: number } | null; redone: string[]; open: string[];
}>;
export interface PileUpRun {
  day: string; apply: boolean; idle_apply: boolean; rule: typeof RULE; sites: PileUpSite[];
  caught_up: CaughtUpSite[];
  /** CVL-1027: the catch-up's own failure (its pending read threw); the night's sites above are judged and recorded. */
  catch_up_error?: string;
}

/* [removed when published: a note that named a real site or a private business detail] */
export const CATCH_UP_DAYS = 7;
export const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * [removed when published: a note that named a real site or a private business detail]
 * run has caught up (a caught_up entry with skipped null), oldest first. Read from the job's own job_runs rows.
 */
export const PENDING_SQL = `
  select distinct s->>'ws' as ws, r.counts->>'day' as day
    from job_runs r, jsonb_array_elements(coalesce(r.counts->'sites', '[]'::jsonb)) s
   where r.job = $1 and s->>'skipped' is not null
     and r.counts->>'day' >= $2 and r.counts->>'day' < $3
     and not exists (
       select 1 from job_runs c, jsonb_array_elements(coalesce(c.counts->'caught_up', '[]'::jsonb)) x
        where c.job = $1 and x->>'ws' = s->>'ws' and x->>'day' = r.counts->>'day' and x->>'skipped' is null)
   order by day, ws`;

/**
 * `read` (tests only) replaces the day read; by default each is readOnly(db)'s READ ONLY transaction under 8 s. `clock`
 * (tests only) is the time now in ms; by default `now` plus the time the run has taken. `catchUpFrom` (CVL-1027, a
 * [removed when published: a note that named a real site or a private business detail]
 * `catchUpSite` (the same one-off only) limits the catch-up to that one site's pairs, so the run is no wider than its yes.
 * `writeAndRedo` (CVL-1027; the job always passes it) runs each caught-up site-day's marks with the redo of that day;
 * without it a caught-up day is never marked: it is held 'no redo step' (Orch: no half correction).
 */
/** CVL-1027: the catch-up's step when none is given: refuses, so a derived day is never marked without its redo. */
const NO_REDO_STEP: WriteAndRedo = async () => ({ refused: 'no redo step', wrote: null, redone: [], open: [] });

export async function runPileUpBots(db: PgDriver, opts: { now: Date; apply?: boolean; idleApply?: boolean; read?: Read; clock?: () => number; catchUpFrom?: string; catchUpSite?: string; writeAndRedo?: WriteAndRedo }): Promise<PileUpRun> {
  if (!inReadWindow(opts.now)) {
    const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
    throw new Error(`reads prod only ${hh(READ_WINDOW_UTC[0])}–${hh(READ_WINDOW_UTC[1])} UTC; ${opts.now.toISOString()} is outside, nothing read`);
  }
  const day = yesterdayInDubai(opts.now);
  const t0 = Date.now();
  const clock = opts.clock ?? (() => opts.now.getTime() + Date.now() - t0);
  const stopAt = Date.parse(`${opts.now.toISOString().slice(0, 10)}T${String(READ_WINDOW_UTC[1]).padStart(2, '0')}:00:00Z`);
  const apply = opts.apply ?? (await isFlagOn(db as never, PILEUP_FLAG));
  const idleApply = opts.idleApply ?? (await isFlagOn(db as never, IDLE_FLAG));
  const sites = await db.query<{ ws: string; derived: boolean }>(
    `select w.id::text as ws, coalesce(r.sessions_through >= $1::date, false) as derived
       from workspaces w left join rollup_state r on r.workspace_id = w.id order by w.id`, [day]);
  const read = opts.read ?? readOnly(db);
  const sql = cityDaySql(DUBAI);
  const ctx = { db, read, sql, stopAt, clock, apply, idleApply };
  const out: PileUpSite[] = [];
  for (const s of sites) {
    const site = await judgeSite(ctx, s.ws, day, s.derived);
    if (site.visits > 0 || site.skipped) out.push(site);
  }
  // CVL-1027: then the skipped site-days of the last CATCH_UP_DAYS, oldest first, in the same window. A caught-up day is
  // derived already: its marks and the redo of that day are one transaction under the writer's lock (writeAndRedo).
  const from = opts.catchUpFrom ?? addDays(day, -CATCH_UP_DAYS);
  const caughtUp: CaughtUpSite[] = [];
  try {
    const pending = await db.query<{ ws: string; day: string }>(PENDING_SQL, [PILEUP_JOB, from, day]);
    for (const p of pending.filter((x) => !opts.catchUpSite || x.ws === opts.catchUpSite)) caughtUp.push({ ...(await judgeSite({ ...ctx, wr: opts.writeAndRedo ?? NO_REDO_STEP }, p.ws, p.day, false)), day: p.day });
  } catch (error) {
    // [removed when published: a note that named a real site or a private business detail]
    return { day, apply, idle_apply: idleApply, rule: RULE, sites: out, caught_up: caughtUp, catch_up_error: String((error as Error)?.message ?? error).slice(0, 200) };
  }
  return { day, apply, idle_apply: idleApply, rule: RULE, sites: out, caught_up: caughtUp };
}

interface JudgeCtx { db: PgDriver; read: Read; sql: string; stopAt: number; clock: () => number; apply: boolean; idleApply: boolean; wr?: WriteAndRedo }

/* [removed when published: a note that named a real site or a private business detail] */
async function judgeSite({ db, read, sql, stopAt, clock, apply, idleApply, wr }: JudgeCtx, ws: string, day: string, derived: boolean): Promise<PileUpSite & { held?: string; redone?: string[] }> {
  const s = { ws, derived };
  {
    const r = await dryRunSite(read, s.ws, day, day, { cells: [RULE], sql, stopAt, now: clock });
    const hit = (p: PileUp | NOnlyPlace) => p.day === day;
    const places = [
      ...r.pileups.filter(hit).map((p) => ({ country: p.country, city: p.city, n: p.n, on: 'R' as const })),
      ...r.n_only_places.filter(hit).map((p) => ({ country: p.country, city: p.city, n: p.shape, on: 'X' as const })),
    ];
    const visits = r.days[0]?.visits ?? 0;
    const flagged = places.reduce((t, p) => t + p.n, 0);
    let skipped: PileUpSite['skipped'] = r.incomplete.includes(day) ? 'unread' : s.derived ? 'derived' : null;
    if (wr && !skipped) return catchUp(wr, { ws, day, visits, flagged, places, apply, idleApply, stopAt, clock });
    let marked = 0;
    if (apply && !skipped && places.length > 0) {
      marked = (await db.transaction(async (tx) => {
        await tx.exec(`set local statement_timeout = '${MARK_TIMEOUT}'`);
        return tx.query<{ n: number }>(MARK_SQL, [s.ws, day, places.map((p) => p.country ?? ''), places.map((p) => p.city)]);
      }))[0]?.n ?? 0;
    }
    let idle = 0;
    let idleMarked = 0;
    if (visits > 0) { // ponytail: a day dryRunSite could not read has no row, so an unread site has 0 visits and no idle read
      try {
        if (clock() > stopAt) throw new Error('past the window\'s end'); // as dryRunSite: no read starts past it
        idle = ((await read(IDLE_COUNT_SQL, [s.ws, day])) as unknown as Array<{ n: number }>)[0]?.n ?? 0;
      } catch {
        skipped = 'idle_unread';
      }
    }
    if (idleApply && !skipped && idle > 0) {
      idleMarked = (await db.transaction(async (tx) => {
        await tx.exec(`set local statement_timeout = '${MARK_TIMEOUT}'`);
        return tx.query<{ n: number }>(IDLE_MARK_SQL, [s.ws, day]);
      }))[0]?.n ?? 0;
    }
    return { ws: s.ws, visits, flagged, marked, idle, idle_marked: idleMarked, places, skipped };
  }
}

/**
 * CVL-1027: a caught-up site-day's two passes inside writeAndRedo, so its marks and the redo of the day commit together
 * or not at all. The idle count runs in the same transaction, after the pile-up marks, as the nightly pass reads them.
 * Refused, or a throw (busy, a timeout, a redo statement): nothing of it stays marked, and it is 'held' with why.
 */
async function catchUp(wr: WriteAndRedo, c: {
  ws: string; day: string; visits: number; flagged: number; places: PileUpSite['places']; apply: boolean; idleApply: boolean; stopAt: number; clock: () => number;
}): Promise<PileUpSite & { held?: string; redone?: string[] }> {
  const base = { ws: c.ws, visits: c.visits, flagged: c.flagged, marked: 0, idle: 0, idle_marked: 0, places: c.places };
  if (c.visits > 0 && c.clock() > c.stopAt) return { ...base, skipped: 'idle_unread' }; // as the nightly idle read
  const n = async (tx: PgDriver, timeout: string, q: string, p: unknown[]) => {
    await tx.exec(`set local statement_timeout = '${timeout}'`);
    return (await tx.query<{ n: number }>(q, p))[0]?.n ?? 0;
  };
  try {
    const r = await wr(c.ws, async (tx) => {
      const marked = c.apply && c.places.length > 0
        ? await n(tx, MARK_TIMEOUT, MARK_SQL, [c.ws, c.day, c.places.map((p) => p.country ?? ''), c.places.map((p) => p.city)]) : 0;
      const idle = c.visits > 0 ? await n(tx, '8s', IDLE_COUNT_SQL, [c.ws, c.day]) : 0;
      const idleMarked = c.idleApply && idle > 0 ? await n(tx, MARK_TIMEOUT, IDLE_MARK_SQL, [c.ws, c.day]) : 0;
      return { days: marked + idleMarked > 0 ? [c.day] : [], marked, idle, idle_marked: idleMarked };
    });
    if (r.refused || !r.wrote) return { ...base, skipped: 'held', held: r.refused ?? 'nothing written' };
    return { ...base, ...r.wrote, skipped: null, redone: r.redone };
  } catch (error) {
    return { ...base, skipped: 'held', held: String((error as Error)?.message ?? error).slice(0, 200) };
  }
}
