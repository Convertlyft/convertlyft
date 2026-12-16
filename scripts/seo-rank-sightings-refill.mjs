// CVL-482 1.2 — refill the rival positions "Check now" read and did not keep, for the last 29 days.
//
//   DATABASE_URL=… node scripts/seo-rank-sightings-refill.mjs            dry run (default): counts, reads and writes nothing
//   DATABASE_URL=… node scripts/seo-rank-sightings-refill.mjs --apply    re-reads the stored tasks and stores their rivals
//
// The logic is apps/web/seo-rank-sightings.mjs `refillSightings` (tested on pglite in seo-rank-sightings.test.ts).
// SAFE TO RUN TWICE: a check with any rival or its page facts stored is skipped (a re-read that found no rival leaves
// serp_item_types set as its done-marker), so a second run finds nothing to do.
// MONEY: re-reading a task by its stored id within thirty days is free (DataForSEO task_get docs). The first reply's
// `cost` is printed per site, and a reply that costs more than 0 stops that site before a second read.
// Capped at REFILL_LIMIT checks per site per run, oldest first.
//
// DATABASE_URL is required and never guessed; prod writes follow the usual prod-DB rules (pooler DSN, off-peak).
import pg from 'pg';
import { resolveEnv } from '../apps/web/seo-guards.mjs';
import { DFS_BASE, hasDataForSeoCredentials } from '../apps/web/seo-client.mjs';
import { REFILL_DAYS, refillSightings } from '../apps/web/seo-rank-sightings.mjs';

const apply = process.argv.slice(2).includes('--apply');
if (!process.env.DATABASE_URL) {
  console.error('seo-rank-sightings-refill: DATABASE_URL is required');
  process.exit(1);
}
const env = resolveEnv();
if (apply && !hasDataForSeoCredentials(env)) {
  console.error('seo-rank-sightings-refill: --apply needs the search-data provider credentials');
  process.exit(1);
}
const dfsCtx = { env, baseUrl: env.DATAFORSEO_BASE_URL ?? DFS_BASE };
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1, connectionTimeoutMillis: 10_000 });
try {
  const { rows } = await pool.query(
    `select distinct workspace_id from seo_rank_intents
      where task_id is not null and status in ('ranked', 'not_seen') and run_date >= current_date - ${REFILL_DAYS}
      order by workspace_id`,
  );
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', sites: rows.length }));
  for (const { workspace_id: ws } of rows) {
    const out = await refillSightings({ pool, ws, dfsCtx, apply, log: (line) => console.log(JSON.stringify(line)) });
    console.log(JSON.stringify(out));
    if (out.stoppedOnCost) {
      console.error('seo-rank-sightings-refill: stopped, the vendor charged for a re-read');
      process.exitCode = 2;
      break;
    }
  }
} finally {
  await pool.end();
}
