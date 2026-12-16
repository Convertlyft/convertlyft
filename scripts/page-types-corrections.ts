/**
 * page-types:corrections — how often the page type estimates are corrected (Page types epic PT9).
 *
 *   npm run page-types:corrections [-- --days 30] [-- --ws <workspace id>]
 *
 * Internal, read only. Per estimated type, over the window: the estimates a person or their rule
 * acted on (`reviewed`), how many of those got a different type (`corrected`, by a person and by a
 * rule), and how often a person overruled a platform convention (the alarm that a convention is
 * wrong). A batch that was undone does not count. From page_type_changes
 * (packages/db/src/page-types/owner-rules.ts correctionRate). The totals are also in every
 * page-types cron pass's run marker (Admin → Jobs).
 */
import { openDriver } from '../packages/db/src/driver';
import { correctionRate } from '../packages/db/src/page-types/owner-rules';

const arg = (name: string): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] ?? null : null;
};

if (!process.env.DATABASE_URL) {
  console.error('page-types:corrections: DATABASE_URL is required');
  process.exit(1);
}
const days = Number(arg('days') ?? 30);
if (!Number.isInteger(days) || days < 1 || days > 365) {
  console.error('page-types:corrections: --days is a whole number from 1 to 365');
  process.exit(1);
}
const driver = await openDriver();
try {
  const rows = await correctionRate(driver, { days, workspaceId: arg('ws') });
  console.log(`page types corrected over the last ${days} days${arg('ws') ? ` (workspace ${arg('ws')})` : ' (every site)'}:`);
  console.table(rows.map((r) => ({
    type: r.type, reviewed: r.reviewed, corrected: r.corrected, 'by a person': r.byPerson, 'by a rule': r.byRule,
    'overruled a platform': r.overruledPlatform, rate: r.reviewed > 0 ? `${((r.corrected * 100) / r.reviewed).toFixed(1)}% of ${r.reviewed}` : '—',
  })));
} finally {
  await driver.close();
}
