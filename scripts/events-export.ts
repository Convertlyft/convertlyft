/**
 * CVL-582 S17b — the monthly events exporter, BY HAND (no cron runs it; packages/db/src/events-export.ts says why).
 *
 *   DATABASE_URL=… SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… npx vite-node scripts/events-export.ts export  --month 2025-01 [--site <id>] [--again]
 *   …                                                                     verify  --month 2025-01
 *   …                                                                     drop    --month 2025-01 --confirm 2025-01
 *   …                                                                     restore --month 2025-01 [--site <workspace id>]
 *
 * export and verify write the bucket and the registry only. export, verify and drop run only 02:00-04:00 UTC; export
 * stops at 04:00 and a re-run carries on (--again re-exports sites already exported, after a failed verify). drop
 * refuses unless the events_month_drop flag is on, every site is verified and matches its partition, past the PITR hold,
 * outside the hot window, and the month is confirmed. One JSON line out; exit 1 on a refusal or a failure.
 */
import { openDriver } from '../packages/db/src/driver';
import { dropMonth, exportMonth, restoreMonth, verifyMonth } from '../packages/db/src/events-export';
import { replayStoreFromEnv } from '../packages/db/src/replay-store';

const args = process.argv.slice(2);
const [step] = args;
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] ?? null : null; };
const fail = (why: string) => { console.error(`events-export: ${why}`); process.exit(1); };
const month = opt('month');
if (!step || !['export', 'verify', 'drop', 'restore'].includes(step)) fail('usage: export|verify|drop|restore --month YYYY-MM');
if (!month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail('--month YYYY-MM is required');
const site = opt('site');
if (site && !/^[0-9a-f-]{36}$/i.test(site)) fail('--site needs a workspace id');
if (!process.env.DATABASE_URL) fail('DATABASE_URL is required');
const store = replayStoreFromEnv(process.env);
if (!store && step !== 'drop') fail('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required');

const db = await openDriver();
try {
  const out = step === 'export' ? await exportMonth(db, store!, month!, new Date(), { site, again: args.includes('--again') })
    : step === 'verify' ? await verifyMonth(db, store!, month!)
      : step === 'drop' ? await dropMonth(db, month!, { confirm: opt('confirm') })
        : await restoreMonth(db, store!, month!, { site });
  console.log(JSON.stringify({ step, month, ...out }));
  if (('failed' in out && out.failed.length) || ('stopped' in out && out.stopped)) process.exitCode = 1;
} catch (error) {
  console.error(`events-export: ${String((error as Error)?.message ?? error)}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
