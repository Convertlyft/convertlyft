/**
 * CVL-498 — flag the likely bots that visited before sessions.likely_bot existed (packages/db/src/likely-bot-backfill.ts).
 *
 *   npx vite-node scripts/backfill-likely-bot.ts            dry run (default): per site, what it would flag, writes nothing
 *   npx vite-node scripts/backfill-likely-bot.ts --apply    commits it
 *
 * Owner decision 2026-10-26 (YES). Prod backfill rule (feedback-prod-backfill-off-peak): --apply writes only 02:00–04:00
 * [removed when published: a note that named a real site or a private business detail]
 * pg_try_advisory_xact_lock so two runs never write at once. A dry run reads one day of events per page, each under a
 * 30 s statement_timeout. --apply refuses until 0482 (function and trigger) is applied.
 * DATABASE_URL is required — without it openDriver falls back to a local pglite. Role: a privileged (service-role) DSN.
 */
import { openDriver } from '../packages/db/src/driver';
import { backfillLikelyBot, bots0482Live } from '../packages/db/src/likely-bot-backfill';

const apply = process.argv.slice(2).includes('--apply');

if (!process.env.DATABASE_URL) {
  console.error('backfill-likely-bot: DATABASE_URL is required (service-role Postgres connection)');
  process.exit(1);
}

const driver = await openDriver();
try {
  // The window and the lock are checked inside, per batch (likely-bot-backfill.ts): a run that outlives 04:00 UTC
  // stops there, and two runs never write at once. 0482 first: the switcher's total follows each flagged row only then.
  if (apply && !(await bots0482Live(driver))) {
    console.error('backfill-likely-bot: 0482 is not applied (function and sessions_count_bot trigger); apply it first');
    process.exitCode = 1;
  } else {
    const workspaces = await driver.query<{ id: string; name: string }>('SELECT id, name FROM workspaces ORDER BY created_at');
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', workspaces: workspaces.length }));
    let failed = 0;
    const total = { candidates: 0, counted_visits: 0, flagged: 0 };
    for (const { id, name } of workspaces) {
      try {
        const r = await backfillLikelyBot(driver, id, { apply, batchSize: 1000, sleepMs: 200 });
        total.candidates += r.candidates; total.counted_visits += r.counted_visits; total.flagged += r.flagged;
        if (r.candidates > 0 || r.stopped) console.log(JSON.stringify({ name, ...r }));
        if (r.stopped) { console.error(`backfill-likely-bot: stopped (${r.stopped}); run it again in the next window`); process.exitCode = 1; break; }
      } catch (err) {
        failed++;
        console.error(`backfill-likely-bot: workspace ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    console.log(JSON.stringify({ total }));
    if (failed) process.exitCode = 1;
  }
} finally {
  await driver.close();
}
