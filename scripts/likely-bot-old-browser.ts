/**
 * LIKELY BOT, OLD BROWSER — CVL-691 (owner 2026-10-31: "ship R-age", from today on).
 *
 *   npm run likely-bot-old-browser    # Railway cron, daily 02:15 UTC (scripts/railway-fleet.mjs), inside its 02:00–04:00 read window
 *   npm run likely-bot-old-browser -- --firm opera 138 --by <name>   # a person makes a provisional baseline firm (logged)
 *
 * Marks yesterday's desktop visits with no engaged time whose browser is 12+ majors behind its current release
 * (packages/db/src/old-browser-bots.ts). With the runtime flag likely_bot_old_browser off (the default) it only counts
 * them: its job_runs row is the dry run, per site. Records its run for cron-health.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { FIRST_DAY, firmBaseline, runOldBrowserBots, type OldBrowserRun } from '../packages/db/src/old-browser-bots';

export const JOB = 'likely-bot-old-browser';

export async function runOldBrowserJob(db: PgDriver, opts: { now?: Date; apply?: boolean } = {}): Promise<OldBrowserRun> {
  const now = opts.now ?? new Date();
  try {
    const run = await runOldBrowserBots(db, { now, apply: opts.apply });
    await recordJobRun(db, {
      job: JOB,
      outcome: 'ok',
      counts: {
        // baseline and baseline_rose: the next run's cap on each browser's current release (old-browser-bots.ts capCurrent);
        // ramp: the browsers held for rising again too soon (the ops alert old_browser_ramp reads it).
        day: run.day, apply: run.apply, current: run.current, held: run.held, ramp: run.ramp, baseline: run.baseline, baseline_rose: run.rose,
        baseline_provisional: run.provisional,
        visits: run.sites.reduce((t, s) => t + s.visits, 0), flagged: run.sites.reduce((t, s) => t + s.flagged, 0),
        marked: run.sites.reduce((t, s) => t + s.marked, 0),
        sites: run.sites.map((s) => ({ ws: s.ws, visits: s.visits, flagged: s.flagged, marked: s.marked, skipped: s.skipped })),
      },
      detail: [
        run.beforeFirstDay ? `${run.day} is before ${FIRST_DAY}: counted, never marked` : null,
        Object.keys(run.held).length > 0 ? `held (no baseline, rose more than one major, or rose again too soon): ${Object.keys(run.held).join(', ')}` : null,
        run.sites.some((s) => s.skipped) ? `skipped (already derived): ${run.sites.filter((s) => s.skipped).map((s) => s.ws).join(', ')}` : null,
      ].filter(Boolean).join('; ') || null,
      ranAt: opts.now ? opts.now.toISOString() : undefined,
    });
    return run;
  } catch (error) {
    await recordJobRun(db, { job: JOB, outcome: 'failed', counts: {}, detail: String((error as Error)?.message ?? error).slice(0, 500), ranAt: opts.now?.toISOString() });
    throw error;
  }
}

/** Review r2 of #1902: `--firm <browser> <major> --by <name>`, every part required; firmBaseline checks each one. */
export async function firmFromArgs(db: PgDriver, argv: readonly string[], now?: Date): Promise<Record<string, unknown>> {
  const at = argv.indexOf('--firm');
  const byAt = argv.indexOf('--by');
  const [browser, major] = [argv[at + 1], argv[at + 2]];
  const given = (v: string | undefined): v is string => v !== undefined && v !== '' && !v.startsWith('--');
  if (at < 0 || !given(browser) || !given(major) || byAt < 0 || !given(argv[byAt + 1])) throw new Error('usage: --firm <browser> <major> --by <name>');
  return firmBaseline(db, { browser, major: Number(major), by: argv[byAt + 1]!, now });
}

async function main(): Promise<void> {
  const db = await openDriver();
  try {
    if (process.argv.includes('--firm')) {
      const counts = await firmFromArgs(db, process.argv);
      console.log(`${JOB}: made firm ${JSON.stringify(counts.firmed)}`);
      return;
    }
    const run = await runOldBrowserJob(db);
    const flagged = run.sites.reduce((t, s) => t + s.flagged, 0);
    console.log(`${JOB}: ${run.day} ${run.apply ? 'marking' : 'report only'}: ${flagged} visit(s) on ${run.sites.length} site(s)`);
  } finally {
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (rank-cron.ts): vite-node puts no script path in process.argv
// (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${JOB}: ${(error as Error).stack ?? error}`);
    process.exit(1);
  });
}
