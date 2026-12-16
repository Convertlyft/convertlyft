/**
 * CVL-340 Story 4 — relabel every session of every workspace (packages/db/src/session-relabel.ts).
 *
 *   npx vite-node scripts/relabel-sessions.ts            dry run (default): before/after per channel, every site
 *   npx vite-node scripts/relabel-sessions.ts --workspace <id> [--scope product-sync-paid|app-referrer]
 *                                                        dry run of one site (CVL-949), optionally only the CVL-941 change
 *   npx vite-node scripts/relabel-sessions.ts --apply --workspace <id> --scope product-sync-paid|app-referrer
 *                                            --max-changes <N> --backup <new file>
 *                                                        commits it: refused over N sessions; the old values are written
 *                                                        to the backup file (one JSON row per session) before any write
 *   npx vite-node scripts/relabel-sessions.ts --restore <backup file> --workspace <id>
 *                                                        puts a backup's values back (CVL-949)
 *   ... [--batch-size <1-1000>] [--events-for <file of session ids>]
 *                                                        write batch size (default 1,000); before an apply, bring the
 *                                                        listed sessions' events to their current entry channel
 *
 * CVL-949: --apply and --restore need --workspace; an apply needs --scope, --max-changes and --backup as well
 * (scripts/relabel-sessions-args.ts). A whole relabel (no --scope) is a dry run only.
 *
 * Prod backfill rule (feedback-prod-backfill-off-peak): --apply and --restore run only 02:00–04:00 UTC, in batches
 * [removed when published: a note that named a real site or a private business detail]
 * may run any time. DATABASE_URL is required — without it openDriver falls back to a local pglite.
 * Role: a privileged (service-role) DSN, never cvl_cron. A scheduled run needs either that, or grants for UPDATE on
 * sessions, SELECT (id, workspace_id, first_touch) on visitors and INSERT, UPDATE on rollup_daily_dirty (CVL-442 S8
 * marks each batch's days in the same statement as its UPDATE). A dry run writes nothing (only the advisory lock):
 * CVL-949's prod dry run uses the read-only role.
 *
 * CVL-949: --statement-timeout <s> (default 120, at most 300) caps every statement. The pooler drops a cap sent at
 * connect, so the run holds one connection that SETs it first, and reads nothing until pg_settings shows it. A scoped
 * run prints one progress line per page of visitors (counts only); page 0 is the visitor read.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { openDriver } from '../packages/db/src/driver';
import { checkStatementCap, finishRelabel, relabelWorkspace, restoreRelabel, type RelabelBackupRow, type RelabelPage } from '../packages/db/src/session-relabel';
import { relabelArgs } from './relabel-sessions-args';

const LOCK_KEY = 340_004; // CVL-340 Story 4
const run = relabelArgs(process.argv.slice(2), new Date().getUTCHours());
if ('error' in run) {
  console.error(`relabel-sessions: ${run.error}`);
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('relabel-sessions: DATABASE_URL is required (service-role Postgres connection)');
  process.exit(1);
}
// Read before the lock: a backup that does not parse stops the restore before it touches anything.
const restoreRows = run.mode === 'restore'
  ? readFileSync(run.restoreFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RelabelBackupRow)
  : null;
// CVL-949 forward finish: one session id per line, read before the lock like a backup.
const eventsFor = run.mode === 'apply' && run.eventsFor
  ? readFileSync(run.eventsFor, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)
  : null;
if (eventsFor && eventsFor.length === 0) {
  console.error('relabel-sessions: --events-for file lists no session');
  process.exit(1);
}
const batchSize = run.batchSize ?? 1000;

const driver = await openDriver({ statementTimeoutMs: run.statementTimeoutS * 1000 });
try {
  await checkStatementCap(driver, run.statementTimeoutS * 1000);
  const [lock] = await driver.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY]);
  if (!lock?.ok) {
    console.error('relabel-sessions: another run holds the lock');
    process.exitCode = 1;
  } else {
    const workspaces = run.workspace
      ? await driver.query<{ id: string }>('SELECT id FROM workspaces WHERE id = $1', [run.workspace])
      : await driver.query<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at');
    if (run.workspace && workspaces.length === 0) {
      console.error('relabel-sessions: no workspace with that id');
      process.exitCode = 1;
    } else if (run.mode === 'restore') {
      console.log(JSON.stringify({ mode: 'restore', sessions: restoreRows!.length }));
      console.log(JSON.stringify(await restoreRelabel(driver, run.workspace, restoreRows!, { batchSize, sleepMs: 200 })));
    } else {
      console.log(JSON.stringify({ mode: run.mode, workspaces: workspaces.length, scope: run.scope ?? 'all' }));
      let failed = 0;
      for (const { id } of workspaces) {
        try {
          const opts = {
            apply: run.mode === 'apply',
            batchSize,
            sleepMs: 200,
            scope: run.scope,
            onPage: (p: RelabelPage) => console.log(JSON.stringify({ progress: p })),
            ...(run.mode === 'apply'
              ? {
                  maxChanges: run.maxChanges,
                  backup: (rows: RelabelBackupRow[]) =>
                    writeFileSync(run.backup.file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', { flag: run.backup.flag }),
                }
              : {}),
          };
          // --events-for: the listed sessions' events first, then the apply; one rebuild request at the end either way.
          console.log(JSON.stringify(eventsFor
            ? (await finishRelabel(driver, id, eventsFor, { ...opts, apply: true, onEvents: (e) => console.log(JSON.stringify({ events: e })) })).relabel
            : await relabelWorkspace(driver, id, opts)));
        } catch (err) {
          failed++;
          console.error(`relabel-sessions: workspace ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (failed) process.exitCode = 1;
    }
    await driver.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  }
} finally {
  await driver.close();
}
