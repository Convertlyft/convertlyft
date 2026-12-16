#!/usr/bin/env node
/**
 * Write a `schema_migrations` row for a migration that was applied through the
 * Supabase Management API.
 *
 * WHY THIS EXISTS. Production `schema_migrations` tops out at
 * `0063_seo_competitors` while objects created by migrations far beyond it
 * plainly exist. Every migration applied through the Management API since then
 * changed the database and wrote no ledger row — so the ledger does not lag by
 * a little, it stopped being a record of anything at all.
 *
 * That is worse than having no ledger. A table called `schema_migrations` with
 * rows in it reads as authoritative, and anyone who queries it to answer "is
 * 0127 applied?" gets a confident no for a migration that might be applied, or
 * a confident yes for one that was rolled back by hand.
 *
 * `packages/db/src/migrate.ts` writes rows correctly — but that runner is what
 * pglite and the tests use. Production DDL does not go through it.
 *
 * THIS SCRIPT DOES NOT APPLY ANYTHING. It records that something was applied.
 * Run it immediately after the Management API call, with the same version:
 *
 *     SUPABASE_ACCESS_TOKEN=… node scripts/record-applied-migration.mjs 0127_api_token_flags
 *
 * CVL-388 (2026-10-19): it WRITES the row and reads it back. It used to print the
 * INSERT for a person to paste, and nobody pasted it: prod stopped at 0369 while
 * 0370–0387 were applied (16 rows recorded by hand, 10-19). Without a token it
 * refuses (exit 2) and prints the SQL, so a missing row is a failed step, not a
 * silent one.
 *
 * THE LEDGER IS STILL NOT THE ANSWER. `npm run parity` derives existence probes
 * from every migration file and asks the real database; that is what
 * `scripts/ci/parity-execute.mjs` runs, and it is what blocks deploy-prod. This
 * script exists so the ledger stops actively lying, not so it becomes the
 * source of truth. Probe the objects; do not trust a row.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2];

if (!version) {
  console.error('usage: node scripts/record-applied-migration.mjs <version>');
  console.error('   eg: node scripts/record-applied-migration.mjs 0127_api_token_flags');
  process.exit(2);
}

// Refuse a version that is not a real migration, so a typo cannot write a row
// claiming something that does not exist was applied.
const known = readdirSync(path.join(repo, 'supabase', 'migrations'))
  .filter((f) => f.endsWith('.sql'))
  .map((f) => f.replace(/\.sql$/, ''));

if (!known.includes(version)) {
  console.error(`no such migration: ${version}`);
  console.error(`closest known: ${known.filter((k) => k.startsWith(version.slice(0, 4))).join(', ') || '(none)'}`);
  process.exit(1);
}

const REF = process.env.SUPABASE_PROJECT_REF ?? 'xxxxxxxxxxxxxxxxxxxx';
const TOKEN = process.env.SUPABASE_ACCESS_TOKEN;
const insert = `INSERT INTO public.schema_migrations (version) SELECT '${version}' WHERE NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '${version}')`;

if (!TOKEN) {
  console.error('record-applied-migration: SUPABASE_ACCESS_TOKEN is not set, so NO ROW WAS WRITTEN.');
  console.error(`Run this for project ${REF}, then confirm it with the parity check:`);
  console.error(`${insert};`);
  process.exit(2);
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

// THE ROW ONLY FOLLOWS THE OBJECTS. A row for a migration whose objects are not on the database is the lie
// this script exists to stop, so its parity probes are asked first and any false refuses (exit 1). A file
// with no probe of its own (data only, or every object superseded) is recorded with a warning.
let probes;
try {
  probes = JSON.parse(execFileSync('npx', ['vite-node', 'scripts/migration-probes.ts', version], { cwd: repo, encoding: 'utf8' }).trim().split('\n').at(-1));
} catch (error) {
  console.error(`record-applied-migration: could not derive the probes for ${version}: ${error.message}`);
  process.exit(2);
}
try {
  if (probes.length === 0) {
    // Nothing on the database can confirm it, so recording it is a claim a person makes on purpose.
    if (!process.argv.includes('--force')) {
      console.error(`record-applied-migration: ${version} has no probe of its own (data only, or superseded), so nothing can confirm it is applied. Re-run with --force to record it on your word.`);
      process.exit(1);
    }
    console.warn(`record-applied-migration: ${version} has no probe of its own; recording on your word (--force).`);
  } else {
    const [row] = await query(`select ${probes.map((p, i) => `(${p.sql})::bool as p${i}`).join(', ')}`);
    const missing = probes.filter((_, i) => row?.[`p${i}`] !== true).map((p) => p.target);
    if (missing.length) {
      console.error(`record-applied-migration: ${version} is NOT applied (probes false: ${missing.join(', ')}). No row written.`);
      process.exit(1);
    }
  }
  // CVL-388 (0397, 10-19): a migration that adds a column the quiet-account eraser must read, without the grant,
  // switches the eraser OFF in production while every job reports ok. Its whole surface is asked here; a gap refuses.
  const eraserGaps = JSON.parse(execFileSync('npx', ['vite-node', 'scripts/eraser-surface-check.ts'], {
    cwd: repo, encoding: 'utf8', env: { ...process.env, SUPABASE_ACCESS_TOKEN: TOKEN },
  }).trim().split('\n').at(-1));
  if (eraserGaps.length) {
    console.error(`record-applied-migration: ${version} left the eraser (cvl_eraser) short of ${eraserGaps.length} privilege(s): ${eraserGaps.slice(0, 10).join('; ')}. Grant them (0308's pattern), then record. No row written.`);
    process.exit(1);
  }
  await query(insert);
  const rows = await query(`SELECT version FROM public.schema_migrations WHERE version = '${version}'`);
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error(`read back ${JSON.stringify(rows).slice(0, 200)}`);
} catch (error) {
  console.error(`record-applied-migration: the row for ${version} was NOT recorded: ${error.message}`);
  process.exit(1);
}
console.log(`recorded ${version} (read back). The ledger is not the answer: npm run parity && node scripts/ci/parity-execute.mjs`);
