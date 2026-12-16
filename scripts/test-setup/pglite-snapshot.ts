import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Cleanup plan 0.2: migrate ONE database per run instead of one per openDriver({ memory: true }).
 *
 * The key hashes every migration file plus the two source files that decide what a migrated
 * database is (the auth shim in driver.ts, the runner in migrate.ts) and the pglite version,
 * so a stale schema cannot be restored: any change misses the cache and rebuilds. Rebuilding
 * costs one boot (~5 s); the old files are left for `node_modules` cleanup to take.
 *
 * CVL_PGLITE_FULL_REPLAY=1 skips the snapshot entirely — the nightly / migration-review run.
 */
const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const migrationsDir = join(root, 'supabase/migrations');

export function snapshotKey(migrations = migrationsDir): string {
  // The UTC day too: 18 migrations seed rows with now()/current_date, and a dump from last week
  // would hand a test last week's clock. CI rebuilds every run anyway (npm ci empties node_modules).
  const hash = createHash('sha256').update(new Date().toISOString().slice(0, 10));
  // NUL after every name and every body, so no two different file sets hash the same stream.
  for (const file of ['packages/db/src/driver.ts', 'packages/db/src/migrate.ts', 'node_modules/@electric-sql/pglite/package.json']) {
    hash.update(file).update('\0').update(readFileSync(join(root, file))).update('\0');
  }
  // The same file set, in the same order, that loadMigrationFiles() replays.
  for (const name of readdirSync(migrations).filter((f) => f.endsWith('.sql')).sort()) {
    hash.update(name).update('\0').update(readFileSync(join(migrations, name))).update('\0');
  }
  return hash.digest('hex').slice(0, 20);
}

async function writeSnapshot(file: string): Promise<void> {
  const { dumpMigratedSnapshot } = await import('../../packages/db/src/driver');
  const dump = await dumpMigratedSnapshot(migrationsDir); // the directory the key hashed
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, Buffer.from(await dump.arrayBuffer()));
  renameSync(tmp, file); // atomic: a concurrent run never reads half a file
}

/**
 * CVL-462 row 21c (NV-10): self-hosted runners keep $HOME and PR code runs as the same user, so a PR can leave a tar
 * under the shared cache's key name for a master run to restore; a hash beside it would be just as writable. Only a
 * pull_request run (the principal that can write it anyway) reads the shared cache on CI. Every other event, and a
 * job with no event, builds its own under RUNNER_TEMP, so a new trigger is safe by default: ~4 s, plus every
 * pre-migration dump beside it (~+20 s on 24 beforeMigrations files; Orch accepted the cost, 10 Nov). Never
 * pull_request_target: the privileged run (base context, secrets, a write token). A run outside Actions has no CI
 * trust boundary and is never the gate, so it keeps the cache (Orch, 10 Nov).
 */
export const readsSharedCache = (event = process.env.GITHUB_EVENT_NAME, actions = process.env.GITHUB_ACTIONS): boolean =>
  !actions || event === 'pull_request';

export default async function setup(): Promise<void | (() => void)> {
  if (process.env.CVL_PGLITE_FULL_REPLAY === '1') {
    delete process.env.CVL_PGLITE_SNAPSHOT;
    return;
  }
  if (!readsSharedCache()) {
    const own = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'cvl-pglite-'));
    const file = join(own, `${snapshotKey()}.tar`);
    await writeSnapshot(file);
    process.env.CVL_PGLITE_SNAPSHOT = file;
    return () => rmSync(own, { recursive: true, force: true }); // the pre-migration dumps beside it go too
  }
  // CVL_PGLITE_CACHE (CI): a directory that outlives the job. actions/checkout cleans the workspace (git clean
  // -ffdx), so a cache under node_modules was rebuilt on every run, and so was every pre-migration snapshot
  // driver.ts keeps beside it. Files older than three days go: the key changes daily.
  const dir = process.env.CVL_PGLITE_CACHE || join(root, 'node_modules/.cache/cvl-pglite');
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > 3 * 86_400_000) rmSync(path, { force: true });
    } catch {
      // another runner pruned it first
    }
  }
  const file = join(dir, `${snapshotKey()}.tar`);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    await writeSnapshot(file);
  }
  process.env.CVL_PGLITE_SNAPSHOT = file;
}
