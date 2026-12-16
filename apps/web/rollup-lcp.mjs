// CVL-717 part A: rollup_lcp_day (0550), a site's LCP readings per (UTC day, page, value): the rollup writer's statements
// (rollup-writer.mjs folds, resets and prunes with them) and the night backfill of the readings received before 0550.
import { LOCK_SQL, STATE_SQL } from './rollup-write-sql.mjs';

/**
 * CVL-717 part A: each LCP reading counted per (UTC day it occurred, page, value) in rollup_lcp_day (0550), folded in by
 * the event slice like the click rollup: exactly the readings the watch sweep's lcp store takes (watch-baselines.ts
 * BASELINE_SQL.lcp: a web_vitals row whose lcp is a JSON number, internal ones included, a null path read as '/'),
 * counted once each as it arrives (the slice is received_at > $2 to <= $3, the events watermark). Exact values, so a p75
 * over them is the store's. Outside build(): no rule version and no pinned statement set moves (rollup-v389-scaffold).
 * $1 site, $2 the slice's low watermark, $3 its high one.
 */
export const LCP_SLICE_SQL = `insert into rollup_lcp_day as t (workspace_id, day, path, lcp, n)
select $1, (e.occurred_at at time zone 'UTC')::date, coalesce(e.path, '/'), (e.properties->>'lcp')::double precision, count(*)::int
  from events_v2 e
 where e.workspace_id = $1 and e.event_key = 'web_vitals' and jsonb_typeof(e.properties->'lcp') = 'number'
   and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz
 group by 2, 3, 4
on conflict (workspace_id, day, path, lcp) do update set n = t.n + excluded.n`;
/** CVL-717: the days the watch reads (14 whole, the rolling 15th, today) and one more; older rows go at the prune. */
export const LCP_KEEP_DAYS = 16;
// [removed when published: a note that named a real site or a private business detail]
export const LCP_PRUNE_SQL = `delete from rollup_lcp_day where workspace_id = $1 and day < $2::date - ${LCP_KEEP_DAYS}`;
/** CVL-717: a rebuild of the event grains refolds the readings from nothing too, so they are never counted twice. */
export const LCP_RESET_SQL = 'delete from rollup_lcp_day where workspace_id = $1';
/** CVL-485's batches for a moved rule version: the site's oldest day of readings each time, with how many rows went. */
export const LCP_RESET_BATCH_SQL = `with oldest as (select min(day) d from rollup_lcp_day where workspace_id = $1),
d as (delete from rollup_lcp_day where workspace_id = $1 and day <= (select d from oldest) returning 1)
select count(*)::int n from d`;

// THE BACKFILL. rollup_lcp_day (0550) for the readings the writer never folded, those received before 0550 was
// applied, so part B's speed read has the whole fortnight on its first day (scripts/backfill-lcp-rollup.ts runs it).
//
// Every read is a range on received_at (review #2029: events_v2 is partitioned by received_at, and nothing indexes
// occurred_at for web_vitals with internal readings included, so a read keyed on occurred_at alone scans the site's
// whole history). Two passes:
//   1. STAGE. The site's watermark wm0 (STATE_SQL), then its readings received in (first day − 5 min, wm0], in windows
//      of STAGE_WINDOW_MS on (workspace_id, event_key, received_at): each raw row read once, each statement small. The
//      floor is exact under ingest's clamp (occurred_at ≤ received_at + 5 min, rollup-fixture.ts). Counted per (UTC day
//      it occurred, page, value) and kept in this process. No lock: the rows received by wm0 no longer change.
// [removed when published: a note that named a real site or a private business detail]
//      lock (LOCK_SQL): it reads the watermark wm again and SETS each key to its staged count plus its readings received
//      in (wm0, wm], a short range. That is what the writer holds once it has folded to wm, and it adds only readings
//      received after its watermark: a batch never counts one twice, a rerun writes the same, and a slice between two
//      batches is safe. A key nothing staged has no reading received by wm0, so the writer holds all of it. Nothing is
//      deleted. A watermark behind wm0 (a rebuild started) stops the run 'rebuilt': the rebuild refolds the readings
//      itself, and a rerun after it stages afresh.
// --apply reads and writes only 02:00–04:00 UTC (checked before every statement); a busy site lock is tried three
// times, a second apart, then the run stops 'locked'. Every statement has a 30 s statement_timeout.
const TIMEOUT = `select set_config('statement_timeout', '30s', true)`;
const LCP = `(e.properties->>'lcp')::double precision`;
const READINGS = `from events_v2 e where e.workspace_id = $1 and e.event_key = 'web_vitals' and jsonb_typeof(e.properties->'lcp') = 'number'`;
/** The staging read's window on received_at: about a quarter of a busy site's day of readings each. */
export const STAGE_WINDOW_MS = 6 * 3_600_000;

/** Stage: the readings received in ($2, $3] that occurred on or after the day $4, by UTC day, page and value. */
export const LCP_STAGE_SQL = `select to_char((e.occurred_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day, coalesce(e.path, '/') as path,
       ${LCP} as lcp, count(*)::int as n
  ${READINGS}
   and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz
   and e.occurred_at >= $4::date::timestamp at time zone 'UTC'
 group by 1, 2, 3`;

/** Write: day $2's keys ($3 paths, $4 values, $5 staged counts), each SET to its staged count plus its readings
 *  received in ($6, $7] (wm0, the watermark now). */
export const LCP_SET_SQL = `with s as (select * from unnest($3::text[], $4::double precision[], $5::int[]) as s(path, lcp, n)),
late as (select coalesce(e.path, '/') as path, ${LCP} as lcp, count(*)::int as n
  ${READINGS}
   and e.received_at > $6::timestamptz and e.received_at <= $7::timestamptz
   and e.occurred_at >= $2::date::timestamp at time zone 'UTC' and e.occurred_at < ($2::date + 1)::timestamp at time zone 'UTC'
 group by 1, 2)
insert into rollup_lcp_day as t (workspace_id, day, path, lcp, n)
select $1, $2::date, s.path, s.lcp, s.n + coalesce(late.n, 0) from s left join late on late.path = s.path and late.lcp = s.lcp
on conflict (workspace_id, day, path, lcp) do update set n = excluded.n
  -- CVL-717 platform-wide: a key that already holds its count is left alone (never rewritten); only a missing or wrong
  -- one is written, and each written key is counted.
  where t.n is distinct from excluded.n
returning 1`;

/** CVL-717 platform-wide, the read-back: a site's stored count per UTC day in [$2, $3]. */
export const LCP_STORED_SQL = `select day::text as day, sum(n)::int as n from rollup_lcp_day
 where workspace_id = $1 and day >= $2::date and day <= $3::date group by 1`;

/** CVL-717 platform-wide: the sites the backfill fills, every one whose rollup is ready (it has a watermark to fill to),
 *  oldest first; $2 one site only (--workspace), $3 sites left out (--except, e.g. one already filled). */
export const LCP_SITES_SQL = `select w.id, w.name from workspaces w
  join rollup_state s on s.workspace_id = w.id and s.status = 'ready'
 where ($1::uuid is null or w.id = $1::uuid) and not (w.id = any ($2::uuid[]))
 order by w.created_at, w.id`;

/**
 * The sites to fill: { only?: id, except?: ids }.
 * @param {{ query: Function }} driver
 * @param {{ only?: string | null, except?: string[] }} [opts]
 */
export async function lcpBackfillSites(driver, { only = null, except = [] } = {}) {
  return driver.query(LCP_SITES_SQL, [only, except]);
}

const DAY_MS = 86_400_000;
const offPeak = (d) => d.getUTCHours() >= 2 && d.getUTCHours() < 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wmMs = (s) => (s?.has_state && s.events_wm && s.events_wm !== '-infinity' ? Date.parse(s.events_wm) : null);

/**
 * One site's last `days` UTC days (today included), oldest first. Dry run (apply false): stages and reports each day's
 * readings and the rows it would write, nothing written.
 * @param {{ query: Function, transaction: Function }} driver
 * @param {string} ws
 * @param {{ apply?: boolean, days?: number, batchSize?: number, sleepMs?: number, lockWaitMs?: number, clock?: () => Date }} [opts]
 * @returns {Promise<{ days: Array<{ day: string, readings: number, rows: number, batches: number, written: number, storedBefore: number, storedAfter: number }>,
 *   stopped: null | 'window' | 'locked' | 'rebuilt', reads: number, coverage: { days: number, before: number, after: number } }>}
 * CVL-717 platform-wide: each day also reads back the count stored before and after (`coverage`: of the days with readings,
 * how many hold at least the readings received by the watermark), and `written` is the keys this run wrote: a key already
 * right is never rewritten.
 */
export async function backfillLcpDays(driver, ws, { apply = false, days = LCP_KEEP_DAYS, batchSize = 1000, sleepMs = 200, lockWaitMs = 1000, clock = () => new Date() } = {}) {
  /** @type {{ days: Array<{ day: string, readings: number, rows: number, batches: number }>, stopped: null | 'window' | 'locked' | 'rebuilt', reads: number }} */
  const out = { days: [], stopped: null, reads: 0, coverage: { days: 0, before: 0, after: 0 } };
  const today = Date.parse(`${clock().toISOString().slice(0, 10)}T00:00:00Z`);
  const first = today - (days - 1) * DAY_MS;
  const dayList = Array.from({ length: days }, (_, i) => new Date(first + i * DAY_MS).toISOString().slice(0, 10));
  const read = async (sql, params) => driver.transaction(async (tx) => { await tx.query(TIMEOUT); return tx.query(sql, params); });

  // 1. Stage.
  const wm0 = wmMs((await driver.query(STATE_SQL, [ws]))[0]);
  /** @type {Map<string, Map<string, { path: string, lcp: number, n: number }>>} */
  const staged = new Map(dayList.map((d) => [d, new Map()]));
  for (let lo = first - 5 * 60_000; wm0 !== null && lo < wm0; lo += STAGE_WINDOW_MS) {
    if (apply && !offPeak(clock())) { out.stopped = 'window'; return out; }
    const hi = Math.min(lo + STAGE_WINDOW_MS, wm0);
    out.reads += 1;
    for (const r of await read(LCP_STAGE_SQL, [ws, new Date(lo).toISOString(), new Date(hi).toISOString(), dayList[0]])) {
      const keys = staged.get(r.day);
      // ponytail: a day after today needs wm0 past midnight while the clock is in 02:00–04:00 of today (a day of clock
      // skew between this and the writer): not reached, so not staged.
      if (!keys) continue;
      const k = `${r.path}\u0000${r.lcp}`;
      const had = keys.get(k);
      if (had) had.n += r.n; else keys.set(k, { path: r.path, lcp: r.lcp, n: r.n });
    }
  }
  const stored = async () => new Map((await read(LCP_STORED_SQL, [ws, dayList[0], dayList[dayList.length - 1]])).map((r) => [r.day, r.n]));
  const before = await stored();
  for (const [day, keys] of staged) {
    const s = before.get(day) ?? 0;
    out.days.push({ day, readings: [...keys.values()].reduce((a, k) => a + k.n, 0), rows: keys.size, batches: 0, written: 0, storedBefore: s, storedAfter: s });
  }
  /** Of the days with readings, those whose stored count holds them all (the writer adds only readings received later). */
  const covered = (key) => out.days.filter((d) => d.readings > 0 && d[key] >= d.readings).length;
  out.coverage = { days: out.days.filter((d) => d.readings > 0).length, before: covered('storedBefore'), after: covered('storedBefore') };
  if (!apply || wm0 === null) return out;

  // 2. Write.
  for (const row of out.days) {
    const keys = [...staged.get(row.day).values()].sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : x.lcp - y.lcp));
    for (let b = 0; b < keys.length; b += batchSize) {
      if (!offPeak(clock())) { out.stopped = 'window'; return out; }
      const part = keys.slice(b, b + batchSize);
      /** @type {'done' | 'busy' | 'rebuilt'} */
      let got = 'busy';
      for (let t = 0; t < 3 && got === 'busy'; t++) {
        if (t > 0) await sleep(lockWaitMs);
        got = await driver.transaction(async (tx) => {
          const [lock] = await tx.query(LOCK_SQL, [ws]);
          if (!lock?.ok) return 'busy';
          const wm = wmMs((await tx.query(STATE_SQL, [ws]))[0]);
          if (wm === null || wm < wm0) return 'rebuilt';
          await tx.query(TIMEOUT);
          const set = await tx.query(LCP_SET_SQL, [ws, row.day, part.map((k) => k.path), part.map((k) => k.lcp), part.map((k) => k.n),
            new Date(wm0).toISOString(), new Date(wm).toISOString()]);
          row.written += set.length;
          return 'done';
        });
      }
      if (got !== 'done') { out.stopped = got === 'busy' ? 'locked' : 'rebuilt'; return out; }
      row.batches += 1;
      if (sleepMs) await sleep(sleepMs);
    }
  }
  // The read-back: what each day holds now.
  const after = await stored();
  for (const d of out.days) d.storedAfter = after.get(d.day) ?? 0;
  out.coverage.after = covered('storedAfter');
  return out;
}
