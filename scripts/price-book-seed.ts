/**
 * PRICE BOOK v1 — the re-runnable seed (admin module A4, decisions §6.1, Q-B).
 *
 *   npx vite-node scripts/price-book-seed.ts --sql   # print the seed statement 0256 carries
 *   npx vite-node scripts/price-book-seed.ts         # run it against DATABASE_URL
 *
 * The figures come from packages/db/src/plans.ts through `priceBookSeedPayload()`;
 * nothing here is typed by hand. Running it again answers 'unchanged'. If v1 in
 * the database ever differs from plans.ts the database function raises rather
 * than rewriting a published version: a changed price is a new version,
 * published from the admin Pricing tab.
 */
import { openDriver } from '../packages/db/src/driver';
import { priceBookSeedPayload, seedPriceBook } from '../packages/db/src/price-book';

/** The statement 0256 runs, built from plans.ts. The seed test compares the migration with it. */
export function seedStatement(): string {
  return `select public.cvl_price_book_seed($seed$${JSON.stringify(priceBookSeedPayload())}$seed$::jsonb);`;
}

async function main(): Promise<void> {
  if (process.argv.includes('--sql')) {
    console.log(seedStatement());
    return;
  }
  if (!process.env.DATABASE_URL) {
    console.error('price-book-seed: DATABASE_URL is not set; nothing was written.');
    process.exit(2);
  }
  const db = await openDriver();
  try {
    console.log(`price-book-seed: ${await seedPriceBook(db)}`);
  } finally {
    await db.close();
  }
}

// The module is the command, except under the test runner (vite-node puts no
// script path in process.argv; the same rule as scripts/usage-counters.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error('price-book-seed failed:', (error as Error).message);
    process.exit(1);
  });
}
