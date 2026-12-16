/**
 * CVL-263 — the pre-deploy parity check's entry point.
 *
 *   npm run parity
 *
 * Run it BEFORE every deploy, paste the `select` it prints at the target
 * database, and read every column. Any false means the deploy would land on a
 * schema the code does not expect — which is the seven-minute outage of
 * 2026-08-18 08:0xZ, recorded in `apps/web/lib/migration-parity.ts`.
 *
 * Glue only. Every decision — which probes exist, what counts as an uncovered
 * migration, what the report says — lives in `apps/web/lib/migration-parity.ts`
 * where `366-migration-parity.test.ts` can reach it. That split is the lesson
 * `scripts/contract-canary.ts` writes down after CVL-87: a top-level-await
 * script cannot be imported, so anything decided here is decided where nothing
 * asserts it.
 */
// ponytail: apps/web archived 2026-08-20; repoint when the new site lands
import { coverageGaps, report } from '../.archive/web/lib/migration-parity';

console.log(report());

// A migration nothing can probe and nothing declares is a hole in this very
// check, so it is a non-zero exit rather than a line in a report someone skims.
if (coverageGaps().length > 0) process.exit(1);
