/**
 * change-readings (CVL-846 S23): the nightly reading of every fix claim's figure, and the verdict ledger
 * (packages/db/src/loop/readings.ts holds the rule). Each window is counted the way the weekly insight run counts its
 * own: scripts/insight/windows.ts windowFor, then insight/signals.ts buildSignals, so a reading's numbers are the ones
 * the to-do showed. Windows are cached per site and dates within a run (a reading asks for two, widening asks again).
 *
 * Writes its own job_runs marker as 'change-readings'. Runs on its own Railway service daily at 06:30 UTC (owner,
 * 13 Nov; scripts/railway-fleet.mjs and the job registry, CVL-846 S23b). By hand: `npm run change-readings`.
 */
import { openDriver, type PgDriver } from '../../packages/db/src/driver';
import { recordJobRun } from '../../packages/db/src/job-runs';
import { listFunnels } from '../../packages/db/src/funnels';
import { buildSignals, type RawWindow } from '../../packages/db/src/insight/signals';
import type { SignalSet } from '../../packages/db/src/insight/types';
import { readCounts, runReadings, type RunOptions } from '../../packages/db/src/loop/readings';
import { watchableFunnels, windowFor } from '../insight/windows';

export const JOB = 'change-readings';

/** The figure over one window, as the weekly run would count it. */
export function windowCounts(db: PgDriver): RunOptions['count'] {
  const cache = new Map<string, Promise<{ raw: RawWindow; set: SignalSet }>>();
  return async (ws, metric, from, to) => {
    const key = `${ws}|${from}|${to}`;
    if (!cache.has(key)) {
      cache.set(key, (async () => {
        const funnels = watchableFunnels(await listFunnels(db, ws));
        const raw = await windowFor(db, ws, from, to, funnels, { seo: false, sessionCounts: false });
        return { raw, set: buildSignals(raw) };
      })());
    }
    const { raw, set } = await cache.get(key)!;
    return readCounts(raw, set, metric);
  };
}

export async function runChangeReadings(db: PgDriver, opts: Partial<RunOptions> = {}): Promise<{ errors: string[] }> {
  const out = await runReadings(db, { now: opts.now ?? new Date(), count: opts.count ?? windowCounts(db) }).catch(async (error) => {
    await recordJobRun(db, { job: JOB, outcome: 'failed', detail: `could not run: ${String((error as Error)?.message ?? error).slice(0, 300)}` }).catch(() => {});
    throw error;
  });
  await recordJobRun(db, {
    job: JOB,
    outcome: out.errors.length ? 'failed' : 'ok',
    counts: { seeded: out.seeded, read: out.read, final: out.final, errors: out.errors.length },
    detail: out.errors.slice(0, 20).join('; ').slice(0, 4000) || null,
  });
  console.log(`${JOB}: ${out.seeded} new, ${out.read} read, ${out.final} final, ${out.errors.length} error(s)`);
  return out;
}

// vite-node puts no script path in argv (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  (async () => {
    const db = await openDriver();
    try {
      if ((await runChangeReadings(db)).errors.length) process.exitCode = 1;
    } finally {
      await db.close();
    }
  })().catch((error) => {
    console.error(`${JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
