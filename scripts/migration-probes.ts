/**
 * CVL-388 — the parity probes of ONE migration, as JSON, for scripts/record-applied-migration.mjs.
 *
 *   vite-node scripts/migration-probes.ts 0381_gsc_query_day
 *
 * The probes whose final state that file decides (resolvedProbes), so a migration a later one superseded is
 * asked only what is still its own. Glue only: the derivation lives in .archive/web/lib/migration-parity.ts.
 */
import { resolvedProbes } from '../.archive/web/lib/migration-parity';

const version = process.argv[2] ?? '';
console.log(JSON.stringify(resolvedProbes().filter((p) => p.file === `${version}.sql`).map(({ target, sql }) => ({ target, sql }))));
