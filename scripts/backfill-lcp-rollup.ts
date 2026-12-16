/**
 * CVL-717 part A — fill rollup_lcp_day (0550) with the LCP readings received before 0550 was applied
 * (apps/web/rollup-lcp.mjs backfillLcpDays holds the rule; tests/rollup-lcp-backfill-cvl717.test.ts pins it).
 *
 *   npx vite-node scripts/backfill-lcp-rollup.ts                    dry run (default): per site and day, readings and rows, writes nothing
 *   npx vite-node scripts/backfill-lcp-rollup.ts --apply            writes them
 *   ... --workspace <id>                                            one site only
 *   ... --days <n>                                                  the last n UTC days only (1–16; default 16): a dry run of
 * [removed when published: a note that named a real site or a private business detail]
 *   ... --except <id>[,<id>]                                        leave these sites out (e.g. one already filled)
 *
 * CVL-717 platform-wide (owner, 4 Nov: "this has to be platform wide"): every site whose rollup is ready, unless named in
 * --except. A key already holding its count is never rewritten; each site prints a read-back: of its days with readings,
 * how many held them all before the run and after it (`covered`), and the keys it wrote.
 *
 * The last 16 UTC days, today included (what the writer keeps). Every read is a range on received_at: the readings
 * received since the first day (less 5 minutes) are read once, in 6-hour windows, and staged; then each batch of
 * [removed when published: a note that named a real site or a private business detail]
 * readings received since. Prod rule (feedback-prod-backfill-off-peak): --apply reads and writes only 02:00–04:00 UTC
 * (checked before every statement), with 200 ms sleeps between batches. A dry run stages the same rows (on
 * [removed when published: a note that named a real site or a private business detail]
 * statement_timeout. A run that stops (the window closed, the site lock stayed busy, or a rebuild started) is run again:
 * each batch sets its counts, so a rerun writes the same and never adds twice. --apply refuses until 0550 is applied;
 * the dry run does not need it.
 * DATABASE_URL is required — without it openDriver falls back to a local pglite. Role: the rollup job's (cvl_cron).
 */
import { openDriver } from '../packages/db/src/driver';
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared with the tests.
import { backfillLcpDays, lcpBackfillSites } from '../apps/web/rollup-lcp.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const only = args.includes('--workspace') ? (args[args.indexOf('--workspace') + 1] ?? '') : null;
const days = args.includes('--days') ? Number(args[args.indexOf('--days') + 1]) : 16;
const except = args.flatMap((a, i) => (a === '--except' ? (args[i + 1] ?? '').split(',') : [])).filter(Boolean);

if (!process.env.DATABASE_URL) {
  console.error('backfill-lcp-rollup: DATABASE_URL is required');
  process.exit(1);
}
if (only !== null && !/^[0-9a-f-]{36}$/i.test(only)) {
  console.error('backfill-lcp-rollup: --workspace takes a workspace id');
  process.exit(1);
}
if (except.some((id) => !/^[0-9a-f-]{36}$/i.test(id))) {
  console.error('backfill-lcp-rollup: --except takes workspace ids, comma-separated');
  process.exit(1);
}
if (!Number.isInteger(days) || days < 1 || days > 16) {
  console.error('backfill-lcp-rollup: --days takes a whole number from 1 to 16');
  process.exit(1);
}

const driver = await openDriver();
try {
  const [table] = await driver.query<{ ok: boolean }>(`select to_regclass('public.rollup_lcp_day') is not null ok`);
  if (apply && !table?.ok) {
    console.error('backfill-lcp-rollup: 0550 is not applied (rollup_lcp_day); apply it first');
    process.exitCode = 1;
  } else {
    const workspaces: Array<{ id: string; name: string }> = await lcpBackfillSites(driver, { only, except });
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', days, workspaces: workspaces.length, except }));
    const total = { readings: 0, rows: 0, batches: 0 };
    let failed = 0;
    for (const { id, name } of workspaces) {
      try {
        const started = Date.now();
        const r = await backfillLcpDays(driver, id, { apply, days });
        const site = r.days.reduce((s: typeof total, d: typeof total) => ({ readings: s.readings + d.readings, rows: s.rows + d.rows, batches: s.batches + d.batches }),
          { readings: 0, rows: 0, batches: 0 });
        total.readings += site.readings; total.rows += site.rows; total.batches += site.batches;
        const written = r.days.reduce((s: number, d: { written: number }) => s + d.written, 0);
        // The read-back: of this site's days with readings, how many held them all before the run, and after it.
        const covered = `${r.coverage.before}/${r.coverage.days} -> ${r.coverage.after}/${r.coverage.days}`;
        if (site.readings > 0 || r.stopped) console.log(JSON.stringify({ name, id, covered, written, ...site, reads: r.reads, ms: Date.now() - started, stopped: r.stopped, days: r.days }));
        if (r.stopped) { console.error(`backfill-lcp-rollup: stopped (${r.stopped}); run it again in the next window`); process.exitCode = 1; break; }
      } catch (err) {
        failed++;
        console.error(`backfill-lcp-rollup: workspace ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    console.log(JSON.stringify({ total }));
    if (failed) process.exitCode = 1;
  }
} finally {
  await driver.close();
}
