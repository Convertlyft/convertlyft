/**
 * CVL-1046 (owner Q111): one night's rebuild of the built days' move rows (apps/web/rollup-day-moves-rebuild.mjs holds the
 * rule; apps/web/tests/rollup-day-moves-rebuild-cvl1046.test.ts pins it).
 *
 *   npx vite-node scripts/rebuild-day-moves.ts                          dry run (default), in a READ ONLY transaction: per site,
 *                                                                       its built days with moves, their rows, how many in the old form,
 *                                                                       the move hours a rebuild reads, and whether the writer builds the fix
 *   ... --apply --target <project ref> --until <UTC time>               rebuilds them; DATABASE_URL must be that database; no day starts
 *                                                                       at or after --until (at most 6 h from now)
 *   ... --workspace <id>                                                one site only
 *   ... --except <id>[,<id>]                                            leave these sites out
 *   ... --lock-wait-ms <n>                                              between tries of a busy site lock (default 30000; three tries)
 *
 * [removed when published: a note that named a real site or a private business detail]
 * form), so a day built after the run is never in the old form. Sites run biggest first, each day newest first, one day per
 * [removed when published: a note that named a real site or a private business detail]
 * deadline, a lock busy three times) or fails (any error), with no next site; a rerun rebuilds every day again and writes the
 * same. At the end it reads the plan again and prints each site's old-form rows. Role: the rollup job's (cvl_cron).
 */
import { openDriver } from '../packages/db/src/driver';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared with the tests.
import { moveRebuildPlan, rebuildSiteMoves, writerBuildsFix } from '../apps/web/rollup-day-moves-rebuild.mjs';

type Site = { ws: string; zone: string; days: Array<{ m: string; rows: number; old: number }>; rows: number; old: number; hourRows: number };
const args = process.argv.slice(2);
const arg = (name: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? '') : null);
const apply = args.includes('--apply');
const only = arg('--workspace');
const except = args.flatMap((a, i) => (a === '--except' ? (args[i + 1] ?? '').split(',') : [])).filter(Boolean);
const target = arg('--target');
const untilArg = arg('--until');
const untilMs = untilArg === null ? NaN : Date.parse(untilArg);
const lockWaitArg = arg('--lock-wait-ms');
const lockWaitMs = lockWaitArg === null ? 30_000 : Number(lockWaitArg);
const UUID = /^[0-9a-f-]{36}$/i;
const fail = (why: string): never => { console.error(`rebuild-day-moves: ${why}; nothing run`); process.exit(1); };

if (!process.env.DATABASE_URL) fail('DATABASE_URL is required');
if (only !== null && !UUID.test(only)) fail('--workspace takes a workspace id');
if (except.some((id) => !UUID.test(id))) fail('--except takes workspace ids, comma-separated');
if (!(Number.isInteger(lockWaitMs) && lockWaitMs >= 0 && lockWaitMs <= 300_000)) fail('--lock-wait-ms takes a whole number of milliseconds, 0 to 300000');
if (apply) {
  // --apply names the database it is meant for; DATABASE_URL must be that one (pooler user <role>.<ref>, or host db.<ref>.…).
  let url: URL | null = null;
  try { url = new URL(process.env.DATABASE_URL!); } catch { url = null; }
  if (!target || !/^[a-z0-9]{10,40}$/.test(target) || !url || !(url.username.endsWith(`.${target}`) || url.hostname.split('.').includes(target))) {
    fail('--apply needs --target <project ref>, and DATABASE_URL must be that database');
  }
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?Z$/.test(untilArg ?? '') || !(untilMs > Date.now() && untilMs <= Date.now() + 6 * 3_600_000)) {
    fail('--apply needs --until <UTC time, 2026-12-01T03:30Z>, later than now and at most 6 h away');
  }
}

const site8 = (ws: string) => ws.slice(0, 8); // ids only, 8 characters: no site names in the output
const show = (s: Site) => ({ site: site8(s.ws), zone: s.zone, days: s.days.length, rows: s.rows, old: s.old, hourRows: s.hourRows,
  newest: s.days[0] ? { m: s.days[0].m, rows: s.days[0].rows, old: s.days[0].old } : null });
// The plan read's own cap: cvl_cron has no statement_timeout of its own, so without this it inherits the platform's.
const PLAN_TIMEOUT_MS = 60_000;
const readPlan = (driver: Awaited<ReturnType<typeof openDriver>>) => driver.transaction(async (t) => {
  await t.exec('set transaction read only');
  await t.exec(`set local statement_timeout = '${PLAN_TIMEOUT_MS}ms'`);
  return (await moveRebuildPlan(t, { only, except })) as Site[];
});

const driver = await openDriver();
try {
  const plan = (await readPlan(driver)).sort((a, b) => b.rows - a.rows || (a.ws < b.ws ? -1 : 1));
  const fixLive = writerBuildsFix(plan);
  for (const s of plan) console.log(JSON.stringify(show(s)));
  const total = plan.reduce((t, s) => ({ sites: t.sites + 1, days: t.days + s.days.length, rows: t.rows + s.rows, old: t.old + s.old, hourRows: t.hourRows + s.hourRows }),
    { sites: 0, days: 0, rows: 0, old: 0, hourRows: 0 });
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', total, writerBuildsFix: fixLive, except }));
  if (apply && !fixLive) {
    console.error('rebuild-day-moves: the writer does not build the fix yet (the biggest site\'s newest built day is in the old form); nothing run');
    process.exitCode = 1;
  } else if (apply) {
    for (const s of plan) {
      const started = Date.now();
      try {
        const r = await rebuildSiteMoves(driver, s.ws, s.zone, s.days.map((d) => d.m), { deadline: untilMs, lockWaitMs });
        console.log(JSON.stringify({ site: site8(s.ws), days: s.days.length, ...r, ms: Date.now() - started }));
        if (r.stopped) {
          console.error(`rebuild-day-moves: ${site8(s.ws)} stopped (${r.stopped}) after ${r.rebuilt} of ${s.days.length} days; run stopped`);
          process.exitCode = 1;
          break;
        }
      } catch (err) {
        const code = (err as { code?: string } | null)?.code ?? 'none';
        console.error(`rebuild-day-moves: ${site8(s.ws)} failed (error ${code}), run stopped: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
        break;
      }
    }
    for (const s of await readPlan(driver)) console.log(JSON.stringify({ readBack: site8(s.ws), days: s.days.length, rows: s.rows, old: s.old }));
  }
} finally {
  await driver.close();
}
