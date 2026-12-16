// CVL-863: the backfill of rollup_vitals_day (0605), scripts/backfill-vitals-rollup.ts runs it. Without it a site's
// table holds whole days only from its marker on (the first fold after 0605 was applied), so the digest's speed read
// takes raw events for its 8 days, and the page-speed tool for its 30, until the table has grown into them. This
// fills the kept days before the marker with the readings received before the writer started, then moves the marker
// back to the first of them, so the reads take the table from the next run on.
//
// The same two passes as CVL-717's LCP backfill (rollup-lcp.mjs backfillLcpDays), with the same reasons:
//   1. STAGE. The site's watermark wm0, then its readings received in (first day − CLAMP_SLACK_MS, wm0], in windows of
// [removed when published: a note that named a real site or a private business detail]
//      event_key, received_at), that occurred in [first day, marker). Counted per (UTC day, page, metric, value) in this
//      process. No lock: the rows received by wm0 no longer change.
//   2. WRITE. Per day, its keys, at most `batchSize` a batch, each batch one transaction under the writer's site lock:
//      it reads the watermark wm again and SETS each key to its staged count plus its readings received in (wm0, wm].
//      That is what a writer folding from nothing would hold at wm, and the writer adds only readings received after
//      its watermark, so a batch never counts one twice and a rerun writes the same. A key nothing staged has no
//      reading received by wm0: the writer holds all of it. Nothing is deleted.
//   3. THE READ-BACK, per day under the lock: the stored count must equal the day's staged readings plus its readings
//      received in (wm0, wm]. Under the lock it reads only the rollup table's day and the run's own span of events, never
//      the month before (CVL-863 night 2: a read-back of (day − 1 h, wm] held the busiest finished site's lock 27.6 s). It
//      checks every write (a batch counted twice or missed shows as a day short); a staging read is checked by the
//      windows being contiguous, (lo, lo + stageWindowMs], whatever their size (tests).
//   4. THE MARKER, last, in its own transaction under the lock, only if the marker is still the one the run started
//      from and the watermark has not gone back: moved to the first day. Until then the reads take those days raw, as
//      before the run; a run that stops leaves them exactly as they were.
// A watermark behind wm0 (a rebuild started) stops the run 'rebuilt': the rebuild refolds from nothing and writes a
// -infinity marker itself. The run reads and writes only 02:00–04:00 UTC, a dry run too (it reads what --apply reads:
// a booked-slot read; checked before every statement); a busy site lock is tried three times, `lockWaitMs` apart, then
// the run stops 'locked'. Every statement has a 10 s cap (STATEMENT_CAP), so none runs longer, contention or not; a
// statement at the cap stops the run 'cap'. No statement starts in a quiet span (quietMs): the run waits.
import { STAGE_WINDOW_MS } from './rollup-lcp.mjs';
import { METRICS, VITALS_KEEP_DAYS, VITALS_MARKER } from './rollup-vitals-read.mjs';
import { LOCK_SQL, STATE_SQL } from './rollup-write-sql.mjs';

/** CVL-863 night 2 (owner's watch rule): no fill statement runs past 10 s. */
export const STATEMENT_CAP = '10s';
const TIMEOUT = `select set_config('statement_timeout', '${STATEMENT_CAP}', true)`;
const VALUE = `(e.properties->>m.metric)::double precision`;
const READINGS = `from events_v2 e cross join ${METRICS}
 where e.workspace_id = $1 and e.event_key = 'web_vitals' and not e.is_internal and jsonb_typeof(e.properties->m.metric) = 'number'`;

/** Stage: the readings received in ($2, $3] that occurred in [$4, $5) (UTC days), by day, page, metric and value. */
export const VITALS_STAGE_SQL = `select to_char((e.occurred_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day, coalesce(e.path, '/') as path,
       m.metric, ${VALUE} as value, count(*)::int as n
  ${READINGS}
   and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz
   and e.occurred_at >= $4::date::timestamp at time zone 'UTC' and e.occurred_at < $5::date::timestamp at time zone 'UTC'
 group by 1, 2, 3, 4`;

/** Write: day $2's keys ($3 paths, $4 metrics, $5 values, $6 staged counts), each SET to its staged count plus its
 *  readings received in ($7, $8] (wm0, the watermark now). A key already right is left alone. */
export const VITALS_SET_SQL = `with s as (select * from unnest($3::text[], $4::text[], $5::double precision[], $6::int[]) as s(path, metric, value, n)),
late as (select coalesce(e.path, '/') as path, m.metric, ${VALUE} as value, count(*)::int as n
  ${READINGS}
   and e.received_at > $7::timestamptz and e.received_at <= $8::timestamptz
   and e.occurred_at >= $2::date::timestamp at time zone 'UTC' and e.occurred_at < ($2::date + 1)::timestamp at time zone 'UTC'
 group by 1, 2, 3)
insert into rollup_vitals_day as t (workspace_id, day, path, metric, value, n)
select $1, $2::date, s.path, s.metric, s.value, s.n + coalesce(late.n, 0) from s left join late using (path, metric, value)
on conflict (workspace_id, day, path, metric, value) do update set n = excluded.n where t.n is distinct from excluded.n
returning 1`;

/** The site's marker day, as text ('-infinity' for a site folded from nothing). */
export const VITALS_MARKER_DAY_SQL = `select day::text as day from rollup_vitals_day where workspace_id = $1 and metric = '${VITALS_MARKER}'`;
/** The marker moved back to $2, only from the day $3 the run started from. */
export const VITALS_MOVE_MARKER_SQL = `update rollup_vitals_day set day = $2::date
 where workspace_id = $1 and metric = '${VITALS_MARKER}' and day = $3::date returning 1`;
/** The read-back: a site's stored readings per UTC day in [$2, $3). */
export const VITALS_STORED_SQL = `select day::text as day, sum(n)::int as n from rollup_vitals_day
 where workspace_id = $1 and metric <> '${VITALS_MARKER}' and day >= $2::date and day < $3::date group by 1`;
/** The read-back's late part: per UTC day in [$4, $5), the readings (one per metric) received in ($2, $3]. */
export const VITALS_LATE_DAYS_SQL = `select to_char((e.occurred_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day, count(*)::int as n
  ${READINGS}
   and e.received_at > $2::timestamptz and e.received_at <= $3::timestamptz
   and e.occurred_at >= $4::date::timestamp at time zone 'UTC' and e.occurred_at < $5::date::timestamp at time zone 'UTC'
 group by 1`;
/** The sites: ready, with a marker on a real day (one folded from nothing holds every day already), oldest first;
 *  $1 one site only (--workspace), $2 sites left out (--except). */
export const VITALS_SITES_SQL = `select w.id from workspaces w
  join rollup_state s on s.workspace_id = w.id and s.status = 'ready'
  join rollup_vitals_day r on r.workspace_id = w.id and r.metric = '${VITALS_MARKER}' and r.day > '-infinity'::date
 where ($1::uuid is null or w.id = $1::uuid) and not (w.id = any ($2::uuid[]))
 order by w.created_at, w.id`;

/** @param {{ query: Function }} driver @param {{ only?: string | null, except?: string[] }} [opts] */
export async function vitalsBackfillSites(driver, { only = null, except = [] } = {}) {
  // CVL-863 night 2: capped like every other fill statement (STATEMENT_CAP).
  return driver.transaction(async (tx) => { await tx.query(TIMEOUT); return tx.query(VITALS_SITES_SQL, [only, except]); });
}

const DAY_MS = 86_400_000;
// Ingest clamps occurred_at to at most 5 minutes after its own clock, which it reads just after receivedAt
// (.archive/web/app/api/ingest/route.ts), so a reading can happen a little more than 5 minutes after it was received.
// Both the staging and the read-back start this far before a day: 1 hour, the slack CVL-442 chose for the same clamp.
export const CLAMP_SLACK_MS = 3_600_000;
const offPeak = (d) => d.getUTCHours() >= 2 && d.getUTCHours() < 4;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// [removed when published: a note that named a real site or a private business detail]
// within a minute after a five-minute mark, while the five-minute jobs (the writer, the hourly fold, alert grouping)
// logged 8 slow statements in its 13 minutes; their slow statements end up to 112 s after a mark (with or without the
// fill). So no statement starts from QUIET_BEFORE_MS before a mark to QUIET_AFTER_MS after it, nor from 03:05 to 03:25Z (the 03:00Z jobs' read burst, 03:09–03:22Z on 23–24 Nov). Every
// read is still capped (STATEMENT_CAP); this keeps the fill and those jobs off each other.
// Nor from 02:05:00 to 02:12:00Z: the nightly replay sweep (cron 02:05, its container ran 02:06:56–02:09:10Z on 26 Nov).
// [removed when published: a note that named a real site or a private business detail]
// then) it never took 10 s. One night's log, so the span is a precaution, not a measured need.
const FIVE_MIN = 300_000;
export const QUIET_BEFORE_MS = 15_000;
export const QUIET_AFTER_MS = 120_000;
const BURST_FROM_MS = (3 * 60 + 5) * 60_000;
const BURST_TO_MS = (3 * 60 + 25) * 60_000;
const SWEEP_FROM_MS = (2 * 60 + 5) * 60_000;
const SWEEP_TO_MS = (2 * 60 + 12) * 60_000;
/** How long from `now` until a statement may start: 0 outside every quiet span. */
export function quietMs(now) {
  const t = now.getTime();
  let u = t;
  for (;;) {
    const ofDay = u % 86_400_000;
    const into = u % FIVE_MIN;
    if (ofDay >= BURST_FROM_MS && ofDay < BURST_TO_MS) u += BURST_TO_MS - ofDay;
    else if (ofDay >= SWEEP_FROM_MS && ofDay < SWEEP_TO_MS) u += SWEEP_TO_MS - ofDay;
    else if (into < QUIET_AFTER_MS) u += QUIET_AFTER_MS - into;
    else if (into >= FIVE_MIN - QUIET_BEFORE_MS) u += FIVE_MIN - into + QUIET_AFTER_MS;
    else return u - t;
  }
}
const wmMs = (s) => (s?.has_state && s.status === 'ready' && s.events_wm && s.events_wm !== '-infinity' ? Date.parse(s.events_wm) : null);
const iso = (t) => new Date(t).toISOString();

/**
 * One site: its kept days before its marker (from the readers' floor, today − (VITALS_KEEP_DAYS − 2), as the reads
 * take it), oldest first. Dry run (apply false): stages and reports each day's readings and rows, writes nothing.
 * `coverage`: of the days with readings, how many the table held in full before the run (stored >= staged), and after
 * it, exactly: read under the writer's lock, each day's stored count equals its staged readings plus those received
 * since wm0, so a reading counted twice or missed shows as a day short of N/N.
 * @param {{ query: Function, transaction: Function }} driver
 * @param {string} ws
 * @param {{ apply?: boolean, batchSize?: number, sleepMs?: number, lockWaitMs?: number, clock?: () => Date, wait?: (ms: number) => Promise<void> }} [opts]
 */
/** Between two tries of a busy site lock: 30 s, so three tries outlast one whole writer run (24–38 s for every site,
 *  measured 24 Nov 02:15–02:30Z) and the run stops 'locked' only when something else holds the site. */
export const LOCK_WAIT_MS = 30_000;
export async function backfillVitalsDays(driver, ws, opts = {}) {
  const stageWindowMin = Math.round((opts.stageWindowMs ?? STAGE_WINDOW_MS) / 60_000);
  // stageMaxMs, writeMaxMs, readbackMaxMs: the longest single statement of each step (read-back: its locked part).
  const out = { days: [], stopped: null, reads: 0, marker: null, movedTo: null, short: [], coverage: { days: 0, before: 0, after: 0 }, step: null, day: null,
    stageWindowMin, stageMaxMs: 0, writeMaxMs: 0, readbackMaxMs: 0 };
  try {
    return await fill(driver, ws, opts, out);
  } catch (err) {
    // A statement cancelled at its cap (exactly Postgres 57014, "canceling statement due to statement timeout") is
    // not a wrong count: nothing after it ran, so the marker is where it was. It stops the run as 'cap', with the step
    // and day, apart from 'short' (a count that differs). Any other error, a cancel by hand included, is thrown.
    if (err?.code === '57014' && /statement timeout/.test(String(err?.message))) { out.stopped = 'cap'; return out; }
    throw err;
  }
}

async function fill(driver, ws, { apply = false, batchSize = 1000, sleepMs = 200, lockWaitMs = LOCK_WAIT_MS, stageWindowMs = STAGE_WINDOW_MS, untilMs = null, clock = () => new Date(), wait = sleep }, out) {
  // untilMs (a dry run only): a window boundary at that instant, and each day's staged readings received by then
  // (readingsUntil), to set beside an earlier dry run's figures taken at that watermark. Equal, or the stage counts twice.
  if (apply && untilMs !== null) throw new Error('untilMs is for a dry run only');
  /** In the window: wait out a quiet span, then say whether the window is still open. Outside it: false at once. Every
   *  statement is preceded by it, so nothing starts at or after 04:00Z, whatever wait came before. */
  const go = async () => {
    const now = clock();
    if (!offPeak(now)) return false;
    const q = quietMs(now);
    if (!q) return true;
    await wait(q);
    return offPeak(clock());
  };
  const why = (got) => (got === 'busy' ? 'locked' : got === 'window' ? 'window' : 'rebuilt');
  const read = async (sql, params) => driver.transaction(async (tx) => { await tx.query(TIMEOUT); return tx.query(sql, params); });
  const timed = async (key, p) => { const t = Date.now(); try { return await p; } finally { out[key] = Math.max(out[key], Date.now() - t); } };
  if (!(await go())) { out.stopped = 'window'; return out; }
  const marker = (await read(VITALS_MARKER_DAY_SQL, [ws]))[0]?.day ?? null;
  out.marker = marker;
  const today = Date.parse(`${clock().toISOString().slice(0, 10)}T00:00:00Z`);
  const first = today - (VITALS_KEEP_DAYS - 2) * DAY_MS;
  const end = marker && marker !== '-infinity' ? Date.parse(`${marker}T00:00:00Z`) : null;
  if (!(await go())) { out.stopped = 'window'; return out; }
  const wm0 = wmMs((await read(STATE_SQL, [ws]))[0]);
  if (end === null || end <= first || wm0 === null) return out; // nothing before the marker to fill
  const dayList = Array.from({ length: (end - first) / DAY_MS }, (_, i) => iso(first + i * DAY_MS).slice(0, 10));

  // 1. Stage.
  out.step = 'stage';
  const staged = new Map(dayList.map((d) => [d, new Map()]));
  const sums = () => new Map([...staged].map(([d, keys]) => [d, [...keys.values()].reduce((a, k) => a + k.n, 0)]));
  let untilSums = untilMs !== null && untilMs <= first - CLAMP_SLACK_MS ? sums() : null;
  for (let lo = first - CLAMP_SLACK_MS, hi; lo < wm0; lo = hi) {
    hi = Math.min(lo + stageWindowMs, wm0);
    if (untilMs !== null && untilMs > lo && untilMs < hi) hi = untilMs;
    if (!(await go())) { out.stopped = 'window'; return out; }
    out.reads += 1;
    // [removed when published: a note that named a real site or a private business detail]
    for (const r of await timed('stageMaxMs', read(VITALS_STAGE_SQL, [ws, iso(lo), iso(hi), dayList[0], marker]))) {
      const keys = staged.get(r.day);
      const k = `${r.path}\u0000${r.metric}\u0000${r.value}`;
      const had = keys.get(k);
      if (had) had.n += r.n; else keys.set(k, { path: r.path, metric: r.metric, value: r.value, n: r.n });
    }
    if (hi === untilMs) untilSums = sums();
  }
  // An instant past wm0 is never reached: readingsUntil is then left out (not comparable). At wm0 it is the last window's end.
  const stored = async () => new Map((await read(VITALS_STORED_SQL, [ws, dayList[0], marker])).map((r) => [r.day, r.n]));
  if (!(await go())) { out.stopped = 'window'; return out; }
  const before = await stored();
  for (const [day, keys] of staged) {
    const s = before.get(day) ?? 0;
    out.days.push({ day, readings: [...keys.values()].reduce((a, k) => a + k.n, 0), rows: keys.size, batches: 0, written: 0, storedBefore: s, storedAfter: s,
      ...(untilSums ? { readingsUntil: untilSums.get(day) } : {}) });
  }
  const covered = (key) => out.days.filter((d) => d.readings > 0 && d[key] >= d.readings).length;
  out.coverage = { days: out.days.filter((d) => d.readings > 0).length, before: covered('storedBefore'), after: covered('storedBefore') };
  if (!apply) return out;

  /** One transaction under the writer's lock, tried three times; the watermark must not have gone back. 'window' when
   *  the window closed during the wait for a retry. */
  const locked = async (fn) => {
    let got = 'busy';
    for (let t = 0; t < 3 && got === 'busy'; t++) {
      if (t > 0) {
        await wait(lockWaitMs);
        if (!(await go())) return 'window';
      }
      got = await driver.transaction(async (tx) => {
        await tx.query(TIMEOUT);
        const [lock] = await tx.query(LOCK_SQL, [ws]);
        if (!lock?.ok) return 'busy';
        const wm = wmMs((await tx.query(STATE_SQL, [ws]))[0]);
        if (wm === null || wm < wm0) return 'rebuilt';
        return fn(tx, wm);
      });
    }
    return got;
  };

  // 2. Write.
  out.step = 'write';
  for (const row of out.days) {
    out.day = row.day;
    const keys = [...staged.get(row.day).values()];
    for (let b = 0; b < keys.length; b += batchSize) {
      if (!(await go())) { out.stopped = 'window'; return out; }
      const part = keys.slice(b, b + batchSize);
      const got = await locked(async (tx, wm) => {
        const set = await timed('writeMaxMs', tx.query(VITALS_SET_SQL, [ws, row.day, part.map((k) => k.path), part.map((k) => k.metric), part.map((k) => k.value),
          part.map((k) => k.n), iso(wm0), iso(wm)]));
        row.written += set.length;
        return 'done';
      });
      if (got !== 'done') { out.stopped = why(got); return out; }
      row.batches += 1;
      if (sleepMs) await sleep(sleepMs);
    }
  }
  // 3. The read-back: per day, under the writer's lock, the stored count must equal the day's staged readings (received
  //    by wm0) plus its readings received in (wm0, wm] (header, 3). A day short or over stops the run before the marker
  //    moves, so the reads stay raw there.
  out.step = 'readback';
  for (const d of out.days) {
    if (!(await go())) { out.stopped = 'window'; return out; }
    out.day = d.day;
    const t0 = Date.parse(`${d.day}T00:00:00Z`), next = iso(t0 + DAY_MS).slice(0, 10);
    const got = await locked(async (tx, wm) => {
      const held = Date.now();
      d.storedAfter = (await tx.query(VITALS_STORED_SQL, [ws, d.day, next]))[0]?.n ?? 0;
      d.expected = d.readings + ((await tx.query(VITALS_LATE_DAYS_SQL, [ws, iso(wm0), iso(wm), d.day, next]))[0]?.n ?? 0);
      d.lockMs = Date.now() - held; // the writer skips this site while the lock is held
      out.readbackMaxMs = Math.max(out.readbackMaxMs, d.lockMs);
      return 'done';
    });
    if (got !== 'done') { out.stopped = why(got); return out; }
  }
  out.coverage.after = out.days.filter((d) => d.readings > 0 && d.storedAfter === d.expected).length;
  out.short = out.days.filter((d) => d.storedAfter !== d.expected).map((d) => d.day);
  if (out.short.length) { out.stopped = 'short'; return out; }
  // 4. The marker, last, in its own transaction (header, 4).
  out.step = 'marker';
  out.day = null;
  if (!(await go())) { out.stopped = 'window'; return out; }
  const moved = await locked(async (tx) => ((await tx.query(VITALS_MOVE_MARKER_SQL, [ws, dayList[0], marker])).length ? 'done' : 'rebuilt'));
  if (moved !== 'done') { out.stopped = why(moved); return out; }
  out.movedTo = dayList[0];
  return out;
}
