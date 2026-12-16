/**
 * [removed when published: a note that named a real site or a private business detail]
 * owner-approved 2026-10-16). packages/db/src/ingest-canary.ts holds the run and says why.
 *
 *   npm run ingest-canary          # Railway cron, every 5 minutes (scripts/railway-fleet.mjs)
 *
 * ONE CONNECTION, NOT THE POOL. On 2026-10-16 the alerter shared a poisoned pool and skipped its
 * ticks. This job opens a single pg.Client with its own timeouts, uses it for its reads and its
 * job_runs marker, and closes it. If even that cannot connect, there is no state to hold a page
 * to once, so the "cannot reach the database" page goes out at most every 30 minutes.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import pg from 'pg';
import type { PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { CANARY_JOB, canaryConfig, pageUnreachableNow, pgCanaryReads, runIngestCanary, unreachableMessage } from '../packages/db/src/ingest-canary';
import { opsTelegramSender } from '../packages/db/src/ops-telegram';
import { alertHookSender } from '../packages/db/src/ops-alert-hook';
import { pgSsl } from '../packages/db/src/supabase-tls';

/** A single short-lived connection: no pool, bounded connect and statement time. */
export async function openDirect(url: string): Promise<PgDriver> {
  const client = new pg.Client({
    connectionString: url,
    ssl: pgSsl(url),
    connectionTimeoutMillis: 10_000,
    statement_timeout: 10_000,
    query_timeout: 15_000,
    application_name: CANARY_JOB,
  });
  await client.connect();
  const driver: PgDriver = {
    query: async <T>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[],
    exec: async (sql, params = []) => {
      await client.query(sql, params);
    },
    transaction: () => Promise.reject(new Error('ingest-canary: no transactions on the canary connection')),
    close: () => client.end(),
  };
  return driver;
}

async function main(): Promise<void> {
  // CVL-379: its pages become CVA tasks too (CVL_ALERTS_HOOK_URL/SECRET on this service; unset = Telegram only).
  const sender = alertHookSender(opsTelegramSender());
  const config = canaryConfig();
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error('DATABASE_URL is required');
  let db: PgDriver;
  try {
    db = await openDirect(url);
  } catch (error) {
    console.error(`${CANARY_JOB}: cannot reach the database: ${(error as Error)?.name ?? 'error'}`);
    if (pageUnreachableNow(new Date())) {
      await sender.send(unreachableMessage(error), { rule: 'canary_db_unreachable', kind: 'event', dedupKey: null, group: null, incidentId: null, at: new Date().toISOString() });
    }
    process.exitCode = 1;
    return;
  }
  try {
    if ('missing' in config) {
      await recordJobRun(db, { job: CANARY_JOB, outcome: 'failed', detail: `not set: ${config.missing.join(', ')}` });
      console.error(`${CANARY_JOB}: not set: ${config.missing.join(', ')}`);
      process.exitCode = 1;
      return;
    }
    const out = await runIngestCanary({
      store: { ...pgCanaryReads(db), record: (r) => recordJobRun(db, r) },
      sender,
      config,
    });
    console.log(`${CANARY_JOB}: sent ${out.sent}, found ${out.found}, lost ${out.lost}, pages ${out.messages.length}`);
    for (const e of out.errors) console.error(`${CANARY_JOB}: ${e}`);
    if (out.errors.length > 0) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${CANARY_JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
