/**
 * EVENTS ARCHIVE — the nightly job behind spec §8.4b (0269).
 *
 *   npm run events-archive                       # Railway cron, 03:20 UTC (scripts/railway-fleet.mjs)
 *   npm run events-archive -- --dry-run          # the size, the trigger, what WOULD be archived
 *   npm run events-archive -- --restore events_v2_p20260801
 *                                                # back in Postgres; the job leaves it there for
 *                                                # RESTORE_HOLD_DAYS (30) days before archiving it again
 *
 * Every night it reads the database's size and records it; past the trigger
 * it moves each events partition older than the hot window — attached, or
 * detached by partman's retention — to Storage, one object per day, and
 * drops it (packages/db/src/events-archive.ts says why the window is what it
 * is). The size reading is the number to watch long before anything moves.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 * The module is the job (rank-cron.ts): nothing imports this file.
 */
import { openDriver } from '../packages/db/src/driver';
import { EVENTS_ARCHIVE_TRIGGER_BYTES, EVENTS_HOT_MONTHS, RESTORE_HOLD_DAYS, dbSizeBytes, listEventsPartitions, restorePartition, runEventsArchive } from '../packages/db/src/events-archive';
import { recordJobRun } from '../packages/db/src/job-runs';
import { replayStoreFromEnv } from '../packages/db/src/replay-store';

const JOB = 'events-archive';
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const restore = args[args.indexOf('--restore') + 1];

if (!process.env.DATABASE_URL) {
  console.error(`${JOB}: DATABASE_URL is required`);
  process.exit(1);
}

const driver = await openDriver();
const store = replayStoreFromEnv(process.env);
const gb = (n: number): string => `${(n / 1024 ** 3).toFixed(2)} GB`;
let failedRun: string | null = null;
try {
  if (args.includes('--restore')) {
    if (!restore || !store) throw new Error('--restore needs a partition name and the bucket (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)');
    const done = await restorePartition(driver, store, restore);
    console.log(`${JOB}: restored ${restore} — ${done.rows} row(s); it stays in Postgres at least ${RESTORE_HOLD_DAYS} days before the archive takes it again`);
  } else if (dryRun) {
    const size = await dbSizeBytes(driver);
    const partitions = await listEventsPartitions(driver);
    console.log(JSON.stringify({
      dry_run: true,
      db: gb(size),
      trigger: gb(EVENTS_ARCHIVE_TRIGGER_BYTES),
      over_trigger: size > EVENTS_ARCHIVE_TRIGGER_BYTES,
      hot_months: EVENTS_HOT_MONTHS,
      restore_hold_days: RESTORE_HOLD_DAYS,
      store: store ? 'replays bucket' : 'none',
      partitions: partitions.map((p) => ({ name: p.name, size: gb(p.bytes), attached: p.attached })),
    }));
  } else {
    const out = await runEventsArchive(driver, store);
    await recordJobRun(driver, {
      job: JOB,
      outcome: out.failed.length > 0 ? 'failed' : 'ok',
      counts: {
        db_bytes: out.db_bytes, trigger_bytes: out.trigger_bytes, over_trigger: out.over_trigger,
        candidates: out.candidates.length, held: out.held.length, archived: out.archived.length, rows: out.rows, bytes: out.bytes,
      },
      detail: out.failed.length > 0 ? out.failed.slice(0, 20).join('; ') : null,
    });
    console.log(
      `${JOB}: database ${gb(out.db_bytes)} of a ${gb(out.trigger_bytes)} trigger` +
        (out.over_trigger
          ? `; archived ${out.archived.length} of ${out.candidates.length} partition(s), ${out.rows} row(s), ${gb(out.bytes)}` +
            (out.held.length > 0 ? `; ${out.held.length} restored inside the last ${RESTORE_HOLD_DAYS} days left in place` : '')
          : '; nothing to archive'),
    );
    for (const f of out.failed) console.error(`${JOB}: ${f}`);
    if (out.failed.length > 0) failedRun = out.failed.join(' | ');
  }
} finally {
  await driver.close();
}
if (failedRun) {
  console.error(`${JOB}: ${failedRun}`);
  process.exit(1);
}
