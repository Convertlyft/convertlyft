/**
 * The Errors room backfill (docs/design/errors-room-2026-09-25.md §4.7, §9.5; Task 6) — re-runs the
 * classifier and fingerprint over EVERY stored `exception`/`resource_error` event, every run, rebuilds
 * `issue_groups` to match by full aggregate recompute (never an incremental replay — see
 * `error-backfill.ts`'s header for why that is what makes a re-run safe), and records the measured
 * before/after counts the room's one-time rollout note quotes. The logic lives in
 * `packages/db/src/error-backfill.ts` (`backfillWorkspaceErrors`, testable on pglite); this is the
 * command that drives it over every workspace.
 *
 *   npx vite-node scripts/errors-backfill.ts             dry run (default) — prints before/after, writes nothing
 *   npx vite-node scripts/errors-backfill.ts --apply      commits it
 *   npx vite-node scripts/errors-backfill.ts --files      CVL-620: counts the open failed loads Jev placed (dry run)
 *   npx vite-node scripts/errors-backfill.ts --files --apply   hands them back to the file check — a PROD WRITE,
 *                                                         run only with the owner's OK, and only 02:00–04:00 UTC
 *   npx vite-node scripts/errors-backfill.ts --judged     CVL-779 item 2: counts the labels our team's earlier grades set
 *   npx vite-node scripts/errors-backfill.ts --judged --apply  sets them (owner_source 'judged') — a PROD WRITE, run only
 *                                                         with the owner's OK (on the dry run's numbers), only 02:00–04:00 UTC
 *   npx vite-node scripts/errors-backfill.ts --judged --undo [--apply]  the exact undo of that backfill (its owner activity
 *                                                         rows): a dry run, or with --apply a PROD WRITE on the owner's OK
 *
 * DRY RUN runs the real re-classification and rebuild — inside a transaction that is then rolled back
 * — because that is the only way to know the true "after" (see error-backfill.ts's header). Nothing is
 * written.
 *
 * ONE TRANSACTION PER WORKSPACE. Measured production volume, 2026-09-29 (task-6-brief.md): 1,141
 * `exception` + 2,373 `resource_error` events, all time. ponytail: the day one workspace's own volume
 * outgrows a single transaction, THAT day's count is what sizes a batch cursor — not a guess made now.
 *
 * A RE-RUN IS SAFE. `backfillWorkspaceErrors` rebuilds every group's `event_count`/`first_seen`/
 * `last_seen` as an aggregate over ALL of a fingerprint's current events (`GROUP BY`, `MIN`, `MAX`,
 * `COUNT`) rather than incrementing one at a time, so recomputing the same input twice lands on the
 * same numbers — no double-counting, no duplicate rows. A rules or signature change between two runs
 * is picked up correctly (an event's owner and fingerprint can move; the group it leaves behind is
 * dropped unless a person touched it) — see error-backfill.ts's header for the exact rule.
 *
 * vite-node rather than bare `node` — see scripts/digest-cron.ts's header for why (packages/db is
 * TypeScript with extensionless relative imports, which Node's ESM resolver cannot follow).
 *
 * DATABASE_URL is required and unguessed, exactly as digest-cron.ts's: `openDriver` falls back to a
 * local pglite directory without it, which would mean a "run" that touches nothing anyone can read.
 * Never point it at production from this task.
 */
import { openDriver } from '../packages/db/src/driver';
import { backfillWorkspaceErrors } from '../packages/db/src/error-backfill';
import { requeueFileLoads } from '../packages/db/src/error-file-requeue';
import { applyJudgedGrades, undoJudgedGrades } from '../packages/db/src/error-judged-backfill';
import { joinDuplicates } from '../packages/db/src/error-join';

function flag(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
}

if (!process.env.DATABASE_URL) {
  console.error('errors-backfill: DATABASE_URL is required (service-role Postgres connection)');
  process.exit(1);
}

const apply = flag('apply');
// CVL-620: only the file-check requeue (error-file-requeue.ts), batched; applied only off-peak.
const files = flag('files');
// CVL-779 item 2: only the labels our team's earlier grades set (error-judged-backfill.ts); applied only off-peak.
const judged = flag('judged');
const hour = new Date().getUTCHours();
if ((files || judged) && apply && (hour < 2 || hour >= 4)) {
  console.error(`errors-backfill: --${files ? 'files' : 'judged'} --apply runs only 02:00–04:00 UTC (off-peak)`);
  process.exit(1);
}

const driver = await openDriver();
try {
  const workspaces = await driver.query<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at');
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', step: files ? 'files' : judged ? 'judged' : 'all', workspaces: workspaces.length }));

  let failed = 0;
  for (const { id } of workspaces) {
    try {
      if (files) {
        console.log(JSON.stringify(await requeueFileLoads(driver, id, new Date().toISOString(), apply)));
        continue;
      }
      if (judged) {
        const out = flag('undo') ? await undoJudgedGrades(driver, id, apply) : await applyJudgedGrades(driver, id, apply);
        console.log(JSON.stringify({ workspace_id: id, ...out }));
        continue;
      }
      const outcome = await backfillWorkspaceErrors(driver, id, apply);
      console.log(JSON.stringify(outcome));
      // CVL-388 S20-3: the reports of one problem it already holds, joined (error-join.ts); new ones join at ingest.
      if (apply) console.log(JSON.stringify({ workspace_id: id, ...(await joinDuplicates(driver, id, new Date().toISOString())) }));
    } catch (err) {
      failed++;
      console.error(`errors-backfill: workspace ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failed > 0) {
    console.error(`errors-backfill: ${failed} of ${workspaces.length} workspace(s) failed`);
    process.exitCode = 1;
  }
} finally {
  await driver.close();
}
