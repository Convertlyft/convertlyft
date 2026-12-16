/**
 * CVL-388 S17 — FUNNELS COUNTED ONCE A DAY (0390 funnel_daily; reader apps/web/funnel-daily-sql.mjs).
 *
 *   npm run funnel-daily          # Railway cron, 03:00 UTC (scripts/railway-fleet.mjs)
 *
 * For every site, every saved steps funnel that can count (not "Needs fixing"), and every closed day of
 * the site's report zone in the last DAYS: the live per-visit count of that one day (buildFunnelSql), stored.
 * A visit belongs to the day it started, so a stored day never changes once its visits are over: the job
 * builds the days it is missing and re-derives the last RECOUNT_DAYS each night (late events). A history rewrite
 * deletes the site's stored days (requestRebuild), so they are rebuilt as missing; every Sunday every stored day
 * is counted again besides. A changed step is a new key, built over the next nights. 03:00 UTC: after the rollup
 * writer's flip-night rebuild has settled (Pane 1, 10-18), still inside the 02–04 window.
 *
 * THE PROD RULES (Pane 1, 10-18): 02–04 UTC only; one run at a time (advisory lock); one day per statement,
 * a few rows per insert, SLEEP_MS between days; each day's count under its own statement timeout.
 *
 * PARITY: the newest day whose arrivals are complete (today − RECOUNT_DAYS − 1; the count reads arrivals up to
 * three days on) is counted again and compared with what was stored. A difference fails the run (job_runs →
 * ops alerter): a stored day must equal the live count of that day. CVL-635: except where a page-type step moved it.
 * [removed when published: a note that named a real site or a private business detail]
 * 89–237 new product paths each time, between store and compare). A retype can move only the first page-type step
 * and the steps after it, so a difference whose earlier steps all match, on a site whose page types moved after the
 * day was stored, is counted in `retyped`, not as a difference (the day is stored again either way).
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { compilerSteps, listFunnelsWithHealth } from '../packages/db/src/funnel-main';
import { buildFunnelSql } from '../apps/web/explore-sql.mjs';
import { REPORT_TZ, REPORT_ZONE_SQL, zoned } from '../apps/web/report-tz-sql.mjs';
import { FUNNEL_STORED_DAYS, stepsKey } from '../apps/web/funnel-daily-sql.mjs';
import { bigSuggestSites, workOutSuggestions } from '../packages/db/src/funnel-suggest-store';

export const JOB = 'funnel-daily';
/** How far back a funnel is stored: the Funnels page counts 90 days at most (funnel-keys-sql.mjs). */
export const DAYS = FUNNEL_STORED_DAYS;
/** Re-derived every night: late events, and a history rewrite of the last days. */
export const RECOUNT_DAYS = 3;
export const SLEEP_MS = 200;
export const STATEMENT_TIMEOUT_MS = 60_000;
/**
 * CVL-759: a day before the nightly recount that MUST be counted (missing, gained a late visit, or the parity day) reads
 * [removed when published: a note that named a real site or a private business detail]
 * night from 10-31; its newest days, still cached, take about 6 s. Those days get this budget, inside 02-04 UTC.
 * Sunday's belt re-count of a day already stored keeps STATEMENT_TIMEOUT_MS (Orch review of #2107): ~87 cold days at
 * [removed when published: a note that named a real site or a private business detail]
 * site's walk (a timeout is caught per site; the stored days stay).
 */
export const OLD_DAY_TIMEOUT_MS = 180_000;
/** QA-100: one site's suggestions read about ten statements; each under this, in its own transaction. */
export const SUGGEST_TIMEOUT_MS = 120_000;
const LOCK_KEY = 'cvl-funnel-daily';

const DAY_MS = 86_400_000;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const todayIn = (now: Date, zone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now);
const sleep = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

export interface FunnelDaysResult {
  skipped?: string;
  /** The window closed mid-run; the days not built are missing, so the next night builds them. */
  stopped?: string;
  /** Counted only: nothing was stored or deleted. */
  dryRun?: boolean;
  /* [removed when published: a note that named a real site or a private business detail] */
  suggestionsWorkedOut?: number;
  sites: number;
  funnels: number;
  daysBuilt: number;
  parityChecked: number;
  /** CVL-477: stored days counted again because a late visit (an offline queue) arrived for them. */
  lateDays?: number;
  /** CVL-635: parity days that changed because the site's page types moved after they were stored. */
  retyped?: number;
  differences: string[];
  errors: string[];
  /** CVL-759 (d): sites whose Sunday belt a timeout ended, as '<site> from <day>'. Not an error: the stored days stay. */
  beltCut: string[];
  /** CVL-863 A7: stored days of the nightly recount (not a must-count) whose count timed out, as '<site> <day>'. Not an error: the stored day stays. */
  recountCut: string[];
}

export async function buildFunnelDays(
  db: PgDriver,
  opts: { now?: Date; sleepMs?: number; days?: number; force?: boolean; dryRun?: boolean; clock?: () => Date } = {},
): Promise<FunnelDaysResult> {
  const now = opts.now ?? new Date();
  const started = Date.now();
  const clock = opts.clock ?? (() => new Date(now.getTime() + (Date.now() - started)));
  // Raw events are read in the night window only (Orchestrator 10-19): a run that reaches 04:00 UTC stops there.
  const closes = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 4);
  const out: FunnelDaysResult = { sites: 0, funnels: 0, daysBuilt: 0, parityChecked: 0, lateDays: 0, retyped: 0, differences: [], errors: [], beltCut: [], recountCut: [], ...(opts.dryRun ? { dryRun: true } : {}) };
  const hour = now.getUTCHours();
  if (!opts.force && (hour < 2 || hour >= 4)) return { ...out, skipped: 'outside 02-04 UTC' };
  const [lock] = await db.query<{ ok: boolean }>('select pg_try_advisory_lock(hashtext($1)) ok', [LOCK_KEY]);
  if (!lock?.ok) return { ...out, skipped: 'another run holds the lock' };
  const days = opts.days ?? DAYS;
  try {
    const sites = await db.query<{ workspace_id: string }>(
      `select distinct workspace_id from funnels where kind = 'steps' order by workspace_id`,
    );
    // CVL-769 (owner 3 Nov): MISSING DAYS FIRST. A funnel made today (or one a night left half built) has days no
    // [removed when published: a note that named a real site or a private business detail]
    // any stored day is counted again, so the sites walked first cannot spend the window on recounts. The pass
    // below then skips a day built here. YESTERDAY FIRST, for every site (review): a long backfill on a site walked
    // early cannot starve a later site's yesterday, so no page keeps promising "tomorrow" night after night.
    const built = new Set<string>();
    // The late-arrival read starts from the funnels' newest built_at, so it is read before this pass stamps new days.
    const lateRead = new Map<string, { days: Set<string>; errors: string[] }>();
    for (const yesterdayOnly of [true, false]) {
      for (const { workspace_id: ws } of sites) {
        if (out.stopped) break;
        try {
          const zone = (await db.query<{ tz: string }>(REPORT_ZONE_SQL, [ws]))[0]?.tz ?? 'UTC';
          const today = todayIn(now, zone);
          const first = addDays(today, -days);
          const recountFrom = addDays(today, -RECOUNT_DAYS);
          if (!opts.dryRun && !lateRead.has(ws)) lateRead.set(ws, await lateVisitDays(db, ws, zone, first, recountFrom, now));
          const funnels = (await listFunnelsWithHealth(db, ws)).filter((f) => f.kind === 'steps' && !f.needsFixing && f.steps.length > 0);
          const keys = new Set<string>();
          for (const f of funnels) {
            if (out.stopped) break;
            const steps = compilerSteps(f.steps);
            const key = stepsKey(steps);
            if (keys.has(key)) continue;
            keys.add(key);
            const have = new Set((await db.query<{ day: string }>(
              'select day::text from funnel_daily where workspace_id = $1 and steps_key = $2 and day >= $3::date', [ws, key, first],
            )).map((r) => r.day));
            for (let d = addDays(today, -1); d >= (yesterdayOnly ? addDays(today, -1) : first); d = addDays(d, -1)) {
              if (have.has(d) || built.has(`${ws}|${key}|${d}`)) continue;
              if (!opts.force && clock().getTime() >= closes) { out.stopped = WINDOW_CLOSED; break; }
              if (!opts.dryRun) await storeDay(db, ws, zone, key, steps, d, clock(), d < recountFrom ? OLD_DAY_TIMEOUT_MS : STATEMENT_TIMEOUT_MS);
              built.add(`${ws}|${key}|${d}`);
              out.daysBuilt += 1;
              if (!opts.dryRun) await sleep(opts.sleepMs ?? SLEEP_MS);
            }
          }
        } catch (error) {
          out.errors.push(`${ws.slice(0, 8)}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
        }
      }
    }
    for (const { workspace_id: ws } of sites) {
      if (out.stopped) break;
      out.sites += 1;
      try {
        const zone = (await db.query<{ tz: string }>(REPORT_ZONE_SQL, [ws]))[0]?.tz ?? 'UTC';
        const today = todayIn(now, zone);
        const first = addDays(today, -days);
        const funnels = (await listFunnelsWithHealth(db, ws)).filter((f) => f.kind === 'steps' && !f.needsFixing && f.steps.length > 0);
        // A history rewrite deletes the site's stored days (requestRebuild, rollup-rebuild.ts), so they are simply
        // missing here. Every Sunday every stored day is counted again besides, as a belt.
        let full = now.getUTCDay() === 0;
        const recountFrom = addDays(today, -RECOUNT_DAYS);
        // Read on Sundays too: parity must still skip a day a late visit changed. A dry run reads no events.
        const read = opts.dryRun ? { days: new Set<string>(), errors: [] } : lateRead.get(ws) ?? await lateVisitDays(db, ws, zone, first, recountFrom, now);
        const late = read.days;
        // CVL-635: when the site's page types last moved, read only when a page-type funnel's parity day differs.
        let typesMoved: number | null | undefined;
        const typesMovedAt = async () => {
          if (typesMoved === undefined) typesMoved = (await db.query<{ moved: number | null }>(
            'select (extract(epoch from max(updated_at)) * 1000)::float8 as moved from page_types where workspace_id = $1', [ws]))[0]?.moved ?? null;
          return typesMoved;
        };
        out.lateDays! += late.size;
        for (const e of read.errors) out.errors.push(`${ws.slice(0, 8)}: ${e}`);
        const keys = new Set<string>();
        for (const f of funnels) {
          if (out.stopped) break;
          const steps = compilerSteps(f.steps);
          const key = stepsKey(steps);
          if (keys.has(key)) continue; // two funnels with the same steps share their days
          keys.add(key);
          out.funnels += 1;
          const firstTyped = steps.findIndex((s) => s.page_type != null); // -1: no page-type step
          const have = new Map(
            (await db.query<{ day: string; counts: number[]; converted_end: number; built_ms: number }>(
              `select day::text, counts, converted_end, (extract(epoch from built_at) * 1000)::float8 as built_ms from funnel_daily where workspace_id = $1 and steps_key = $2 and day >= $3::date`,
              [ws, key, first],
            )).map((r) => [r.day, r]),
          );
          // PARITY on the newest day whose arrivals are complete (the count reads arrivals up to three days on).
          const parityDay = addDays(today, -(RECOUNT_DAYS + 1));
          // Newest first, walking back: a night that stops at 04:00 has built the days Funnels shows by default.
          for (let d = addDays(today, -1); d >= first; d = addDays(d, -1)) {
            if (built.has(`${ws}|${key}|${d}`)) continue; // CVL-769: built in the missing-days pass above
            const was = have.get(d);
            if (was && d < recountFrom && d !== parityDay && !full && !late.has(d)) continue;
            if (!opts.force && clock().getTime() >= closes) { out.stopped = WINDOW_CLOSED; break; }
            if (opts.dryRun) { out.daysBuilt += 1; continue; }
            const mustCount = !was || late.has(d) || d === parityDay; // not the Sunday belt's re-count of a stored day
            let blob: Awaited<ReturnType<typeof storeDay>>;
            try {
              blob = await storeDay(db, ws, zone, key, steps, d, clock(), d < recountFrom && mustCount ? OLD_DAY_TIMEOUT_MS : STATEMENT_TIMEOUT_MS);
            } catch (error) {
              // CVL-759 (d), Orch 8 Nov: a belt day (stored, not a must-count, Sunday only) that times out loses nothing,
              // since the stored day stays. It ends this site's belt, and the walk goes on as on a weekday, so every key
              // is still walked and the clean-up below sees them all. A must-count day that times out is still an error.
              // CVL-863 A7, Orch 10 Nov: the same for a stored day of the nightly recount that is not a must-count. Its stored
              // count stays and the walk goes on; the day is counted again the next night and, at the latest, as the parity day.
              // ponytail: a late arrival for a cut day that lands before the parity night can read as a parity difference.
              const timedOut = (error as { code?: string } | null)?.code === '57014';
              if (timedOut && was && !mustCount && d >= recountFrom) {
                out.recountCut.push(`${ws.slice(0, 8)} ${d}`);
                continue;
              }
              if (!(full && was && !mustCount && d < recountFrom && timedOut)) throw error;
              out.beltCut.push(`${ws.slice(0, 8)} from ${d}`);
              full = false;
              continue;
            }
            // A late visit changed this day for real (CVL-477): counted again, not compared.
            if (was && d === parityDay && !late.has(d)) {
              out.parityChecked += 1;
              const differs = JSON.stringify(was.counts.map(Number)) !== JSON.stringify(blob.steps) || Number(was.converted_end) !== Number(blob.convertedEnd);
              const retyped = differs && firstTyped >= 0
                && was.counts.slice(0, firstTyped).map(Number).join() === blob.steps.slice(0, firstTyped).join()
                && ((await typesMovedAt()) ?? -Infinity) > Number(was.built_ms);
              if (retyped) out.retyped! += 1;
              else if (differs) {
                // CVL-493: say what moved — counts only, never a visit — so a recurring difference names its step.
                out.differences.push(`${ws.slice(0, 8)} ${f.id.slice(0, 8)} ${d}: stored [${was.counts.map(Number).join(',')}]/${Number(was.converted_end)}, now [${blob.steps.join(',')}]/${Number(blob.convertedEnd)}`);
              }
            }
            out.daysBuilt += 1;
            await sleep(opts.sleepMs ?? SLEEP_MS);
          }
        }
        // Keys no saved funnel counts any more, and days past the window, are not kept.
        if (!opts.dryRun && !out.stopped) await db.exec(
          `delete from funnel_daily where workspace_id = $1 and (day < $2::date or not (steps_key = any($3::text[])))`,
          [ws, addDays(first, -30), [...keys]],
        );
      } catch (error) {
        out.errors.push(`${ws.slice(0, 8)}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      }
    }
    // QA-100: a site over the live size has its funnel suggestions worked out here, in the window (0398); the
    // GET only reads them. A small site is worked out live and is not touched.
    out.suggestionsWorkedOut = 0;
    for (const ws of await bigSuggestSites(db, now)) {
      if (out.stopped) break;
      if (!opts.force && clock().getTime() >= closes) { out.stopped = WINDOW_CLOSED; break; }
      try {
        if (!opts.dryRun) await workOutSuggestions(db, ws, SUGGEST_TIMEOUT_MS);
        out.suggestionsWorkedOut += 1;
      } catch (error) {
        out.errors.push(`${ws.slice(0, 8)} suggestions: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      }
      await sleep(opts.sleepMs ?? SLEEP_MS);
    }
  } finally {
    await db.query('select pg_advisory_unlock(hashtext($1))', [LOCK_KEY]).catch(() => {});
  }
  return out;
}

/**
 * CVL-477 — the stored days (before the nightly recount) whose visits gained events since they were built.
 * Ingest keeps an offline queue's events (up to 30 days old) at their own time, and the first one opens a
 * NEW session dated on that old day; "Visited" counts every visit Home counts (owner: the same number
 * everywhere), so the day's count really changes and the night counts it again. The arrivals read start at
 * the earliest of: LATE_LOOKBACK_HOURS ago; the site's oldest funnel's newest built_at; the last run that
 * FINISHED (job_runs; a stopped run moves built_at but has not counted its late days) — each less the 02-04
 * window. So a missed night or a run stopped at 04:00 loses none; an overlap only counts a day twice.
 *
 * ONE DAY OF ARRIVALS PER STATEMENT, AT MOST LATE_MAX_DAYS (Orchestrator review): one statement over many
 * [removed when published: a note that named a real site or a private business detail]
 * every night would never move its start. A slice that fails is an error of the run (it alerts) and its days
 * are still built; arrivals older than LATE_MAX_DAYS, or in a failed slice, wait for Sunday's full recount.
 */
export const LATE_LOOKBACK_HOURS = 26;
/** Sunday counts every stored day again, so a week and a day of arrivals is all a night needs to read. */
export const LATE_MAX_DAYS = 8;
const LATE_RUN_MARGIN_HOURS = 3;
const WINDOW_CLOSED = 'the 02-04 UTC window closed';

async function lateVisitDays(db: PgDriver, ws: string, zone: string, first: string, before: string, now: Date): Promise<{ days: Set<string>; errors: string[] }> {
  const [row] = await db.query<{ since: string | Date }>(
    `select greatest($2::timestamptz - make_interval(days => $3::int), least($2::timestamptz - make_interval(hours => $4::int),
              coalesce((select min(k.built) from (select max(built_at) built from funnel_daily where workspace_id = $1 group by steps_key) k)
                - make_interval(hours => $5::int), $2::timestamptz),
              coalesce((select max(r.ran_at) from job_runs r
                         where r.job = $6 and r.ran_at < $2::timestamptz and r.counts ? 'days_built'
                           and coalesce(r.detail, '') not in ($7, 'outside 02-04 UTC', 'another run holds the lock'))
                - make_interval(hours => $5::int), $2::timestamptz))) as since`,
    [ws, now.toISOString(), LATE_MAX_DAYS, LATE_LOOKBACK_HOURS, LATE_RUN_MARGIN_HOURS, JOB, WINDOW_CLOSED],
  );
  const days = new Set<string>();
  const errors: string[] = [];
  for (let from = new Date(row!.since).getTime(); from < now.getTime(); from += DAY_MS) {
    const to = Math.min(from + DAY_MS, now.getTime());
    try {
      const rows = await db.transaction(async (tx) => {
        await tx.exec(`set local statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
        return tx.query<{ day: string }>(
          zoned(
            `select distinct ((s.started_at at time zone ${REPORT_TZ})::date)::text as day
               from sessions s
              where s.workspace_id = $1
                and s.started_at >= ($2::date)::timestamp at time zone ${REPORT_TZ}
                and s.started_at < ($3::date)::timestamp at time zone ${REPORT_TZ}
                and s.session_id in (
                  select e.session_id from events_v2 e
                   where e.workspace_id = $1
                     and e.received_at >= $4::timestamptz and e.received_at < $5::timestamptz
                     and e.occurred_at < ($3::date)::timestamp at time zone ${REPORT_TZ})`,
            zone,
          ),
          [ws, first, before, new Date(from).toISOString(), new Date(to).toISOString()],
        );
      });
      for (const r of rows) days.add(r.day);
    } catch (error) {
      errors.push(`late arrivals ${new Date(from).toISOString().slice(0, 13)}h: ${String((error as Error)?.message ?? error).slice(0, 120)}`);
    }
  }
  return { days, errors };
}

/** One closed day counted live and stored whole (delete + insert, one transaction, under a statement timeout). */
async function storeDay(db: PgDriver, ws: string, zone: string, key: string, steps: unknown[], day: string, builtAt: Date, timeoutMs: number) {
  const { sql, stepParams } = buildFunnelSql(steps);
  return db.transaction(async (tx) => {
    await tx.exec(`set local statement_timeout = ${timeoutMs}`);
    const [row] = await tx.query<{ blob: { steps: number[]; convertedEnd: number } }>(zoned(sql, zone), [ws, day, day, ...stepParams]);
    const blob = row!.blob;
    await tx.exec('delete from funnel_daily where workspace_id = $1 and steps_key = $2 and day = $3::date', [ws, key, day]);
    await tx.exec(
      'insert into funnel_daily (workspace_id, steps_key, day, counts, converted_end, built_at) values ($1, $2, $3::date, $4, $5, $6)',
      [ws, key, day, blob.steps, blob.convertedEnd ?? 0, builtAt.toISOString()],
    );
    return blob;
  });
}

async function main(): Promise<void> {
  const db = await openDriver();
  try {
    const dryRun = process.argv.includes('--dry-run');
    // --force only with --dry-run (it reads no events): a real run keeps the 02-04 guard and the 04:00 stop.
    const out = await buildFunnelDays(db, { dryRun, force: dryRun && process.argv.includes('--force') }).catch(async (error) => {
      await recordJobRun(db, { job: JOB, outcome: 'failed', detail: `could not run: ${String((error as Error)?.message ?? error).slice(0, 300)}` }).catch(() => {});
      throw error;
    });
    if (dryRun) {
      console.log(`${JOB} (dry run): ${out.skipped ?? `would build ${out.daysBuilt} day(s) over ${out.funnels} funnel(s) on ${out.sites} site(s), and work out ${out.suggestionsWorkedOut ?? 0} big site(s)' suggestions`}`);
      return;
    }
    const failed = out.differences.length > 0 || out.errors.length > 0;
    await recordJobRun(db, {
      job: JOB,
      outcome: failed ? 'failed' : 'ok', // a skip (outside the window, lock held) is not a failure; detail says why
      counts: { sites: out.sites, funnels: out.funnels, days_built: out.daysBuilt, suggestions: out.suggestionsWorkedOut ?? 0, parity_checked: out.parityChecked, late_days: out.lateDays ?? 0, retyped: out.retyped ?? 0, differences: out.differences.length, errors: out.errors.length, belt_cut: out.beltCut, recount_cut: out.recountCut },
      detail: out.skipped ?? out.stopped ?? ([...out.differences.map((d) => `differs: ${d}`), ...out.errors].slice(0, 20).join('; ').slice(0, 4000) || null),
    });
    console.log(`${JOB}: ${out.skipped ?? `${out.daysBuilt} day(s) over ${out.funnels} funnel(s) on ${out.sites} site(s), ${out.parityChecked} parity check(s), ${out.differences.length} difference(s), ${out.errors.length} error(s)`}`);
    if (failed) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

// vite-node puts no script path in argv (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
