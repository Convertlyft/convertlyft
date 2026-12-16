/**
 * Review of #2192 (CVL-779 item 1): the one-command undo of the sweep's network-load joins (error-join.ts
 * undoNetworkJoins). Every join the sweep made that still stands is unmerged, by the system; the owner's own joins are
 * left alone, and an undone load never joins again. Turn the switch off first (runtime flag errors_join_network_loads),
 * so the sweep makes no new join meanwhile.
 *
 *   npx vite-node scripts/errors-unjoin-network.ts           dry run (default): per workspace, the sweep joins standing
 *   npx vite-node scripts/errors-unjoin-network.ts --apply   undoes them — a PROD WRITE, run only with the owner's OK
 *
 * DATABASE_URL is required (service-role Postgres connection), as scripts/errors-backfill.ts.
 */
import { openDriver } from '../packages/db/src/driver';
import { undoNetworkJoins } from '../packages/db/src/error-join';

if (!process.env.DATABASE_URL) {
  console.error('errors-unjoin-network: DATABASE_URL is required (service-role Postgres connection)');
  process.exit(1);
}
const apply = process.argv.slice(2).includes('--apply');
const driver = await openDriver();
try {
  const workspaces = await driver.query<{ id: string }>('SELECT id FROM workspaces ORDER BY created_at');
  console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', workspaces: workspaces.length }));
  let total = 0;
  for (const { id } of workspaces) {
    const out = await undoNetworkJoins(driver, id, new Date().toISOString(), apply);
    total += apply ? out.undone : out.sweep_joins;
    if (out.sweep_joins > 0) console.log(JSON.stringify({ workspace_id: id, ...out }));
  }
  console.log(JSON.stringify({ [apply ? 'undone' : 'would_undo']: total }));
} finally {
  await driver.close();
}
