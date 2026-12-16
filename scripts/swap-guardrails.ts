/**
 * SWAP GUARDRAILS — G6 (SPEED-SCALE-BUILD).
 *
 *   npm run swap-guardrails          # Railway cron, every 15 minutes (scripts/railway-fleet.mjs)
 *
 * Checks every running owner test: a split that arrives off stops it, a version
 * that gets fewer people to the goal or raises errors past the test's limit is
 * reverted (packages/db/src/swap-guardrails.ts). A workspace with no running
 * test costs one query. Records its run for cron-health.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { guardRunningTests, type GuardRun } from '../packages/db/src/swap-guardrails';
import { refuseArchived } from '../apps/web/kpi-sql.mjs';

export const JOB = 'swap-guardrails';

export async function runSwapGuardrails(db: PgDriver): Promise<GuardRun> {
  // CVL-582 S17c: a test whose span reaches an archived month is not judged (no read for a span inside the last year).
  const archived = (ws: string, since: string | null) => refuseArchived((sql, p) => db.query<Record<string, unknown>>(sql, p), ws, since, null)
    .then(() => false, (error: { code?: string }) => { if (error?.code === 'archived') return true; throw error; });
  const run = await guardRunningTests(db, { archived });
  await recordJobRun(db, {
    job: JOB,
    outcome: 'ok',
    counts: { checked: run.checked, reverted: run.reverted.length, archived: run.archived?.length ?? 0 },
    // The unjudged ones by id too (review of the CVL-582 batch): an operator must be able to tell which test is unguarded.
    detail: [...run.reverted.map((r) => `${r.testId}:${r.reason}`), ...(run.archived ?? []).map((id) => `archived:${id}`)].join('; ') || null,
  });
  return run;
}

async function main(): Promise<void> {
  const db = await openDriver();
  try {
    const run = await runSwapGuardrails(db);
    const archived = run.archived ?? [];
    console.log(`${JOB}: ${run.checked} running test(s) checked, ${run.reverted.length} reverted, ${archived.length} not judged (span reaches an archived month)${archived.length ? `: ${archived.join(', ')}` : ''}`);
  } finally {
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (rank-cron.ts): vite-node
// puts no script path in process.argv (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
