/**
 * CVL-889 S10 — THE NIGHT STUDY (packages/db/src/pile-up-study.ts). Read-only: writes nothing, flags nothing.
 *
 *   DATABASE_URL=<read-only role> npx vite-node scripts/pile-up-study.ts --site <workspace id> --days 2026-11-12,2026-11-13,2026-11-14
 *
 * At most 7 days, lying within 14 days of each other. The night slot, one rule (as scripts/pile-up-bots-dry.ts): a run may START 02:00–03:30 UTC; 03:45 UTC is the hard stop,
 * after which no new read starts (named 'stopped'). One read at a time, each its own READ ONLY transaction under an 8 s
 * statement_timeout. Prints one JSON object: per day and group, counts and shares of the first page view's signals. The
 * site id is cut to 8 characters; no session or visitor id is read out.
 */
import { openDriver } from '../packages/db/src/driver';
import { daysOf, readOnly, slotOpen, slotStop } from '../packages/db/src/pile-up-bots';
import { studySite } from '../packages/db/src/pile-up-study';

const arg = (name: string) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const site = arg('--site');
const days = arg('--days')?.split(',').filter(Boolean) ?? [];

if (!process.env.DATABASE_URL) {
  console.error('pile-up-study: DATABASE_URL is required (the read-only role)');
  process.exit(1);
}
if (!site || !/^[0-9a-f-]{36}$/.test(site) || days.length === 0 || days.length > 7 || !days.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) {
  console.error('pile-up-study: --site <workspace id> and --days <1 to 7 YYYY-MM-DD, comma-separated> are required');
  process.exit(1);
}
const span = [...days].sort();
if (daysOf(span[0]!, span.at(-1)!).length > 14) { // the dry run reads every day from the first − 28 to the last
  console.error('pile-up-study: --days must lie within 14 days of each other');
  process.exit(1);
}
const now = new Date();
if (!slotOpen(now)) {
  console.error(`pile-up-study: a run may start only 02:00–03:30 UTC (hard stop 03:45 UTC); now ${now.toISOString()}`);
  process.exit(1);
}

const driver = await openDriver();
try {
  const t0 = Date.now();
  const out = await studySite(readOnly(driver), site, days, { stopAt: slotStop(now) });
  console.log(JSON.stringify({ site: site.slice(0, 8), ...out, ms: Date.now() - t0, done: new Date().toISOString() }));
} finally {
  await driver.close();
}
