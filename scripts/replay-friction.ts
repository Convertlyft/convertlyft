/**
 * REPLAY FRICTION — E8 (SPEED-SCALE-BUILD): a friction score per recording, against the site's own
 * normal, written to replay_recordings for the Replays list's default order.
 *
 *   npm run replay-friction          # Railway cron, every 15 minutes (scripts/railway-fleet.mjs)
 *
 * Only sites with a recording that grew since it was last scored are touched (idle sites cost one
 * index read). Runs as the fleet's role (cvl_cron, granted the two columns in 0287).
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { scoreSite, sitesToScore } from '../packages/db/src/replay-friction';

export const JOB = 'replay-friction';

export async function runReplayFriction(db: PgDriver, opts: { now?: Date } = {}): Promise<{ sites: number; scored: number; errors: string[] }> {
  const sites = await sitesToScore(db);
  let scored = 0;
  const errors: string[] = [];
  for (const ws of sites) {
    try {
      scored += await scoreSite(db, ws);
    } catch (error) {
      errors.push(`${ws}: ${(error as Error).message}`);
    }
  }
  await recordJobRun(db, {
    job: JOB,
    outcome: errors.length > 0 ? 'failed' : 'ok',
    counts: { sites: sites.length, scored },
    detail: errors.length > 0 ? errors.slice(0, 20).join('; ') : null,
    ranAt: opts.now ? opts.now.toISOString() : undefined,
  });
  return { sites: sites.length, scored, errors };
}

async function main(): Promise<void> {
  const db = await openDriver();
  try {
    const out = await runReplayFriction(db);
    console.log(`${JOB}: ${out.scored} recording(s) scored across ${out.sites} site(s)`);
    for (const e of out.errors) console.error(`${JOB}: ${e}`);
    if (out.errors.length > 0) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (rank-cron.ts): vite-node
// puts no script path in process.argv, so an argv[1] check never runs the job
// (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
