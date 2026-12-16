/**
 * CVL-1048 past relabel (owner Q118, 30 Nov 2026): stored visits keep `crashed` / `had_exception` only through an error
 * the Errors room keeps, #2731's rule (apps/web/error-share-relabel.mjs holds it; apps/web/tests/error-share-relabel-cvl1048.test.ts
 * pins it). Run it only after #2731 is live.
 *
 *   npx vite-node scripts/relabel-error-share.ts                       dry run (default): every site but the refused one,
 * [removed when published: a note that named a real site or a private business detail]
 *                                                                      site its counts, days to redo and the rollup rows
 *                                                                      their redo rewrites (its WAL), verdict and read time
 *   ... --workspace <id>                                               one site only
 *   ... --except <id>[,<id>]                                           leave these sites out
 * [removed when published: a note that named a real site or a private business detail]
 *       --max-changes <n> --backup <new file>                          transaction under the rollup writer's site lock:
 *                                                                      the day's rows saved to <file> (mode 600), the flags
 *                                                                      set, the UTC days marked, the day's hourly visit
 *                                                                      rollups re-derived. No day starts at or after
 *                                                                      --until (at most 6 h away). A day that would take
 *                                                                      the run past <n> changes is not written.
 *   ... --restore <file> --workspace <id> --target <ref> --until <t>   the saved values back, day by day, the same way
 *
 * The run stops at the first day that is refused (the writer's lock busy three times, another run, --max-changes, the
 * site's rollups not ready) or fails (any error rolls that day back); every day before it is whole, and its rows are in
 * the backup. A rerun of the apply writes only what is still to change. Output: 8-character site ids, counts and times;
 * never a full id, a session id or a domain. DATABASE_URL is required; a write needs --target to name that database.
 * Role: a service-role DSN (UPDATE sessions; INSERT rollup_daily_dirty, wb_visitor_day_dirty; the rollup tables the
 * writer's deriveDays writes). The dry run reads only, every read in its own READ ONLY transaction with a 60 s cap
 * (the read-only role works).
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { openDriver } from '../packages/db/src/driver';
import { SET_ASIDE_OWNERS, storedOwnerSql } from '../packages/db/src/error-owner';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared with the tests.
import { REFUSED_SITE, correctDay, readDay, redoRows, relabelSites, restoreDay, siteDays, siteState, siteVerdict } from '../apps/web/error-share-relabel.mjs';

type Counts = Record<'flagged' | 'change' | 'crashed_cleared' | 'had_cleared' | 'no_events' | 'unexplained' | 'same' | 'no_issue', number>;
type Saved = { ws: string; day: string; session_id: string; crashed: boolean; had_exception: boolean; to_crashed: boolean; to_had: boolean };
type DayOut = { refused: string | null; written: number; redone: string[]; open: string[]; dayMs: Record<string, number>; lockMs: number | null; counts?: Counts | null };
const args = process.argv.slice(2);
const arg = (k: string) => (args.includes(k) ? (args[args.indexOf(k) + 1] ?? '') : null);
const apply = args.includes('--apply');
const restore = arg('--restore');
const backup = arg('--backup');
const maxArg = arg('--max-changes');
const target = arg('--target');
const untilArg = arg('--until');
const only = arg('--workspace');
const except = (arg('--except') ?? '').split(',').filter(Boolean);
const UUID = /^[0-9a-f-]{36}$/i;
const fail = (why: string): never => { console.error(`relabel-error-share: ${why}`); process.exit(1); };

if (!process.env.DATABASE_URL) fail('DATABASE_URL is required; nothing run');
if (except.some((id) => !UUID.test(id))) fail('--except takes workspace ids, comma-separated; nothing run');
if (only !== null && !UUID.test(only)) fail('--workspace takes a workspace id; nothing run');
if (only?.startsWith(REFUSED_SITE)) fail('that site is refused by this correction; nothing run');
if (apply && restore !== null) fail('--apply and --restore are two runs; nothing run');
const untilMs = untilArg === null ? Infinity : Date.parse(untilArg);
if (untilArg !== null && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?Z$/.test(untilArg) || !(untilMs > Date.now() && untilMs <= Date.now() + 6 * 3_600_000))) {
  fail('--until takes a UTC time, 2026-12-01T03:30Z, later than now and at most 6 h away; nothing run');
}
if (apply || restore !== null) {
  let url: URL | null = null;
  try { url = new URL(process.env.DATABASE_URL!); } catch { url = null; }
  if (!target || !/^[a-z0-9]{10,40}$/.test(target) || !url || !(url.username.endsWith(`.${target}`) || url.hostname.split('.').includes(target))) {
    fail('a write needs --target <project ref>, and DATABASE_URL must be that database; nothing run');
  }
  if (only === null) fail('a write runs one site: --workspace <id>; nothing run');
  if (untilArg === null) fail('a write needs --until <UTC time>; nothing run');
}
if (apply && !(maxArg !== null && /^\d+$/.test(maxArg))) fail('--apply needs --max-changes <n>, the dry run\'s count; nothing run');
if (apply && (!backup || existsSync(backup))) fail('--apply needs --backup <file> that does not exist yet; nothing run');

const site8 = (id: string) => id.slice(0, 8);
/** The Errors room's own rule inputs, the ones ingest uses (#2731): never copies. */
const RULE = { setAside: SET_ASIDE_OWNERS, ownerOf: storedOwnerSql };
/* [removed when published: a note that named a real site or a private business detail] */
const dubaiToday = () => new Date(Date.now() + 4 * 3_600_000).toISOString().slice(0, 10);
const zero = (): Counts => ({ flagged: 0, change: 0, crashed_cleared: 0, had_cleared: 0, no_events: 0, unexplained: 0, same: 0, no_issue: 0 });
const add = (a: Counts, b: Counts) => { for (const k of Object.keys(a) as Array<keyof Counts>) a[k] += b[k]; };
const timeUp = () => Date.now() >= untilMs;

const driver = await openDriver();
/** The writer's lock busy for every try is a refusal like any other (nothing written that day). */
const guarded = async (fn: () => Promise<DayOut>): Promise<DayOut> => {
  try { return await fn(); } catch (e) {
    if (String((e as Error).message).startsWith('busy:')) return { refused: 'busy', written: 0, redone: [], open: [], dayMs: {}, lockMs: null };
    throw e;
  }
};
try {
  if (restore !== null) {
    const rows = readFileSync(restore, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Saved).filter((r) => r.ws === only);
    const byDay = new Map<string, Saved[]>();
    for (const r of rows) byDay.set(r.day, [...(byDay.get(r.day) ?? []), r]);
    let total = 0;
    for (const [day, saved] of byDay) {
      if (timeUp()) fail(`--until reached before day ${day}; restored so far ${total}; run the same restore again`);
      const r = await guarded(() => restoreDay(driver, only!, day, saved));
      if (r.refused) fail(`day ${day} refused (${r.refused}); restored so far ${total}`);
      total += r.written;
      console.log(JSON.stringify({ site: site8(only!), day, saved: saved.length, restored: r.written, redone: r.redone.length, open: r.open.length, lock_ms: r.lockMs }));
    }
    console.log(JSON.stringify({ mode: 'restore', site: site8(only!), saved: rows.length, restored: total }));
  } else if (apply) {
    const max = Number(maxArg);
    writeFileSync(backup!, '', { mode: 0o600 });
    const sum = zero();
    let written = 0;
    let days = 0;
    let stopped: string | null = null;
    for (const day of await siteDays(driver, only!, dubaiToday())) {
      if (timeUp()) { stopped = `--until reached before day ${day}`; break; }
      const r = await guarded(() => correctDay(driver, only!, day, RULE, {
        allow: (n: number) => written + n <= max,
        save: (rows: Array<Omit<Saved, 'ws' | 'day'>>) => appendFileSync(backup!, rows.map((x) => JSON.stringify({ ws: only, day, ...x })).join('\n') + '\n'),
      }));
      if (r.counts) add(sum, r.counts);
      if (r.refused) { stopped = `day ${day} refused (${r.refused})`; break; }
      days++;
      written += r.written;
      if (r.written) console.log(JSON.stringify({ site: site8(only!), day, written: r.written, redone: r.redone.length, open: r.open.length, day_ms: r.dayMs[day] ?? null, lock_ms: r.lockMs }));
    }
    console.log(JSON.stringify({ mode: 'apply', site: site8(only!), days, written, max, ...sum, stopped }));
    if (stopped) fail(`stopped: ${stopped}; written so far ${written}, all in the backup`);
  } else {
    const t0 = Date.now();
    const total = zero();
    const sites: string[] = await relabelSites(driver, { except });
    for (const ws of only === null ? sites : sites.filter((id) => id === only)) {
      const s0 = Date.now();
      const sum = zero();
      const changeDays: string[] = [];
      let slowest = 0;
      let read = 0;
      for (const day of await siteDays(driver, ws, dubaiToday())) {
        if (timeUp()) fail(`--until reached in site ${site8(ws)}; the dry run is not whole`);
        const d0 = Date.now();
        const { counts } = await readDay(driver, ws, day, RULE);
        slowest = Math.max(slowest, Date.now() - d0);
        read++;
        add(sum, counts);
        if (counts.change) changeDays.push(day);
      }
      add(total, sum);
      if (!sum.flagged) continue;
      const st: { sessions_through: string | null } | null = await siteState(driver, ws);
      const through = st?.sessions_through ?? null;
      const redo = through ? changeDays.filter((d) => d <= through) : [];
      console.log(JSON.stringify({ site: site8(ws), ...sum, days_read: read, change_days: changeDays.length,
        redo_days: redo.length, redo_rows: await redoRows(driver, ws, redo), verdict: sum.change ? await siteVerdict(driver, ws) : 'nothing to write',
        slowest_day_ms: slowest, ms: Date.now() - s0 }));
    }
    console.log(JSON.stringify({ mode: 'dry-run', ...total, set_aside: SET_ASIDE_OWNERS, ms: Date.now() - t0 }));
  }
} finally {
  await driver.close();
}
