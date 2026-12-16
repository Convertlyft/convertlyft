/**
 * Admin module A10 — the GDPR erase / export CLI (decisions doc §6.4, R24).
 * Super_admin only, dry run by default, every run in admin_audit, no UI.
 * `npm run --silent gdpr -- --help` for the whole contract.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with
 * extensionless relative imports, which Node's ESM resolver cannot follow.
 */
import { writeFile } from 'node:fs/promises';
import { openDriver } from '../packages/db/src/driver';
import { GDPR_HELP, parseGdprArgs } from '../packages/db/src/gdpr-cli-args';
import { eraseSystems } from './erase-systems';
import { runGdpr } from '../packages/db/src/gdpr-run';
import { openRecPackLock } from '../packages/db/src/rec-pack';

const args = parseGdprArgs(process.argv.slice(2));
if (!args.ok) {
  console.error(`gdpr: ${args.error}\n\n${GDPR_HELP}`);
  process.exit(2);
}
if (args.help) {
  console.log(GDPR_HELP);
  process.exit(0);
}
if (!process.env.DATABASE_URL) {
  console.error('gdpr: DATABASE_URL is not set (this tool never falls back to a local database)');
  process.exit(2);
}

// The spider client is plain .mjs with no declarations; the one function used is typed here.
const driver = await openDriver();
// CVL-499 S1c: the erase's one cleanup try re-lists replays under the rec1 packer lock, on a connection of its own.
const packer = openRecPackLock(process.env.DATABASE_URL, 'gdpr');
let exitCode = 2;
try {
  const result = await runGdpr(driver, {
    mode: args.mode,
    target: args.target,
    actorId: args.actorId,
    reason: args.reason,
    systems: await eraseSystems(process.env),
    packerLock: packer.lock,
    log: (line) => console.log(line),
    writeExport: args.out
      ? async (bundle) => writeFile(args.out!, JSON.stringify(bundle, null, 2), { encoding: 'utf8', flag: 'wx' })
      : undefined,
  });
  if (result.auditId) console.log(`admin_audit: ${result.auditId}`);
  exitCode = result.exitCode;
} finally {
  await packer.close();
  await driver.close();
}
process.exit(exitCode);
