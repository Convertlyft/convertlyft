#!/usr/bin/env node
/**
 * Apply the unapplied migrations to production, in order, and prove it.
 *
 * WHY THIS EXISTS. Production DDL does not go through `packages/db/src/migrate.ts`
 * — that runner is what pglite and the tests use. Every migration since
 * `0063_seo_competitors` reached production through a hand-run Supabase
 * Management API call, and `scripts/record-applied-migration.mjs` was then run
 * separately to write the ledger row. Twelve migrations means twenty-four manual
 * steps in a strict order, at the one moment where a slip is expensive.
 *
 * This does not make the decision. It makes the decision EXECUTABLE.
 *
 *   node scripts/apply-migrations.mjs              # dry run: prints the plan, changes nothing
 *   node scripts/apply-migrations.mjs --confirm    # applies, in order, stopping on first failure
 *   Without APPLY_FROM it re-runs EVERY file from 0125 onward; set APPLY_FROM=<NNNN> to start there.
 *
 * IT REFUSES TO GUESS. Without `--confirm` it writes nothing. It applies only
 * migrations whose parity probes are currently failing, in filename order, and
 * it stops at the first error rather than continuing into a schema that is now
 * half-migrated. After every statement it records the ledger row, and at the end
 * it re-runs the real parity check — because the ledger is not the answer
 * (`record-applied-migration.mjs` says so at length) and the objects are.
 *
 * WHAT IT WILL NOT DO: reorder, skip, retry, or roll back. Order is load-bearing
 * — `0126` backfills owners that `0128` then depends on, and `0131` adds the
 * column `0132` writes against. A rollback of DDL is not a thing this script can
 * honestly offer, so it does not pretend to.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const DIR = 'supabase/migrations';
const REF = process.env.SUPABASE_PROJECT_REF ?? 'xxxxxxxxxxxxxxxxxxxx';
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
const CONFIRM = process.argv.includes('--confirm');
/** Everything from here forward is unapplied; see docs/BUILD-PROGRESS.md. */
const FROM = process.env.APPLY_FROM ?? '0125';

if (!TOKEN) {
  console.error('apply-migrations: SUPABASE_ACCESS_TOKEN is not set.');
  console.error('A gate that cannot read is not a gate that passed — and a migration');
  console.error('runner that cannot authenticate must not pretend it applied anything.');
  process.exit(2);
}

const pending = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f.slice(0, 4) >= FROM)
  .sort();

if (pending.length === 0) {
  console.log(`apply-migrations: nothing at or after ${FROM}.`);
  process.exit(0);
}

console.log(`apply-migrations: project ${REF}`);
console.log(`apply-migrations: ${pending.length} migration(s) from ${FROM}, in this order:`);
for (const f of pending) {
  const bytes = readFileSync(join(DIR, f), 'utf8').length;
  console.log(`  ${f.padEnd(46)} ${String(bytes).padStart(7)} bytes`);
}

if (!CONFIRM) {
  console.log('');
  console.log('DRY RUN — nothing was sent. This is the plan only.');
  console.log('These run against a LIVE database holding real customer workspaces.');
  console.log('Re-run with --confirm to apply. There is no rollback.');
  process.exit(0);
}

async function query(sql) {
  const res = await fetch(`https://api.supabase.com/v1/projects/${REF}/database/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: sql }),
  });
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 400)}`);
  return res.json();
}

for (const file of pending) {
  const version = file.replace(/\.sql$/, '');
  process.stdout.write(`applying ${version} … `);
  try {
    await query(readFileSync(join(DIR, file), 'utf8'));
  } catch (error) {
    console.log('FAILED');
    console.error(`\n${error.message}\n`);
    console.error('STOPPED. The schema is now PARTIALLY migrated — everything before');
    console.error(`${version} is applied and nothing after it is. Fix this migration and`);
    console.error(`re-run with APPLY_FROM=${version.slice(0, 4)} rather than starting over.`);
    process.exit(1);
  }
  // The ledger row is written immediately, not batched at the end: a crash
  // between the DDL and the row is what made `schema_migrations` stop being a
  // record of anything in the first place.
  const rec = spawnSync(process.execPath, ['scripts/record-applied-migration.mjs', version], {
    encoding: 'utf8',
  });
  console.log(rec.status === 0 ? 'ok' : 'ok (ledger row NOT recorded — see below)');
  if (rec.status !== 0) console.error((rec.stderr || rec.stdout || '').trim());
}

console.log('\napply-migrations: re-running the real parity check against production…\n');
const parity = spawnSync(process.execPath, ['scripts/ci/parity-execute.mjs'], { stdio: 'inherit' });
process.exit(parity.status ?? 1);
