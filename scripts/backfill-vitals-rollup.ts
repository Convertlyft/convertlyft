/**
 * CVL-863: fill rollup_vitals_day (0605) for the kept days before each site's marker, with the readings received
 * before the writer started on it, then move the marker back (apps/web/rollup-vitals-backfill.mjs holds the rule;
 * apps/web/tests/rollup-vitals-backfill-cvl863.test.ts pins it).
 *
 *   npx vite-node scripts/backfill-vitals-rollup.ts                 dry run (default): per site and day, readings and rows, writes nothing;
 *                                                                   it reads what --apply reads, so it too runs only 02:00–04:00 UTC (a booked-slot read)
 *   ... --apply --target <project ref>                              writes them, then moves each site's marker; DATABASE_URL must be that database
 *   ... --workspace <id>                                            one site only
 *   ... --except <id>[,<id>]                                        leave these sites out
 *   ... --lock-wait-ms <n>                                          between tries of a busy site lock (default 30000; three tries)
 * [removed when published: a note that named a real site or a private business detail]
 *   ... --until <ISO time>                                          dry run only: each day also gets readingsUntil, its staged readings
 *                                                                   received by then, to set beside an earlier dry run taken at that watermark
 *
 * Every ready site with a marker on a real day. Each site prints its read-back: of its days with readings, how many the
 * table held in full before the run and after it (`covered`, N/N when done), the keys it wrote, and where its marker
 * moved. --apply reads and writes only 02:00–04:00 UTC. The run stops at the first site that stops or fails (the window
 * closed, the site lock stayed busy, a rebuild started, a statement hit its 10 s cap), with no next site; it is run again: each batch sets its counts, so a rerun writes the same and never adds twice, and
 * the marker moves only at the end. --apply refuses until 0605 is applied. DATABASE_URL is required (without it
 * openDriver falls back to a local pglite). Role: the rollup job's (cvl_cron).
 */
import { openDriver } from '../packages/db/src/driver';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared with the tests.
import { backfillVitalsDays, vitalsBackfillSites } from '../apps/web/rollup-vitals-backfill.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const only = args.includes('--workspace') ? (args[args.indexOf('--workspace') + 1] ?? '') : null;
const except = args.flatMap((a, i) => (a === '--except' ? (args[i + 1] ?? '').split(',') : [])).filter(Boolean);
const UUID = /^[0-9a-f-]{36}$/i;
const lockWaitArg = args.includes('--lock-wait-ms') ? Number(args[args.indexOf('--lock-wait-ms') + 1]) : null;
const target = args.includes('--target') ? (args[args.indexOf('--target') + 1] ?? '') : null;
const windowArg = args.includes('--stage-window-min') ? Number(args[args.indexOf('--stage-window-min') + 1]) : null;
const untilArg = args.includes('--until') ? (args[args.indexOf('--until') + 1] ?? '') : null;
const untilMs = untilArg === null ? null : Date.parse(untilArg);

if (!process.env.DATABASE_URL) {
  console.error('backfill-vitals-rollup: DATABASE_URL is required');
  process.exit(1);
}
if (only !== null && !UUID.test(only)) {
  console.error('backfill-vitals-rollup: --workspace takes a workspace id');
  process.exit(1);
}
if (except.some((id) => !UUID.test(id))) {
  console.error('backfill-vitals-rollup: --except takes workspace ids, comma-separated');
  process.exit(1);
}
if (lockWaitArg !== null && !(Number.isInteger(lockWaitArg) && lockWaitArg >= 0 && lockWaitArg <= 300_000)) {
  console.error('backfill-vitals-rollup: --lock-wait-ms takes a whole number of milliseconds, 0 to 300000');
  process.exit(1);
}

if (windowArg !== null && !(Number.isInteger(windowArg) && windowArg >= 1 && windowArg <= 360)) {
  console.error('backfill-vitals-rollup: --stage-window-min takes a whole number of minutes, 1 to 360');
  process.exit(1);
}
if (untilArg !== null && (apply || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(untilArg) || !Number.isFinite(untilMs))) {
  console.error('backfill-vitals-rollup: --until takes a UTC time (2026-11-25T02:05:00Z) and is for a dry run only');
  process.exit(1);
}

if (apply) {
  // --apply names the database it is meant for; DATABASE_URL must be that one (pooler user <role>.<ref>, or host db.<ref>.…).
  let url: URL | null = null;
  try { url = new URL(process.env.DATABASE_URL); } catch { url = null; }
  if (!target || !/^[a-z0-9]{10,40}$/.test(target) || !url || !(url.username.endsWith(`.${target}`) || url.hostname.split('.').includes(target))) {
    console.error('backfill-vitals-rollup: --apply needs --target <project ref>, and DATABASE_URL must be that database; nothing run');
    process.exit(1);
  }
}

const driver = await openDriver();
try {
  const [table] = await driver.query<{ ok: boolean }>(`select to_regclass('public.rollup_vitals_day') is not null ok`);
  if (!table?.ok) {
    console.error('backfill-vitals-rollup: 0605 is not applied (rollup_vitals_day); apply it first');
    process.exitCode = 1;
  } else {
    const workspaces: Array<{ id: string }> = await vitalsBackfillSites(driver, { only, except });
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', workspaces: workspaces.length, except }));
    const total = { readings: 0, rows: 0, batches: 0, written: 0 };
    let failed = 0;
    for (const { id } of workspaces) {
      const site8 = id.slice(0, 8); // ids only, 8 characters: no site names in the output
      try {
        const started = Date.now();
        const r = await backfillVitalsDays(driver, id, { apply, ...(lockWaitArg === null ? {} : { lockWaitMs: lockWaitArg }),
          ...(windowArg === null ? {} : { stageWindowMs: windowArg * 60_000 }), ...(untilMs === null ? {} : { untilMs }) });
        type Day = { readings: number; rows: number; batches: number; written: number };
        const site = r.days.reduce((s: Day, d: Day) => ({ readings: s.readings + d.readings, rows: s.rows + d.rows, batches: s.batches + d.batches, written: s.written + d.written }),
          { readings: 0, rows: 0, batches: 0, written: 0 });
        total.readings += site.readings; total.rows += site.rows; total.batches += site.batches; total.written += site.written;
        const covered = `${r.coverage.before}/${r.coverage.days} -> ${r.coverage.after}/${r.coverage.days}`;
        console.log(JSON.stringify({ site: site8, marker: r.marker, movedTo: r.movedTo, covered, ...site, reads: r.reads, ms: Date.now() - started,
          stageWindowMin: r.stageWindowMin, stageMaxMs: r.stageMaxMs, writeMaxMs: r.writeMaxMs, readbackMaxMs: r.readbackMaxMs,
          ...(untilArg === null ? {} : { until: untilArg }), stopped: r.stopped, days: r.days }));
        if (r.short.length) {
          console.error(`backfill-vitals-rollup: read-back for ${site8} is ${r.coverage.after}/${r.coverage.days} (days off: ${r.short.join(', ')}); marker not moved, run stopped`);
          process.exitCode = 1;
          break;
        }
        // The reason is one of window, locked, rebuilt or cap (a statement cancelled at its 10 s cap, with the step and
        // day); a count that differs is 'short' above. In every case the marker has not moved.
        if (r.stopped) {
          const where = r.stopped === 'cap' ? ` at ${r.step}${r.day ? ` ${r.day}` : ''}` : '';
          console.error(`backfill-vitals-rollup: ${site8} stopped (${r.stopped}${where}); marker not moved, run stopped`);
          process.exitCode = 1;
          break;
        }
      } catch (err) {
        // A site that fails (any error other than the cap) stops the run: no next site, no retry.
        failed++;
        const code = (err as { code?: string } | null)?.code ?? 'none';
        console.error(`backfill-vitals-rollup: workspace ${site8} failed (error ${code}), run stopped: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
    }
    console.log(JSON.stringify({ total }));
    if (failed) process.exitCode = 1;
  }
} finally {
  await driver.close();
}
