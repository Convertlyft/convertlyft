/**
 * ROLLUP PARITY, NIGHTLY — the by-hand gate (scripts/rollup-parity.mjs, ROLLUPS-DESIGN.md §4) cut
 * down to what can run against production every night without queueing behind people's reads.
 *
 *   npm run rollup-parity          # Railway cron, 01:33 UTC (scripts/railway-fleet.mjs)
 *
 * Per site with a rollup_state row: YESTERDAY in its report zone only, on /summary, /analytics,
 * /paths and /heatmap-pages, each as the gate's one statement `select (raw) raw, (rollup) roll`.
 * /live and the dateless heatmap read are left to the by-hand gate: both reach past one day.
 *
 * BOUNDED, MEASURED ON PRODUCTION 2026-10-16 (EXPLAIN ANALYZE, read-only): yesterday's /analytics
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * `set local statement_timeout` — SET LOCAL because Supavisor's transaction mode ignores a timeout
 * sent at connect (driver.ts, VERCEL_POOL), and never role-wide.
 *
 * LARGE SITES ARE COMPARED, NOT SKIPPED (release coordinator, 2026-10-17, decision A). The first
 * [removed when published: a note that named a real site or a private business detail]
 * four day reads, one after another, each under LARGE_STATEMENT_TIMEOUT_MS. Hour slices were ruled
 * out: these reads are not additive (uniques, percentiles, rankings) and the incident this job exists
 * for was a uniques over-count. Every read's time is in the marker (durations_ms, total_ms); the ops
 * alerter's digest says so when a run passes PARITY_SLOW_MS.
 *
 * FAIL CLOSED: a comparison that hits its timeout fails the run, like a difference. Not compared is
 * not "fine". CVL-921 S15 (owner 15 Nov): nor is a site held for a moved rule version — its night is
 * "not compared", never ok.
 *
 * WEEKLY (CVL-921 S15, `npm run rollup-parity-weekly`, its own Railway service): the nightly cut reads one
 * [removed when published: a note that named a real site or a private business detail]
 * raw over 7 and 30 days ending yesterday against what the real reader (readRolledUp) serves, from the
 * hour rows and from the day rows, in one read-only snapshot. Anything not compared fails it.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * and between two of the five-minute rollup writer's ticks (it reads one snapshot either way).
 *
 * A difference (or a site written by another rule version) fails the run: recordJobRun posts the
 * failure to the platform errors table, and the ops alerter's job_failing rule pages on the second
 * failed night. Detail names site, endpoint and field path — never a value, which can be a URL.
 *
 * CVL-940 (owner accepted the late-change gap, 16 Nov; CVL-507 stands): a difference made by visits changed after
 * their hour was folded — marked internal later, or their source moved — is named in the detail as explained and does
 * not fail the night (rollup-parity-sql.mjs: sourceMovedOnly, LATE_INTERNAL_SQL). Anything else still fails it.
 *
 * CVL-947 (Bugs Lead, #2605): the reads compare only what they return, so a wrong stored cell no read uses passed.
 * 'grains' compares every event-grain hour cell of the day but move's (bounded: moves stay with /paths) with the writer's
 * own re-derivation from raw (GRAINS_RAW_SQL), on a site whose event rows the writer's current rule wrote
 * (ROLLUP_EVENTS_V); the two rules above apply to it too.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { zoned } from '../apps/web/report-tz-sql.mjs';
// @ts-ignore — plain ESM JavaScript without types. Two tsconfigs include this file and only one of them resolves .mjs types, so @ts-expect-error is unused in the other.
import { asFoldedSql, EVENTS_COLS_SQL, LATE_INTERNAL_SQL, PARITY_ENDPOINTS, pageDetailPath, ROLLUP_EVENTS_V, ROLLUP_EVENTS_V_389, ROLLUP_SESSIONS_V_389, ROLLUP_SESSIONS_V_COUNTRY, ROLLUP_TZ, eventsVersionOk, parityDiff, paritySql, sessionsVersionOk, sourceMovedOnly } from '../apps/web/rollup-sql.mjs';
// @ts-ignore — plain ESM JavaScript without types (as above).
import { readRolledUp } from '../apps/web/rollup-read.mjs';
import { WEEKLY_ENDPOINTS, leafShapes, weekOf, weeklyReads } from './rollup-parity-weekly-plan';

export { WEEKLY_ENDPOINTS, leafShapes, weekOf, weeklyReads };

export const JOB = 'rollup-parity';
export const WEEKLY_JOB = 'rollup-parity-weekly';
/** Per statement. ponytail: a ceiling until the first prod timing sets it; a read past it is not compared (fails). */
export const WEEKLY_STATEMENT_TIMEOUT_MS = 900_000;
/** No comparison starts after this long (BL #2578): the rest are not compared, and the run fails. CVL-1044: Sunday 22:00
 *  UTC start (railway-fleet.mjs) → none starts after 23:00, the platform's quietest write hours (21–01 UTC, 20–29 Nov):
 *  clear of the 02–04:30 night work, the 04:45–06:30 quiet window, the 06:55–08:05 morning reads, extra-visits (23:55)
 *  and the nightly parity (01:33). The 06:45 start ran into the morning reads and the big-site jobs (CVA-261/262/263). */
export const WEEKLY_BUDGET_MS = 60 * 60_000;
export const NIGHTLY_ENDPOINTS = ['summary', 'analytics', 'paths', 'pages', 'heatmap-pages'] as const;
/** Above this many events in yesterday's report day, a site is LARGE: same reads, larger timeout. */
export const MAX_DAY_EVENTS = 20_000;
export const STATEMENT_TIMEOUT_MS = 20_000;
/** Per comparison on a large site (decision A, 2026-10-17): ~2 min measured for a 333k-event day. */
export const LARGE_STATEMENT_TIMEOUT_MS = 180_000;

export interface ParityResult {
  sites: number;
  checks: number;
  /** One line per (site, endpoint) that differed: ws prefix · endpoint · day: field paths. */
  differences: string[];
  /** Sites over MAX_DAY_EVENTS: compared under the larger timeout (ws prefix). */
  large: string[];
  timedOut: string[];
  /** Each comparison's wall time on a large site, `<ws prefix> <endpoint>` → ms. */
  durationsMs: Record<string, number>;
  totalMs: number;
  errors: string[];
  /** The day compared, per workspace id. */
  day: Record<string, string>;
  /** CVA-6: sites whose rollups wait for tonight's rebuild after a history rewrite (version -2): not compared. */
  pendingRebuild: string[];
  /** CVL-485: sites held for a moved rule version (held_since) or draining (building, no build goal): not compared. */
  held: string[];
  /** CVL-940: differences made by visits changed after their hour was folded, each line naming the cause: not a failure. */
  explained: string[];
}

interface Site { ws: string; tz: string; events_v: number; sessions_v: number; held: boolean; zone: string; yesterday: string; events: number }

const isTimeout = (e: unknown) => /statement timeout/i.test(String((e as Error)?.message ?? e));
/** A report day `n` days before `day` (YYYY-MM-DD). */
const daysBefore = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
/** The top-level fields only: deeper keys can be a page path (`movesOut./cart`), which is a value. */
const fieldNames = (diff: Array<{ path: string }>) => [...new Set(diff.map((d) => /^[^.[]*/.exec(d.path)![0]))].slice(0, 8).join(', ');
type Win = { label: string; from: string; to: string; now: number; path?: string };
type Endpoint = Extract<keyof typeof PARITY_ENDPOINTS, string>;
/** CVL-940: a difference the source rule did not explain, with the stored answer it was compared against. */
type Pending = { line: string; endpoint: Endpoint; win: Win; roll: unknown };
type LateInternal = { fits: boolean; events: number; hours: number; ids: string[] };
/**
 * [removed when published: a note that named a real site or a private business detail]
 * and the period before it, the same length again (summary-sql.mjs dataStart: `daily` and each listed page's daily
 * counts start there); every other endpoint answers for the window alone. Before firstDay nothing occurred, so the
 * unclamped day covers the same events as dataStart.
 */
const firstDayOf = (endpoint: Endpoint, win: Win) =>
  endpoint === 'summary' ? daysBefore(win.from, (Date.parse(win.to) - Date.parse(win.from)) / 86_400_000 + 1) : win.from;
/**
 * CVL-940: of one window's pending differences, those a visit marked internal after the fold accounts for: line → cause.
 * One read-only snapshot: which events were folded external and are internal now (LATE_INTERNAL_SQL), then each
 * endpoint's raw read with exactly those external again (asFoldedSql), which must equal the stored answer (BL #2605:
 * a late-marked visit explains only what it can cause). Every statement runs under the site's statement timeout. Not
 * read explains nothing: the differences fail the night as before, and the failure itself is named (`error`).
 * The late read covers every day a pending answer covers (firstDayOf), so `fits` holds over that whole span.
 */
const explainLate = (db: PgDriver, s: Site, win: Win, pending: Pending[], limitMs: number) => db.transaction(async (tx) => {
  await tx.exec('set transaction isolation level repeatable read, read only');
  await tx.exec(`set local statement_timeout = '${limitMs}ms'`);
  const done = new Map<string, string>();
  const from = pending.map((p) => firstDayOf(p.endpoint, p.win)).reduce((a, b) => (b < a ? b : a), win.from);
  const [l] = await tx.query<LateInternal>(zoned(LATE_INTERNAL_SQL, s.zone), [s.ws, from, win.to]);
  if (!l?.fits || !(l.events > 0)) return done;
  const [c] = await tx.query<{ cols: string }>(EVENTS_COLS_SQL);
  for (const p of pending) {
    const params = PARITY_ENDPOINTS[p.endpoint].params(s.ws, p.win);
    const [r] = await tx.query<{ raw: unknown }>(zoned(asFoldedSql(p.endpoint, c!.cols, params.length + 1), s.zone), [...params, l.ids]);
    const diff: Array<{ path: string }> = parityDiff(r?.raw ?? null, p.roll);
    if (diff.length === 0 || sourceMovedOnly(diff)) {
      done.set(p.line, `${l.events} event(s) in ${l.hours} hour(s) marked internal after the fold${diff.length ? '; source changed after the fold' : ''}`);
    }
  }
  return done;
}).then((done) => ({ done, error: null as unknown }), (error: unknown) => ({ done: new Map<string, string>(), error: error ?? 'failed' }));
/** CVL-921 S15: not compared is never ok — a held site fails the night, as a timeout does. */
const nightFailed = (out: ParityResult) => out.differences.length > 0 || out.errors.length > 0 || out.timedOut.length > 0 || out.held.length > 0;

// The day's size from events_v2's (workspace_id, received_at) index: an index-only count.
const paritySites = (db: PgDriver, now: Date) => db.query<Site>(
  `select r.workspace_id::text ws, r.tz, r.events_v, r.sessions_v, r.held_since is not null or (r.status = 'building' and r.build_as_of is null) held,
      w.report_timezone zone, d.y::text yesterday,
      (select count(*)::int from events_v2 e where e.workspace_id = r.workspace_id
         and e.received_at >= (d.y::timestamp at time zone w.report_timezone)
         and e.received_at < ((d.y + 1)::timestamp at time zone w.report_timezone)) events
     from rollup_state r join workspaces w on w.id = r.workspace_id
     cross join lateral (select (($1::timestamptz at time zone w.report_timezone)::date - 1) as y) d
    order by r.workspace_id`,
  [now.toISOString()],
);

export async function runRollupParity(
  db: PgDriver,
  opts: { now?: Date; maxDayEvents?: number; statementTimeoutMs?: number; largeStatementTimeoutMs?: number } = {},
): Promise<ParityResult> {
  const now = opts.now ?? new Date();
  const started = Date.now();
  const maxDayEvents = opts.maxDayEvents ?? MAX_DAY_EVENTS;
  const timeoutMs = Math.max(1, Math.floor(opts.statementTimeoutMs ?? STATEMENT_TIMEOUT_MS));
  const largeTimeoutMs = Math.max(1, Math.floor(opts.largeStatementTimeoutMs ?? LARGE_STATEMENT_TIMEOUT_MS));
  const out: ParityResult = { sites: 0, checks: 0, differences: [], large: [], timedOut: [], durationsMs: {}, totalMs: 0, errors: [], day: {}, pendingRebuild: [], held: [], explained: [] };

  const sites = await paritySites(db, now);
  out.sites = sites.length;

  for (const s of sites) {
    const id = s.ws.slice(0, 8);
    out.day[s.ws] = s.yesterday;
    // A history rewrite's pending rebuild (-2) is known-stale by design until 02–04 UTC: named, not a difference.
    if (s.events_v === -2 || s.sessions_v === -2) {
      out.pendingRebuild.push(id);
      continue;
    }
    if (s.held) {
      out.held.push(id);
      continue;
    }
    if (s.tz !== ROLLUP_TZ || !eventsVersionOk(s.events_v) || !sessionsVersionOk(s.sessions_v)) {
      out.differences.push(`${id}: written by another rule version (tz ${s.tz}, events_v ${s.events_v}, sessions_v ${s.sessions_v})`);
      continue;
    }
    const large = s.events > maxDayEvents;
    if (large) out.large.push(id);
    const limitMs = large ? largeTimeoutMs : timeoutMs;
    const w = { label: 'yesterday', from: s.yesterday, to: s.yesterday, now: now.getTime() };
    // One after another, never in parallel: a large site's reads are the heavy part of the night.
    // CVL-388 S6: visits per country, once the site's session rows carry the split (V388, and FLIP 2 keeps it).
    // S15a: sources once they carry the source_entry grain (FLIP 2). S20-2: the Errors room and QA-098:
    // Recordings' "what they did", only where the flip-2 grains were built (events and sessions both at V389).
    const endpoints = [...NIGHTLY_ENDPOINTS,
      ...(s.sessions_v === ROLLUP_SESSIONS_V_COUNTRY || s.sessions_v === ROLLUP_SESSIONS_V_389 ? ['session-countries' as const] : []),
      ...(s.sessions_v === ROLLUP_SESSIONS_V_389 ? ['sources' as const] : []),
      ...(s.events_v === ROLLUP_EVENTS_V_389 && s.sessions_v === ROLLUP_SESSIONS_V_389 ? ['errors' as const] : []),
      // CVL-388 QA-098: Recordings' "what they did" counts, only where the flip-2 grains were built.
      ...(s.events_v === ROLLUP_EVENTS_V_389 && s.sessions_v === ROLLUP_SESSIONS_V_389 ? ['sessions-did' as const] : []),
      // CVL-947: re-derived by the statement this job holds, so only where that rule wrote the site's event rows.
      ...(s.events_v === ROLLUP_EVENTS_V ? ['grains' as const] : [])];
    // Elsewhere (this job's flags are not the writer's) the cells are not compared, which is never ok (S15).
    if (s.events_v !== ROLLUP_EVENTS_V) out.differences.push(`${id} · grains · ${s.yesterday}: not compared, event rows of rule ${s.events_v}, this job's is ${ROLLUP_EVENTS_V}`);
    // [removed when published: a note that named a real site or a private business detail]
    // sides; a CLOSED day, three report days back (inside every zone's sessions_through), compares the grains themselves.
    const closed = { label: 'closed', from: daysBefore(s.yesterday, 2), to: daysBefore(s.yesterday, 2), now: now.getTime() };
    const reads: Array<readonly [Extract<keyof typeof PARITY_ENDPOINTS, string>, { label: string; from: string; to: string; now: number; path?: string }]> = [...endpoints.map((e) => [e, w] as const), ...(endpoints.includes('errors') ? [['errors', closed] as const] : [])];
    const unexplained: Pending[] = [];
    for (const [endpoint, win] of reads) {
      const name = win.label === w.label ? endpoint : `${endpoint} ${win.label}`;
      const t0 = Date.now();
      try {
        const row = await db.transaction(async (tx) => {
          await tx.exec('set transaction read only');
          await tx.exec(`set local statement_timeout = '${limitMs}ms'`);
          const [r] = await tx.query<{ raw: unknown; roll: unknown }>(zoned(paritySql(endpoint), s.zone), PARITY_ENDPOINTS[endpoint].params(s.ws, win));
          return r;
        });
        out.checks += 1;
        // CVL-852: Traffic › Pages' page detail, for the pages read's top page, compared next (when the day has a page).
        if (endpoint === 'pages') {
          const path = pageDetailPath(row?.raw ?? null);
          if (path) reads.push(['page-detail', { ...win, path }]);
        }
        // S19a: exact, but for the people-counts the rollup names as sketch estimates (within the sketch's error).
        const diff: Array<{ path: string }> = parityDiff(row?.raw ?? null, row?.roll ?? null);
        if (diff.length === 0) continue;
        // #2394 review NIT: a page-detail difference names its page, so it can be read again by hand.
        const line = `${id} · ${endpoint}${win.path ? ` ${win.path}` : ''} · ${win.from}: ${diff.length} field(s) — ${fieldNames(diff)}`;
        if (sourceMovedOnly(diff)) out.explained.push(`${line} — explained: source changed after the fold`);
        else unexplained.push({ line, endpoint, win, roll: row?.roll ?? null });
      } catch (error) {
        if (isTimeout(error)) out.timedOut.push(`${id} ${name}`);
        else out.errors.push(`${id} ${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      } finally {
        if (large) out.durationsMs[`${id} ${name}`] = Date.now() - t0;
      }
    }
    // CVL-940: the rest, per window, is explained only where the visits marked internal after the fold account for it exactly.
    const winOf = (p: Pending) => `${p.win.from} ${p.win.to}`;
    for (const key of new Set(unexplained.map(winOf))) {
      const group = unexplained.filter((p) => winOf(p) === key);
      const name = `late-change check ${group[0]!.win.from}`;
      const t0 = Date.now();
      const { done, error } = await explainLate(db, s, group[0]!.win, group, limitMs);
      if (large) out.durationsMs[`${id} ${name}`] = Date.now() - t0;
      // BL #2605: a check that timed out or failed is named where every other read's is, never only left as a difference.
      if (error) {
        if (isTimeout(error)) out.timedOut.push(`${id} ${name}`);
        else out.errors.push(`${id} ${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      }
      for (const p of group) {
        const cause = done.get(p.line);
        if (cause) out.explained.push(`${p.line} — explained: ${cause}`);
        else out.differences.push(p.line);
      }
    }
  }
  out.totalMs = Date.now() - started;

  // Fail closed: a read that timed out, or a held site, was not compared, and that is not a pass.
  const failed = nightFailed(out);
  const lines = [
    ...out.differences,
    ...out.errors,
    ...(out.timedOut.length ? [`timed out (not compared): ${out.timedOut.join(', ')}`] : []),
    ...(out.pendingRebuild.length ? [`not compared, rebuild pending after a history rewrite: ${out.pendingRebuild.join(', ')}`] : []),
    ...(out.held.length ? [`not compared, held for a moved rule version until 02–04 UTC: ${out.held.join(', ')}`] : []),
    ...(out.large.length ? [`compared as large (over ${maxDayEvents} events yesterday, ${largeTimeoutMs} ms per read): ${out.large.join(', ')}`] : []),
    ...out.explained,
  ];
  await recordJobRun(db, {
    job: JOB,
    outcome: failed ? 'failed' : 'ok',
    counts: {
      sites: out.sites, checks: out.checks, differences: out.differences.length, errors: out.errors.length,
      timed_out: out.timedOut.length, large_sites: out.large.length, pending_rebuild: out.pendingRebuild.length,
      ...(out.held.length ? { held: out.held.length } : {}),
      ...(out.explained.length ? { explained: out.explained.length } : {}),
      durations_ms: out.durationsMs, total_ms: out.totalMs,
    },
    detail: lines.length ? lines.slice(0, 30).join('; ').slice(0, 4000) : null,
    ranAt: opts.now ? opts.now.toISOString() : undefined,
  });
  return out;
}

export interface WeeklyResult {
  /* [removed when published: a note that named a real site or a private business detail] */
  sites: number;
  checks: number;
  /** ws prefix · endpoint · window (the reader's path): field names [leaf shapes]. */
  differences: string[];
  /** CVL-1044: differences the nightly's source rule explains (sourceMovedOnly), each naming the cause: not a failure. */
  explained: string[];
  /** Sites or reads left out, and why: never ok. */
  notCompared: string[];
  timedOut: string[];
  errors: string[];
  /** Compared reads per path the reader answered from (rollup, rollup-day, snapshot). */
  variants: Record<string, number>;
  /** `<ws prefix> <endpoint> <n> d` → ms, for the raw read and both reader reads. */
  durationsMs: Record<string, number>;
  totalMs: number;
  /** CVA-237: refused outside the Sunday slot (weeklySlotRefusal); nothing read, no job_runs row. */
  skipped?: string;
}

/**
 * CVA-237 (the safety net for the Railway service made under owner Q26): the weekly runs only in its Sunday slot,
 * 22:00-24:00 UTC (CVL-1044; railway-fleet.mjs schedules it at 0 22 * * 0; its budget is an hour). A Railway deploy does not run a
 * service that has a schedule, but one that has lost it runs once per deploy and is never held (railway-hold.mjs), so
 * every prod push would start it. Null inside the slot.
 */
export function weeklySlotRefusal(now: Date): string | null {
  const hour = now.getUTCHours();
  return now.getUTCDay() === 0 && hour >= 22 ? null : `outside its Sunday 22:00-24:00 UTC slot (${now.toISOString()})`;
}

type Served = { row: { blob?: unknown } | undefined; variant?: string; reason?: string | null };
const blobOf = (row: { blob?: unknown } | undefined) => row?.blob ?? row ?? null;
const SERVED = new Set(['rollup', 'rollup-day', 'snapshot']);
const weeklyFailed = (out: WeeklyResult) => out.differences.length + out.errors.length + out.timedOut.length + out.notCompared.length > 0;

/* [removed when published: a note that named a real site or a private business detail] */
export async function runWeeklyReaderParity(
  db: PgDriver,
  opts: { now?: Date; maxDayEvents?: number; statementTimeoutMs?: number; budgetMs?: number; force?: boolean; week?: number } = {},
): Promise<WeeklyResult> {
  const now = opts.now ?? new Date();
  const started = Date.now();
  const maxDayEvents = opts.maxDayEvents ?? MAX_DAY_EVENTS;
  const timeoutMs = Math.max(1, Math.floor(opts.statementTimeoutMs ?? WEEKLY_STATEMENT_TIMEOUT_MS));
  const budgetMs = opts.budgetMs ?? WEEKLY_BUDGET_MS;
  const out: WeeklyResult = { sites: 0, checks: 0, differences: [], explained: [], notCompared: [], timedOut: [], errors: [], variants: {}, durationsMs: {}, totalMs: 0 };
  const week = opts.week ?? weekOf(now);
  // funnel-daily's guard (buildFunnelDays: refuse before any read, say why in `skipped`), with one difference: no job_runs
  // row. The stale-job alert counts any ok row as work done (job-registry.mjs DID_WORK_SQL), so an ok "skipped" row from a
  // stray deploy would stand in for a missed Sunday for a week.
  const refused = opts.force ? null : weeklySlotRefusal(now);
  if (refused) return { ...out, skipped: refused };

  for (const s of await paritySites(db, now)) {
    if (s.events <= maxDayEvents) continue;
    out.sites += 1;
    const id = s.ws.slice(0, 8);
    const skip = s.events_v === -2 || s.sessions_v === -2 ? 'rebuild pending after a history rewrite'
      : s.held ? 'held for a moved rule version'
        : s.tz !== ROLLUP_TZ || !eventsVersionOk(s.events_v) || !sessionsVersionOk(s.sessions_v) ? 'written by another rule version' : null;
    if (skip) {
      out.notCompared.push(`${id}: ${skip}`);
      continue;
    }
    // One after another, never in parallel: these are the heaviest raw reads the platform makes. CVL-1044: one 30-day read
    // [removed when published: a note that named a real site or a private business detail]
    for (const { days: n, endpoint } of weeklyReads(week, out.sites - 1)) {
      const w = { label: `${n} d`, from: daysBefore(s.yesterday, n - 1), to: s.yesterday, now: now.getTime() };
      const name = `${id} ${endpoint} ${w.label}`;
      if (Date.now() - started >= budgetMs) {
        out.notCompared.push(`${name}: run budget spent`);
        continue;
      }
      const params = PARITY_ENDPOINTS[endpoint].params(s.ws, w);
      const t0 = Date.now();
      try {
        // One REPEATABLE READ snapshot: raw, the reader as this service is set, then the reader on day rows.
        const [raw, served, day] = await db.transaction(async (tx) => {
          await tx.exec('set transaction isolation level repeatable read, read only');
          await tx.exec(`set local statement_timeout = '${timeoutMs}ms'`);
          const run = (sql: string, p: unknown[]) => tx.query(sql, p);
          const snapshot = (fn: (r: typeof run) => unknown) => fn(run);
          // [removed when published: a note that named a real site or a private business detail]
          // its marked days' branch included, where the served read takes the hours (reason 'marked').
          const read = async (evenMarked = false): Promise<Served> => {
            const info: Omit<Served, 'row'> = {};
            return { row: await readRolledUp(snapshot, endpoint, params, s.zone, info, { evenMarked }), ...info };
          };
          const [r] = await run(zoned(PARITY_ENDPOINTS[endpoint].raw, s.zone), params);
          const a = await read();
          // rollup-day.mjs reads CVL_ROLLUP_DAY_READS at call time: on for this one read, then put back.
          const was = process.env.CVL_ROLLUP_DAY_READS;
          process.env.CVL_ROLLUP_DAY_READS = 'on';
          try {
            return [r as { blob?: unknown } | undefined, a, await read(true)] as const;
          } finally {
            if (was === undefined) delete process.env.CVL_ROLLUP_DAY_READS;
            else process.env.CVL_ROLLUP_DAY_READS = was;
          }
        });
        if (!SERVED.has(served.variant ?? '')) {
          out.notCompared.push(`${name}: served ${served.variant} (${served.reason})`);
          continue;
        }
        if (day.variant !== 'rollup-day') out.notCompared.push(`${name}: day rows not read (${day.variant}, ${day.reason})`);
        for (const v of day.variant === 'rollup-day' ? [served, day] : [served]) {
          out.checks += 1;
          out.variants[v.variant!] = (out.variants[v.variant!] ?? 0) + 1;
          const diff: Array<{ path: string }> = parityDiff(blobOf(raw), blobOf(v.row));
          if (!diff.length) continue;
          const line = `${id} · ${endpoint} · ${w.label} (${v.variant}): ${diff.length} field(s) — ${fieldNames(diff)} [${leafShapes(diff)}]`;
          // CVL-1044: the nightly's rule for a visit whose source moved after the fold (owner-accepted gap, 16 Nov). The late
          // internal mark is not explained here: its read spans the window, the 30-day one the heaviest of all.
          if (sourceMovedOnly(diff)) out.explained.push(`${line} — explained: source changed after the fold`);
          else out.differences.push(line);
        }
      } catch (error) {
        if (isTimeout(error)) out.timedOut.push(name);
        else out.errors.push(`${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      } finally {
        out.durationsMs[name] = Date.now() - t0;
      }
    }
  }
  out.totalMs = Date.now() - started;

  const lines = [
    ...out.differences,
    ...out.errors,
    ...(out.timedOut.length ? [`timed out (not compared): ${out.timedOut.join(', ')}`] : []),
    ...(out.notCompared.length ? [`not compared: ${out.notCompared.join(', ')}`] : []),
    ...out.explained,
  ];
  await recordJobRun(db, {
    job: WEEKLY_JOB,
    outcome: weeklyFailed(out) ? 'failed' : 'ok',
    counts: {
      sites: out.sites, checks: out.checks, differences: out.differences.length, explained: out.explained.length, errors: out.errors.length,
      timed_out: out.timedOut.length, not_compared: out.notCompared.length, variants: out.variants,
      durations_ms: out.durationsMs, total_ms: out.totalMs,
    },
    detail: lines.length ? lines.slice(0, 30).join('; ').slice(0, 4000) : null,
    ranAt: opts.now ? opts.now.toISOString() : undefined,
  });
  return out;
}

async function weeklyMain(): Promise<void> {
  const db = await openDriver();
  try {
    const out = await runWeeklyReaderParity(db).catch(async (error) => {
      await recordJobRun(db, { job: WEEKLY_JOB, outcome: 'failed', detail: `could not run: ${String((error as Error)?.message ?? error).slice(0, 300)}` }).catch(() => {});
      throw error;
    });
    if (out.skipped) {
      console.log(`${WEEKLY_JOB}: ${out.skipped}: not run`);
      return;
    }
    console.log(`${WEEKLY_JOB}: ${out.checks} comparison(s) over ${out.sites} big site(s), ${out.differences.length} difference(s),`
      + ` ${out.timedOut.length} timed out, ${out.notCompared.length} not compared, ${out.totalMs} ms`);
    for (const line of [...out.differences, ...out.errors, ...out.notCompared, ...out.timedOut.map((t) => `timed out: ${t}`)]) console.error(`${WEEKLY_JOB}: ${line}`);
    for (const line of out.explained) console.log(`${WEEKLY_JOB}: ${line}`);
    if (weeklyFailed(out)) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

async function main(): Promise<void> {
  // Its own pool, closed at the end: the job holds a connection for its few minutes and no longer.
  const db = await openDriver();
  try {
    const out = await runRollupParity(db).catch(async (error) => {
      // A run that could not start still leaves its marker, so it reads "failed", not "never ran".
      await recordJobRun(db, { job: JOB, outcome: 'failed', detail: `could not run: ${String((error as Error)?.message ?? error).slice(0, 300)}` }).catch(() => {});
      throw error;
    });
    console.log(`${JOB}: ${out.checks} comparison(s) over ${out.sites} site(s), ${out.differences.length} difference(s),`
      + ` ${out.timedOut.length} timed out, ${out.large.length} large site(s), ${out.totalMs} ms`);
    for (const line of [...out.differences, ...out.errors, ...out.timedOut.map((t) => `timed out: ${t}`)]) console.error(`${JOB}: ${line}`);
    for (const line of out.explained) console.log(`${JOB}: ${line}`);
    if (nightFailed(out)) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

// vite-node puts no script path in argv (scripts/tests/cron-entry-points.test.ts). Both npm scripts run this file;
// npm names the one it ran in npm_lifecycle_event, so `npm run rollup-parity-weekly` runs the weekly compare.
if (!process.env.VITEST) {
  const weekly = process.env.npm_lifecycle_event === WEEKLY_JOB;
  (weekly ? weeklyMain : main)().catch((error) => {
    console.error(`${weekly ? WEEKLY_JOB : JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
