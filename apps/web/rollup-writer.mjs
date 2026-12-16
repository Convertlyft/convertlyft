// Daily rollups: the writer (ROLLUPS-DESIGN.md §2). scripts/rollup-cron.ts runs
// runRollup() every five minutes on Railway, as cvl_cron; tests run it on
// pglite with a clock of their own. Plain .mjs so the cron and the tests share it.
//
// PER SITE, EACH STEP ITS OWN TRANSACTION under pg_try_advisory_xact_lock, the
// state re-read inside it — so a second writer, or a crash between steps, can
// neither double-apply nor skip a slice:
//   1. state   a missing row, another zone or another rule version: forget the
//              affected grains and start BUILDING from scratch, as of T0 = now − 5 min.
//   2. events  slices of at most `chunkDays` of received_at, from events_wm up to
//              T0 while building and up to now − 5 min once ready. A slice and the
// [removed when published: a note that named a real site or a private business detail]
//              the sessions a slice touched are re-derived in it too.
//   3. heatmap the same, on heatmap_points.received_at.
// [removed when published: a note that named a real site or a private business detail]
//   5. ready   a building site whose three watermarks reached their goals.
//   6. prune   rows older than ROLLUP_KEEP_DAYS (731, D13a; heatmap_all excepted).
//
// CVL-582 S17c (owner B2, 2026-10-31): a site with a DROPPED month of events (events_archive_months, 0521) is never
// drained or reset: that month is no longer in events_v2, so its rollups are all Postgres has of it. A moved rule holds
// the site (folding on, on its stored rule) day and night; a site that cannot fold (no state, another zone, half
// drained) writes nothing. Either way the run names it and the months, and the ops alerter asks for a restore
// (events-export.ts restoreMonth), after which the site rebuilds like any other.
//
// K1 (SPEED-SCALE-BUILD.md; master plan 5.1) added the hourly UTC tables (rollup-write-sql.mjs HOURLY;
// rollup_hour, rollup_session_hour, rollup_heat_hour, 0322); K4 moved every reader onto them, and K4 part 2
// (0324) dropped the daily tables, so the writer writes the hourly ones only. Until 0322 is applied the rollups
// wait and the run says so.
import { ROLLUP_KEEP_DAYS, ROLLUP_TZ, hourAligned } from './rollup-core-sql.mjs';
import { DAY_PRUNE_SQL, buildDays, daySitesCounts, rollupDayOn, timedOutDays } from './rollup-day.mjs';
import {
  CLOCK_SQL, DIRTY_DAYS_SQL, FIRST_SESSION_DAY_SQL, LOCK_SQL, ROLLUP_EVENTS_V, ROLLUP_SESSIONS_V, SAVE_STATE_SQL, STATE_SQL, HOURLY,
} from './rollup-write-sql.mjs';
import { refreshDailyTables } from './rollup-mv-sql.mjs';
import { dayRows } from './rollup-vitals.mjs'; // CVL-717 rollup_lcp_day, CVL-863 rollup_vitals_day

export const JOB_ROLLUP = 'rollup';
const DAY = 86_400_000;
const LAG = 5 * 60_000;
const NEG = '-infinity';
const ms = (t) => (t === NEG ? -Infinity : Date.parse(t));
const iso = (t) => (t === -Infinity ? NEG : new Date(t).toISOString());
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/**
 * CVA-101: A REBUILD'S STATEMENTS GET THEIR OWN statement_timeout. cvl_cron has none of its own (no role, database or
 * code setting), so on Supavisor it inherits Supabase's platform default, 2 min. In the CVL-503 rebuild (2026-10-29)
 * [removed when published: a note that named a real site or a private business detail]
 * run after run until the site was finished by hand. The rebuild's work — a drain batch, checkState's resets, a
 * building site's event slice, heatmap and visit days — sends this first in its own transaction: SET LOCAL, so it ends
 * with the transaction, holds on Supavisor's session and transaction modes alike, and never reaches the role or the
 * pooled connection; so do a ready site's day re-derive, >1 h catch-up and day close (CVL-1058), not its 5-min fold.
 * 15 min: 3x the slowest slice measured; a runaway is still cancelled, the site failed (job_failing pages on the second).
 */
export const REBUILD_STATEMENT_TIMEOUT_MS = 15 * 60_000;
export const rebuildTimeout = (tx) => tx.exec(`set local statement_timeout = '${REBUILD_STATEMENT_TIMEOUT_MS}ms'`);

/** Another writer holds the site; the next run takes it. */
class Busy extends Error {}
/** The site was deleted after the run listed it (CVL-385): nothing to roll up, nothing to report. */
class Gone extends Error {}

export async function locked(driver, ws, fn) {
  return driver.transaction(async (tx) => {
    const [row] = await tx.query(LOCK_SQL, [ws]);
    if (!row?.ok) throw new Busy(`busy: ${ws}`);
    const [state] = await tx.query(STATE_SQL, [ws]);
    if (!state) throw new Gone(`gone: ${ws}`);
    return fn(tx, state);
  });
}

const save = (tx, ws, s) => tx.exec(SAVE_STATE_SQL, [ws, s.tz, s.events_v, s.sessions_v, s.status, s.build_as_of,
  s.events_wm, s.heatmap_wm, s.sessions_through, s.held_since ?? null]);

/* [removed when published: a note that named a real site or a private business detail] */
export async function deriveDays(tx, ws, lo, hi) {
  for (const q of HOURLY.SESSION_DAYS_CLEAR_SQL) await tx.exec(q, [ws, lo, hi]);
  await tx.exec(HOURLY.SESSION_DAYS_SQL, [ws, lo, hi]);
  await tx.exec(HOURLY.ENGAGED_DAYS_SQL, [ws, lo, hi]);
  await tx.exec(HOURLY.CONV_DAYS_SQL, [ws, lo, hi]);
  // FLIP 2's day-replace grains (rollup-v389-grains.mjs); none under plain or V388.
  for (const q of HOURLY.DAY_EXTRA_SQL) await tx.exec(q, [ws, lo, hi]);
}

/** The visit days, up to sessions_through, of the sessions whose events arrived in (lo, hi]: re-derived. */
async function deriveDirty(tx, s, ws, lo, hi, tally) {
  const days = await tx.query(DIRTY_DAYS_SQL, [ws, lo, hi, s.sessions_through]);
  if (days.length) await rebuildTimeout(tx); // CVL-1058: whole visit days, in the slice's own transaction
  for (const { d } of days) await deriveDays(tx, ws, addDays(d, -1), d);
  tally.dirtyDays += days.length;
  // CVL-863 D: which site and visit day each re-derive was (one late event re-derives a whole day: CVA-58's 24%).
  for (const { d } of days) tally.dirty.push(`${ws} ${d}`);
}

// CVL-388 CVA-6: -2 is a history rewrite's PENDING rebuild (packages/db/src/rollup-rebuild.ts, which this .mjs
// cannot import): honoured only when the run is off-peak, 02:00–04:00 UTC, so a daytime backfill or relabel never
// [removed when published: a note that named a real site or a private business detail]
const REBUILD_PENDING = -2;
const offPeak = (at) => { const h = new Date(at).getUTCHours(); return h >= 2 && h < 4; };
/**
 * CVL-485: the code's rule moved (a deploy, or a flag such as CVL_CHANNEL_THIS_VISIT flipped) on a site that has rows:
 * not a first build, a zone change, or a history rewrite's marker (-1 now, -2 off-peak).
 */
const ruleMoved = (s, v, want) => s.has_state && s.tz === ROLLUP_TZ && v !== want && v !== -1 && v !== REBUILD_PENDING;

/**
 * HELD: a ready site whose rule moved outside 02:00–04:00 UTC (a 09/13/17Z deploy, a flag set in the day). It stays
 * ready on its stored versions and keeps folding with this code; held_since tells the readers to keep taking its rows
 * (rollup-read.mjs ready). Those rows are the old rule's history plus this rule's new hours — what a reader's raw tail
 * [removed when published: a note that named a real site or a private business detail]
 * paths 3.0 → 14.3 s, past the dashboard role's 8 s). The night drains and rebuilds it under one rule.
 */
const held = (s) => s.held_since != null;
/**
 * DRAINING: the drain started (in the window). 'building' with no build goal (checkState always sets one), so no reader
 * takes its half-deleted rows, the stuck alert leaves it to the held alert, and parity names it.
 */
const draining = (s) => s.status === 'building' && s.build_as_of == null;

/**
 * Before checkState: a moved rule's site is held in the day and drained at night. 'go': nothing moved, or the drain is
 * done (checkState rebuilds, its resets now finding nothing). 'fold': held — carry on folding, checkState rebuilds
 * nothing. 'wait': draining, and the window (the run's clock, per batch) or this run's share (`until`) ran out — the
 * site writes nothing this run; the next carries on. Inside the window the old rows go in 6-hour batches, each its own
 * transaction (rollup-write-sql.mjs RESET_*_BATCH_SQL), at least one a run, so no whole-history delete runs in one.
 * A site not ready when its rule moves (mid-build) is not held: it rebuilds as before.
 */
async function drainMoved(driver, ws, clock, until, pauseMs, kept = null, tally = null) {
  for (let first = true; ; first = false) {
    const n = await locked(driver, ws, async (tx, s) => {
      let ev = ruleMoved(s, s.events_v, ROLLUP_EVENTS_V);
      let se = ruleMoved(s, s.sessions_v, ROLLUP_SESSIONS_V);
      // Held or draining, and the rule is back (the flag unset again): the rows mix two rules (or some are gone), so
      // all of it is drained and rebuilt at night (checkState: putBack).
      if (!ev && !se && (held(s) || draining(s))) ev = se = true;
      if (!ev && !se) return 'go';
      // CVL-582 S17c (B2): a site with a dropped month is held day and night, never drained.
      if (kept) {
        if (tally) keep(tally, ws, kept);
        // Stamped every run (review #1836): after a restore the held timer runs from the last kept run, not the first.
        if (s.status === 'ready') await save(tx, ws, { ...s, held_since: new Date(clock()).toISOString() });
        return 'fold';
      }
      if (!offPeak(clock())) {
        if (draining(s)) return 'wait';
        if (s.status !== 'ready') return 'go';
        if (!held(s)) await save(tx, ws, { ...s, held_since: new Date(clock()).toISOString() });
        return 'fold';
      }
      if (!first && Date.now() >= until) return 'wait';
      const late = await droppedNow(tx, ws);
      if (late) {
        if (tally) keep(tally, ws, late);
        if (s.status === 'ready') await save(tx, ws, { ...s, held_since: new Date(clock()).toISOString() });
        return 'fold';
      }
      await rebuildTimeout(tx);
      if (!draining(s)) await save(tx, ws, { ...s, status: 'building', build_as_of: null, held_since: null });
      let gone = 0;
      for (const q of [...(ev ? HOURLY.RESET_EVENTS_BATCH_SQL : []), ...(se ? HOURLY.RESET_SESSIONS_BATCH_SQL : [])]) {
        gone += (await tx.query(q, [ws]))[0].n;
      }
      if (ev) gone += await dayRows(tx, 'resetBatch', [ws]); // CVL-717, CVL-863
      return gone > 0 ? gone : 'go';
    });
    if (typeof n === 'string') return n;
    if (pauseMs > 0) await new Promise((r) => setTimeout(r, pauseMs));
  }
}

/**
 * CVL-582 S17c: each site's dropped months ('YYYY-MM'), read once a run as cvl_cron (0525). No registry yet (0521 not
 * applied): none. A registry that cannot be read answers null (review #1836: fail closed): the run keeps EVERY site from
 * a drain or reset, as if each had a dropped month, and says why.
 * @returns {Promise<Map<string, string[]> | null>}
 */
export async function droppedMonths(driver) {
  const [t] = await driver.query(`select to_regclass('public.events_archive_months') is not null ok`);
  if (!t?.ok) return new Map();
  try {
    const rows = await driver.query(`select workspace_id::text ws, array_agg(to_char(month, 'YYYY-MM') order by month) months
                                       from events_archive_months where state = 'dropped' group by workspace_id`);
    return new Map(rows.map((r) => [r.ws, r.months]));
  } catch (error) {
    console.error(`rollup: dropped months unreadable (${String(error?.message ?? error).slice(0, 120)}); every site kept from a rebuild this run`);
    return null;
  }
}
const keep = (tally, ws, months) => tally.kept.set(ws, months);
/**
 * Review #1836 r2: this site's dropped months, read again inside its lock just before a drain or a reset. droppedMonths
 * is read once at the run's start, and a month dropped after that read would otherwise be drained away mid-run.
 */
async function droppedNow(tx, ws) {
  const [t] = await tx.query(`select to_regclass('public.events_archive_months') is not null ok`);
  if (!t?.ok) return null;
  const rows = await tx.query(`select to_char(month, 'YYYY-MM') m from events_archive_months where workspace_id = $1 and state = 'dropped' order by month`, [ws]);
  return rows.length ? rows.map((r) => r.m) : null;
}

/** Step 1: the state row, rebuilt from nothing when the zone or a rule version moved (not while `folding`: held). */
function checkState(driver, ws, hi, tally, folding = false, kept = null) {
  return locked(driver, ws, async (tx, s) => {
    // CVL-582 S17c (review #1836): a kept site caught half drained (building, no goal) writes nothing: folding it would
    // slice toward no goal, and resetting it would lose the archived month.
    if (kept && draining(s)) {
      keep(tally, ws, kept);
      return null;
    }
    const waits = (v) => (v === REBUILD_PENDING && !offPeak(hi)) || (folding && v !== -1);
    const eventsWait = waits(s.events_v);
    const sessionsWait = waits(s.sessions_v);
    // CVL-485: drained for a rule that was then put back: the versions match, but the rows are not the rule's whole.
    const putBack = !folding && draining(s) && s.events_v === ROLLUP_EVENTS_V && s.sessions_v === ROLLUP_SESSIONS_V;
    const eventsStale = !s.has_state || s.tz !== ROLLUP_TZ || putBack || (s.events_v !== ROLLUP_EVENTS_V && !eventsWait);
    const sessionsStale = !s.has_state || s.tz !== ROLLUP_TZ || putBack || (s.sessions_v !== ROLLUP_SESSIONS_V && !sessionsWait);
    if (!eventsStale && !sessionsStale) return s;
    // Review #1836 r2: a month dropped since the run read the registry keeps the site too.
    if (!kept && s.has_state) kept = await droppedNow(tx, ws);
    // CVL-582 S17c (B2): never reset a site with a dropped month. Whole, it folds on as it stands; else nothing.
    if (kept) {
      keep(tally, ws, kept);
      if (!s.has_state || s.tz !== ROLLUP_TZ) return null;
      // Held, so the readers keep reading its rows (rollup-read.mjs ready), a history rewrite's -1 included; stamped
      // every run, as in drainMoved.
      if (s.status !== 'ready') return s;
      const next = { ...s, held_since: hi };
      await save(tx, ws, next);
      return next;
    }
    await rebuildTimeout(tx);
    const next = { ...s, tz: ROLLUP_TZ, events_v: eventsWait && !eventsStale ? s.events_v : ROLLUP_EVENTS_V,
      sessions_v: sessionsWait && !sessionsStale ? s.sessions_v : ROLLUP_SESSIONS_V, status: 'building', build_as_of: hi,
      held_since: null };
    // K1 bug fix (master plan 5.1): the events received since the last ready slice (old events_wm, hi] are
    // folded in by building slices, which never look for the visit days they touch. Those days were derived
    // before the events arrived, so they are re-derived now, once, from sessions as they stand (the raw
    // tables already hold every event received by hi). Events after hi meet a ready slice, which does look.
    // A draining site (CVL-485) was ready until its rule moved: its visit days and watermark are the ready ones.
    if (eventsStale && !sessionsStale && s.has_state && (s.status === 'ready' || draining(s)) && s.sessions_through
      && ms(s.events_wm) > -Infinity && ms(s.events_wm) < ms(hi)) {
      await deriveDirty(tx, s, ws, s.events_wm, hi, tally);
    }
    if (eventsStale) {
      await tx.exec(HOURLY.RESET_EVENTS_SQL, [ws]);
      await tx.exec(HOURLY.RESET_HEAT_SQL, [ws]);
      await dayRows(tx, 'reset', [ws]); // CVL-717, CVL-863
      Object.assign(next, { events_wm: NEG, heatmap_wm: NEG });
    }
    if (sessionsStale) {
      for (const q of HOURLY.RESET_SESSIONS_SQL) await tx.exec(q, [ws]);
      next.sessions_through = null;
    }
    await save(tx, ws, next);
    tally.rebuilt += 1;
    return next;
  });
}

/** Step 2: one slice of events, of at most chunkDays, toward the site's goal. */
function eventSlice(driver, ws, hi, chunkDays, tally) {
  return locked(driver, ws, async (tx, s) => {
    const goal = s.status === 'building' ? s.build_as_of : hi;
    if (ms(s.events_wm) >= ms(goal)) return s;
    const base = Math.max(ms(s.events_wm), ms(s.created_at));
    const next = iso(Math.min(ms(goal), (Number.isFinite(base) ? base : ms(goal)) + chunkDays * DAY));
    if (s.status === 'building' || ms(next) - ms(s.events_wm) > 60 * 60_000) await rebuildTimeout(tx); // CVL-1058: catch-up
    await tx.exec(HOURLY.EVENT_SLICE_SQL, [ws, s.events_wm, next]);
    await tx.exec(HOURLY.FRICTION_SAMPLES_SQL, [ws, s.events_wm, next]);
    await tx.exec(HOURLY.HEAT_SLICE_SQL, [ws, s.events_wm, next]);
    await dayRows(tx, 'slice', [ws, s.events_wm, next]); // CVL-717, CVL-863: the speed readings, by page and day
    // A building site derived its visit days after every event it is now folding in arrived, but for the
    // events since its last ready slice, which checkState re-derived when it started building (K1).
    if (s.status === 'ready' && s.sessions_through) await deriveDirty(tx, s, ws, s.events_wm, next, tally);
    const out = { ...s, events_wm: next };
    await save(tx, ws, out);
    tally.slices += 1;
    return out;
  });
}

/** Step 3: the heatmap points received since heatmap_wm, up to the same goal. */
function heatmapSlice(driver, ws, hi) {
  return locked(driver, ws, async (tx, s) => {
    const goal = s.status === 'building' ? s.build_as_of : hi;
    if (ms(s.heatmap_wm) >= ms(goal)) return s;
    if (s.status === 'building') await rebuildTimeout(tx);
    await tx.exec(HOURLY.HEATMAP_SLICE_SQL, [ws, s.heatmap_wm, goal]);
    const out = { ...s, heatmap_wm: goal };
    await save(tx, ws, out);
    return out;
  });
}

/** Step 4: visit days up to today − 2, sessionChunkDays per transaction. */
function sessionDays(driver, ws, today, chunk, tally) {
  return locked(driver, ws, async (tx, s) => {
    const goal = addDays(today, -2);
    const floor = addDays(today, -ROLLUP_KEEP_DAYS - 1);
    let from = s.sessions_through;
    if (!from) {
      // CVL-863 D: the site's first visit day, a min over every visit, only until sessions_through is set.
      const [f] = await tx.query(FIRST_SESSION_DAY_SQL, [ws]);
      from = f?.first_session_day ? addDays(f.first_session_day, -1) : goal;
    }
    if (from < floor) from = floor;
    if (from >= goal) {
      // Nothing to derive: a site whose first visit is younger than two days is complete through today − 2.
      if (s.sessions_through) return s;
      const out = { ...s, sessions_through: goal };
      await save(tx, ws, out);
      return out;
    }
    const to = addDays(from, chunk) < goal ? addDays(from, chunk) : goal;
    await rebuildTimeout(tx); // CVL-1058: whole visit days, a ready site's day close included
    await deriveDays(tx, ws, from, to);
    const out = { ...s, sessions_through: to };
    await save(tx, ws, out);
    tally.sessionDays += 1;
    return out;
  });
}

/** Steps 5 and 6. */
function finish(driver, ws, today) {
  return locked(driver, ws, async (tx, s) => {
    // CVL-839 P1a (0598): pruned hours neither mark nor forget their day; DAY_PRUNE_SQL removes the old day rows itself.
    await tx.exec(`select set_config('cvl.rollup_prune', 'on', true)`);
    for (const q of [...HOURLY.PRUNE_SQL, ...DAY_PRUNE_SQL]) await tx.exec(q, [ws, today]);
    await tx.exec(`select set_config('cvl.rollup_prune', '', true)`);
    await dayRows(tx, 'prune', [ws, today]); // CVL-717, CVL-863
    const done = s.status === 'building' && ms(s.events_wm) >= ms(s.build_as_of) && ms(s.heatmap_wm) >= ms(s.build_as_of)
      && s.sessions_through && s.sessions_through >= addDays(today, -2);
    if (!done) return s;
    const out = { ...s, status: 'ready', build_as_of: null };
    await save(tx, ws, out);
    return out;
  });
}

/**
 * What a run writes to job_runs: ok, or failed naming each site and its error. lag_seconds is
 * the oldest ready site's distance behind the clock (R1: alert past 15 minutes).
 */
export function rollupRunRecord(t) {
  const lines = [...(t.waiting ? [`waiting: ${t.waiting}`] : []),
    ...(t.held ? [`held: ${t.held} site(s) wait for 02–04 UTC to rebuild a moved rule`] : []),
    ...([...(t.kept ?? [])].some(([, m]) => m[0] === 'unreadable')
      ? ['kept: every site is kept from a rebuild this run, the archive registry could not be read']
      : [...(t.kept ?? [])].map(([ws, months]) => `kept: ${ws} is not rebuilt, its events for ${months.join(', ')} are archived; restore them to rebuild`)),
    ...t.failed.map((f) => `${f.workspace}: ${f.error}`),
    ...(t.daily?.failed ?? []).map((f) => `daily ${f.workspace}: ${f.error}`)];
  return {
    // The spine, PR3: a daily-table failure fails the run too (it used to be 'ok' and seen by nobody).
    outcome: t.failed.length > 0 || (t.daily?.failed?.length ?? 0) > 0 ? 'failed' : 'ok',
    detail: lines.length > 0 ? lines.join('; ').slice(0, 2000) : null,
    counts: { workspaces: t.workspaces, ready: t.ready, building: t.building, rebuilt: t.rebuilt, slices: t.slices,
      dirty_days: t.dirtyDays, session_days: t.sessionDays, busy: t.busy, failed: t.failed.length, lag_seconds: t.lagSeconds,
      ...(t.held ? { held: t.held } : {}), ...(t.kept?.size ? { kept: t.kept.size } : {}),
      // ponytail: the first 20 "<site> <visit day>" re-derives; a backlog past that is in dirty_days' count.
      ...(t.dirty?.length ? { dirty: t.dirty.slice(0, 20) } : {}),
      // CVL-866: the day build's counters while the day tables are on, and the days that ran past their timeout.
      ...(t.dayOn ? { day_built: t.dayBuilt, day_rebuilt: t.dayRebuilt, day_timeouts: t.dayTimeouts.length } : {}),
      ...(t.dayTimeouts?.length ? { day_timeout_days: t.dayTimeouts.slice(0, 20) } : {}),
      ...daySitesCounts(t.daySites), // CVL-981 (rollup-day.mjs)
      ...(t.daily ? { daily_failed: t.daily.failed.length, daily_skipped: t.daily.skipped, daily_ms: t.dailyMs } : {}) },
  };
}

/**
 * One pass over every site (or `workspaces`). `now` fixes the clock (tests); otherwise the
 * database's. Building work beyond the first slice per site waits until every site has had
 * its own, so one large backfill cannot starve the others' five-minute slices. A failing site
 * is reported and the pass goes on.
 */
/**
 * CVL-516 (review of #1864): a rebuild night may derive visit days in smaller transactions, each under the 15-minute
 * [removed when published: a note that named a real site or a private business detail]
 * Railway `rollup` service for that night, unset after. Anything else keeps the default.
 */
export function sessionChunkDaysFrom(env) {
  const n = Number(env.CVL_ROLLUP_SESSION_CHUNK_DAYS);
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : undefined;
}

export async function runRollup(driver, opts = {}) {
  const { budgetMs = 240_000, chunkDays = 1, sessionChunkDays = 31, resetPauseMs = 200 } = opts;
  const started = Date.now();
  const deadline = started + budgetMs;
  const nowRow = opts.now ? null : (await driver.query(`select now() t`))[0];
  const now = new Date(opts.now ?? nowRow.t).getTime();
  const hi = iso(now - LAG);
  const workspaces = opts.workspaces
    ?? (await driver.query(`select id from workspaces order by created_at, id`)).map((r) => r.id);
  const tally = { workspaces: workspaces.length, ready: 0, building: 0, rebuilt: 0, held: 0, slices: 0, dirtyDays: 0,
    sessionDays: 0, dayBuilt: 0, dayRebuilt: 0, /** @type {string[]} CVL-866 */ dayTimeouts: [], /** @type {object[]} CVL-981 */ daySites: [], dayOn: false, busy: 0, failed: [], /** @type {string[]} CVL-863 D */ dirty: [], lagSeconds: null, nowIso: new Date(now).toISOString(),
    daily: { failed: [], skipped: false }, dailyMs: 0, /** @type {string | null} */ waiting: null,
    /** @type {Map<string, string[]>} CVL-582 S17c: sites kept from a rebuild for a dropped month, and the months. */ kept: new Map() };
  const states = new Map();
  const gone = new Set();
  // K1: the hourly tables come with 0322. Railway deploys from master without waiting for migrations;
  // until it is applied the run waits rather than write the daily rows alone (see the header).
  const [hourly] = await driver.query(`select to_regclass('public.rollup_hour') is not null ok`);
  if (!hourly?.ok) {
    tally.waiting = '0322 (rollup_hour) is not applied yet';
    console.log(`rollup: ${tally.waiting}; the rollups wait (the D2 daily tables below still run)`);
  }
  const archived = tally.waiting ? new Map() : await droppedMonths(driver);
  // CVL-838: day rows only with CVL_ROLLUP_DAY_READS on and 0572 applied.
  const dayTables = rollupDayOn() && !tally.waiting
    && Boolean((await driver.query(`select to_regclass('public.rollup_local_day_state') is not null ok`))[0]?.ok);
  tally.dayOn = dayTables;
  const waiting = dayTables ? await timedOutDays(driver, now) : new Set(); // CVL-866: timed-out days wait for 02–04 UTC
  const site = async (ws, maxSlices) => {
    const [clock] = await driver.query(CLOCK_SQL, [new Date(now).toISOString()]);
    // A moved rule (CVL-485): held ('fold') carries on folding with this code below, readable on its stored versions
    // until the night; draining past the window or this run's share ('wait') writes nothing more this run.
    // ponytail: a quarter of the run's budget per site's drain, so one moved site cannot starve the others' slices.
    const until = Math.min(deadline, Date.now() + budgetMs / 4);
    const kept = archived === null ? ['unreadable'] : archived.get(ws) ?? null;
    const moved = await drainMoved(driver, ws, () => now + (Date.now() - started), until, resetPauseMs, kept, tally);
    if (moved !== 'go') tally.held += 1;
    if (moved === 'wait') return;
    let s = await checkState(driver, ws, hi, tally, moved === 'fold', kept);
    if (!s) return;
    const slices = s.status === 'building' ? maxSlices : Infinity;
    for (let k = 0; k < slices && Date.now() < deadline; k++) {
      const before = s.events_wm;
      s = await eventSlice(driver, ws, hi, chunkDays, tally);
      if (s.events_wm === before) break;
    }
    s = await heatmapSlice(driver, ws, hi);
    for (let k = 0; k < 400 && Date.now() < deadline; k++) {
      const before = s.sessions_through;
      s = await sessionDays(driver, ws, clock.today, sessionChunkDays, tally);
      if (s.sessions_through === before) break;
    }
    const done = await finish(driver, ws, clock.today);
    states.set(ws, done);
    // CVL-838: the site's day rows (rollup-day.mjs), once it is ready, in its report zone, behind CVL_ROLLUP_DAY_READS.
    // CVL-981: day_sites names a site whose day pass did not run or left marked built days. ponytail: nothing is read
    // past the run's deadline, so a site in a zone the day rows skip (hourAligned) is named run_deadline too.
    const daySite = (rebuilt, marksLeft, skipped) => tally.daySites.push({ ws: ws.slice(0, 8), rebuilt, marks_left: marksLeft, skipped });
    if (dayTables && done.status === 'ready' && Date.now() >= deadline) daySite(0, null, 'run_deadline');
    else if (dayTables && done.status === 'ready') {
      const [z] = await driver.query('select report_timezone tz from workspaces where id = $1', [ws]);
      if (z?.tz && hourAligned(z.tz)) {
        // CVL-866: a quarter of the run's budget (as the drain), and the history only in the 02–04 UTC window.
        const d = await buildDays(driver, ws, z.tz, { eventsWm: done.events_wm, deadline: Math.min(deadline, Date.now() + budgetMs / 4), backfill: offPeak(now), waiting });
        tally.dayBuilt += d.built;
        tally.dayRebuilt += d.rebuilt;
        for (const day of d.timeouts) tally.dayTimeouts.push(`${ws} ${day}`);
        if (d.skipped || d.marksLeft) daySite(d.rebuilt, d.marksLeft, d.skipped);
      }
    }
  };
  for (const pass of [1, Infinity]) {
    for (const ws of tally.waiting ? [] : workspaces) {
      if (pass !== 1 && (states.get(ws)?.status !== 'building' || Date.now() >= deadline)) continue;
      try {
        await site(ws, pass);
      } catch (e) {
        if (e instanceof Busy) tally.busy += 1;
        else if (e instanceof Gone) gone.add(ws);
        else if (!tally.failed.some((f) => f.workspace === ws)) tally.failed.push({ workspace: ws, error: String(e?.message ?? e) });
      }
    }
  }
  // D2: the tables beside the daily materialized views (rollup-mv-sql.mjs), per site. Their
  // failures are counted apart (daily_failed) and fail the run (spine PR3); until 0302 is applied
  // (Railway deploys from master without waiting for migrations) the step is skipped. daily_ms: its wall time (S8).
  const dailyStart = Date.now();
  for (const ws of workspaces) {
    if (Date.now() >= deadline) break;
    if (gone.has(ws)) continue;
    try {
      if ((await refreshDailyTables(driver, ws, now)) === 'busy') tally.busy += 1;
    } catch (e) {
      if (e?.code === '42P01') {
        tally.daily.skipped = true;
        console.log(`rollup: daily tables skipped: a table is missing (${e.message})`);
        break;
      }
      // CVL-385: a site deleted after the hourly pass fails rollup_daily_state's FK; gone, not failed.
      if (e?.code === '23503' && (await driver.query('select 1 from workspaces where id = $1', [ws])).length === 0) continue;
      if (!tally.daily.failed.some((f) => f.workspace === ws)) tally.daily.failed.push({ workspace: ws, error: String(e?.message ?? e) });
    }
  }
  tally.dailyMs = Date.now() - dailyStart;
  for (const s of states.values()) {
    if (s.status === 'ready') {
      tally.ready += 1;
      const lag = Math.round((now - ms(s.events_wm)) / 1000);
      tally.lagSeconds = Math.max(tally.lagSeconds ?? 0, lag);
    } else tally.building += 1;
  }
  return tally;
}
