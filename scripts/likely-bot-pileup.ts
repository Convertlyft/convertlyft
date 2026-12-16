/**
 * LIKELY BOT, PILE-UP — CVL-889 S10 (owner 16 Nov 2026: N 100, R 10, X 0.9).
 *
 *   npm run likely-bot-pileup    # daily inside 02:00–04:00 UTC (its Railway service and schedule are the Orchestrator's)
 *
 * [removed when published: a note that named a real site or a private business detail]
 * likely_bot. With the runtime flag likely_bot_pileup off (the default) it only counts them: its job_runs row is the
 * dry run, per site. Records its run for cron-health.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * derived already, and the writer never sees an in-place likely_bot change, so each one's marks and the redo of that
 * day run in ONE transaction under the writer's site lock (CVL-1028's writeAndRedo). Refused or thrown, nothing stays
 * marked: the pair is held, stays pending, and the run fails. One reviewed one-off widens the reach:
 *
 *   npm run likely-bot-pileup -- --catch-up-from 2026-11-20 --catch-up-site <workspace uuid>
 *
 * --catch-up-site limits that one-off to one site's pairs (an approved run is never wider than its yes); it is taken
 * only with --catch-up-from, and the nightly run never passes it.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { addDays, CATCH_UP_DAYS, runPileUpBots, type PileUpRun, type WriteAndRedo } from '../packages/db/src/pile-up-job';
// @ts-expect-error a plain .mjs module of apps/web (CVL-1028), as backfill-vitals-rollup.ts imports one
import { writeAndRedo } from '../apps/web/rollup-day-redo.mjs';

/** CVL-1028's writeAndRedo on this driver: the writer's site lock, 3 tries 30 s apart, then it throws busy. */
export const realWriteAndRedo = (db: PgDriver): WriteAndRedo => (ws, write) => writeAndRedo(db, ws, write);

/** --catch-up-from YYYY-MM-DD, or nothing. */
export function catchUpFromArg(argv: string[]): string | undefined {
  const i = argv.indexOf('--catch-up-from');
  if (i < 0) return undefined;
  const v = argv[i + 1] ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('--catch-up-from takes a Dubai day, YYYY-MM-DD');
  return v;
}

/** --catch-up-site <workspace uuid>, only together with --catch-up-from; or nothing. */
export function catchUpSiteArg(argv: string[]): string | undefined {
  const i = argv.indexOf('--catch-up-site');
  if (i < 0) return undefined;
  const v = argv[i + 1] ?? '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)) throw new Error('--catch-up-site takes a workspace uuid');
  if (!argv.includes('--catch-up-from')) throw new Error('--catch-up-site is taken only with --catch-up-from');
  return v;
}

export const JOB = 'likely-bot-pileup';

export async function runPileUpJob(db: PgDriver, opts: Omit<Parameters<typeof runPileUpBots>[1], 'now'> & { now?: Date } = {}): Promise<PileUpRun> {
  const now = opts.now ?? new Date();
  try {
    const run = await runPileUpBots(db, { ...opts, writeAndRedo: opts.writeAndRedo ?? realWriteAndRedo(db), now });
    // CVL-1027: one line per caught-up site-day, so the run's log alone shows what it marked and whether Home follows.
    for (const c of run.caught_up) {
      console.log(`${JOB}: caught up ${c.ws.slice(0, 8)} ${c.day}: ${c.skipped === 'held' ? `held (${c.held})` : c.skipped ? `skipped again (${c.skipped})`
        : `${c.marked} pile-up + ${c.idle_marked} idle marked, redone ${c.redone?.join(',') || 'none'}`}`);
    }
    // A skipped site fails the run (CVL-786's rule, as insight-cron): job_failing pages. `partial` when other sites were
    // judged; the process still exits 0, so Railway does not re-run every site into the same skip.
    // CVL-1027: a caught-up day skipped again or held (refused, or thrown and rolled back) fails it too.
    const skipped = run.sites.filter((s) => s.skipped);
    const stillSkipped = run.caught_up.filter((c) => c.skipped && c.skipped !== 'held');
    const held = run.caught_up.filter((c) => c.skipped === 'held');
    // Tonight is the last run whose 7 days still reach these pairs: said in words, never dropped in silence.
    const expiring = run.caught_up.filter((c) => c.skipped && c.day <= addDays(run.day, -CATCH_UP_DAYS));
    const outcome = skipped.length + stillSkipped.length + held.length > 0 || run.catch_up_error ? 'failed' : 'ok';
    await recordJobRun(db, {
      job: JOB,
      outcome,
      counts: {
        day: run.day, apply: run.apply, rule: run.rule, skipped: skipped.length,
        partial: skipped.length > 0 && run.sites.some((s) => !s.skipped),
        visits: run.sites.reduce((t, s) => t + s.visits, 0), flagged: run.sites.reduce((t, s) => t + s.flagged, 0),
        marked: run.sites.reduce((t, s) => t + s.marked, 0),
        idle_apply: run.idle_apply, idle: run.sites.reduce((t, s) => t + s.idle, 0), idle_marked: run.sites.reduce((t, s) => t + s.idle_marked, 0),
        sites: run.sites,
        caught_up: run.caught_up,
      },
      detail: [
        skipped.length > 0 ? `skipped: ${skipped.map((s) => `${s.ws} (${s.skipped})`).join(', ')}` : '',
        stillSkipped.length > 0 ? `catch-up skipped: ${stillSkipped.map((s) => `${s.ws.slice(0, 8)} ${s.day} (${s.skipped})`).join(', ')}` : '',
        held.length > 0 ? `catch-up held: ${held.map((c) => `${c.ws.slice(0, 8)} ${c.day} (${c.held})`).join(', ')}` : '',
        expiring.length > 0 ? `catch-up expires after tonight: ${expiring.map((c) => `${c.ws.slice(0, 8)} ${c.day}`).join(', ')}; only --catch-up-from reaches it later` : '',
        run.catch_up_error ? `catch-up failed: ${run.catch_up_error}` : '',
      ].filter(Boolean).join('; ') || null,
      ranAt: opts.now ? opts.now.toISOString() : undefined,
    });
    // The run's own outcome, so a log reader (run-1027.sh's summary) never misses a failed row.
    console.log(`${JOB}: outcome ${outcome}, day ${run.day}, ${skipped.length} site(s) skipped, ${run.caught_up.length} pair(s) caught up`);
    return run;
  } catch (error) {
    await recordJobRun(db, { job: JOB, outcome: 'failed', counts: {}, detail: String((error as Error)?.message ?? error).slice(0, 500), ranAt: opts.now?.toISOString() });
    throw error;
  }
}

async function main(): Promise<void> {
  const db = await openDriver();
  try {
    const run = await runPileUpJob(db, { catchUpFrom: catchUpFromArg(process.argv), catchUpSite: catchUpSiteArg(process.argv) });
    const flagged = run.sites.reduce((t, s) => t + s.flagged, 0);
    console.log(`${JOB}: ${run.day} ${run.apply ? 'marking' : 'report only'}: ${flagged} visit(s) on ${run.sites.filter((s) => s.flagged).length} site(s)`);
    const idle = run.sites.reduce((t, s) => t + s.idle, 0);
    console.log(`${JOB}: idle rule ${run.idle_apply ? 'marking' : 'report only'}: ${idle} visit(s) on ${run.sites.filter((s) => s.idle).length} site(s)`);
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
