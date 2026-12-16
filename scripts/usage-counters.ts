/**
 * USAGE COUNTERS — the daily job behind the three meters (0267, pricing spec
 * §1 / §2.4 / §5.5).
 *
 *   npm run usage-counters          # Railway cron, 00:20 UTC (scripts/railway-fleet.mjs)
 *
 * For every billing account it recounts the current UTC month and the one
 * before it (the previous month is what Free's replay spread is computed
 * from, and its last hours land after midnight), writing `account_usage_month`
 * through `refreshAccountUsage`. The usage panel, the tracker's config and
 * the replay door read those rows. Records its run for cron-health.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { accountIds, previousMonth, refreshAccountUsage, utcMonth } from '../packages/db/src/usage-counters';

export const JOB = 'usage-counters';

export interface CountersResult {
  accounts: number;
  rows: number;
  errors: string[];
}

export async function runUsageCounters(db: PgDriver, opts: { now?: Date } = {}): Promise<CountersResult> {
  const now = opts.now ?? new Date();
  const month = utcMonth(now);
  const months = [month, previousMonth(month)];
  const ids = await accountIds(db);
  let rows = 0;
  const errors: string[] = [];
  for (const id of ids) {
    for (const m of months) {
      try {
        await refreshAccountUsage(db, id, m);
        rows += 1;
      } catch (error) {
        errors.push(`${id} ${m}: ${(error as Error).message}`);
      }
    }
  }
  await recordJobRun(db, {
    job: JOB,
    outcome: errors.length > 0 ? 'failed' : 'ok',
    counts: { accounts: ids.length, rows, months },
    detail: errors.length > 0 ? errors.slice(0, 20).join('; ') : null,
    ranAt: opts.now ? opts.now.toISOString() : undefined,
  });
  return { accounts: ids.length, rows, errors };
}

async function main(): Promise<void> {
  const db = await openDriver();
  try {
    const out = await runUsageCounters(db);
    console.log(`${JOB}: ${out.rows} month row(s) refreshed across ${out.accounts} account(s)`);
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
