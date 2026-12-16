/**
 * Forms that are not forms — the backfill (2026-10-15, packages/db/src/form-kind.ts). Ingest now stores
 * a search box or Add to cart button's form event as `search_box` / `cart_button`; this applies the
 * same rule, once, to the rows stored before, and marks each touched site's rollups for a rebuild.
 *
 *   npx vite-node scripts/form-kinds-backfill.ts            dry run (default) — counts, writes nothing
 *   npx vite-node scripts/form-kinds-backfill.ts --apply    commits it (one statement)
 *
 * Reversible: each relabelled row keeps the tag's key in properties.form_event.
 * [removed when published: a note that named a real site or a private business detail]
 * 8,580 rows (6,886 search box, 1,694 Add to cart) on 3 sites.
 *
 * DATABASE_URL is required and unguessed, as errors-backfill.ts: openDriver falls back to local pglite.
 */
import { openDriver } from '../packages/db/src/driver';
import { backfillFormKinds } from '../packages/db/src/form-kind';

if (!process.env.DATABASE_URL) {
  console.error('form-kinds-backfill: DATABASE_URL is required (service-role Postgres connection)');
  process.exit(1);
}

const driver = await openDriver();
try {
  console.log(JSON.stringify(await backfillFormKinds(driver, process.argv.slice(2).includes('--apply'))));
} finally {
  await driver.close();
}
