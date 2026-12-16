/**
 * PRICE BOOK v2 — the launch seed (Pricing v2 V9, step 1). Re-runnable: 'inserted' then 'unchanged'.
 *
 *   npx vite-node scripts/price-book-v2-seed.ts --sql      # print the statement, write nothing
 *   npx vite-node scripts/price-book-v2-seed.ts --launch   # seed + publish v2 against DATABASE_URL
 *
 * Publishing v2 pins every NEW account to it, so the write runs only with --launch, in the quiet
 * hour of the switch flip (runbook pricing-v2-V9-launch-runbook.md). v1 stays published.
 */
import { openDriver } from '../packages/db/src/driver';
import { seedPriceBook } from '../packages/db/src/price-book';
import { priceBookV2Payload, priceBookV2SeedStatement } from '../packages/db/src/price-book-v2';

async function main(): Promise<void> {
  if (process.argv.includes('--sql')) {
    console.log(priceBookV2SeedStatement());
    return;
  }
  if (!process.argv.includes('--launch')) {
    console.error('price-book-v2-seed: publishing v2 pins new accounts to it; run with --launch at the flip, or --sql to print.');
    process.exit(2);
  }
  if (!process.env.DATABASE_URL) {
    console.error('price-book-v2-seed: DATABASE_URL is not set; nothing was written.');
    process.exit(2);
  }
  const db = await openDriver();
  try {
    console.log(`price-book-v2-seed: ${await seedPriceBook(db, priceBookV2Payload())}`);
  } finally {
    await db.close();
  }
}

if (!process.env.VITEST) {
  main().catch((error) => {
    console.error('price-book-v2-seed failed:', (error as Error).message);
    process.exit(1);
  });
}
