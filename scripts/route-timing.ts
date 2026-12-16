/**
 * ROUTE TIMING — A5 (SPEED-SCALE-BUILD): p50/p95 per served route over the last
 * 24 h, read from Vercel's request logs, recorded in this job's `job_runs` row
 * (the admin Alerts tab shows it).
 *
 *   npm run route-timing          # Railway cron, 00:40 UTC (scripts/railway-fleet.mjs)
 *
 * Needs VERCEL_TOKEN and VERCEL_TEAM (the team id that owns the project).
 * VERCEL_PROJECT_ID defaults to production's project.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { PROD_PROJECT_ID } from '../packages/db/src/cdn-purge';
import { fetchRequestLogs, routeTimings, type FetchLogsOptions } from '../packages/db/src/route-timing';

export const JOB = 'route-timing';

/** Production's Vercel project (`convertlyft`), so the job needs no extra variable. */
export { PROD_PROJECT_ID };

const WINDOW_HOURS = 24;

export async function runRouteTiming(
  db: PgDriver,
  opts: { now?: Date; env?: Record<string, string | undefined>; fetchImpl?: FetchLogsOptions['fetchImpl'] } = {},
): Promise<{ routes: number; requests: number; error: string | null }> {
  const env = opts.env ?? process.env;
  const end = (opts.now ?? new Date()).getTime();
  const start = end - WINDOW_HOURS * 3600_000;
  const token = env.VERCEL_TOKEN?.trim();
  const ownerId = env.VERCEL_TEAM?.trim();
  let error: string | null = null;
  let counts: Record<string, unknown> = { window_hours: WINDOW_HOURS };
  if (!token || !ownerId) {
    error = 'VERCEL_TOKEN and VERCEL_TEAM must be set';
  } else {
    try {
      const logs = await fetchRequestLogs({
        projectId: env.VERCEL_PROJECT_ID?.trim() || PROD_PROJECT_ID,
        ownerId,
        token,
        start,
        end,
        fetchImpl: opts.fetchImpl,
      });
      const routes = routeTimings(logs.rows);
      counts = {
        window_hours: WINDOW_HOURS,
        requests: routes.reduce((sum, r) => sum + r.requests, 0),
        pages: logs.pages,
        truncated: logs.truncated,
        routes,
      };
    } catch (e) {
      error = (e as Error).message;
    }
  }
  await recordJobRun(db, {
    job: JOB,
    outcome: error ? 'failed' : 'ok',
    counts,
    detail: error,
    ranAt: opts.now ? opts.now.toISOString() : undefined,
  });
  const routes = Array.isArray(counts.routes) ? counts.routes.length : 0;
  return { routes, requests: Number(counts.requests ?? 0), error };
}

async function main(): Promise<void> {
  const db = await openDriver();
  try {
    const out = await runRouteTiming(db);
    if (out.error) {
      console.error(`${JOB}: ${out.error}`);
      process.exitCode = 1;
    } else {
      console.log(`${JOB}: ${out.routes} route(s), ${out.requests} invocation(s) in the last ${WINDOW_HOURS} h`);
    }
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
