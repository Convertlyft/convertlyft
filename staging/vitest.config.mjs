import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * staging/ is NOT a root workspace and the root vitest.config.ts include
 * list does not reach it (deliberate — the 713-test root suite must not
 * change shape). Run this suite with:
 *   npx vitest run --config staging/vitest.config.mjs   (from repo root)
 */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  test: {
    environment: 'node',
    include: ['tests/**/*.test.mjs'],
    // CVL-388 (2026-10-21): like the root config, migrate ONE pglite database per run and cap the forks at two.
    // Without them every file migrated its own database at once and 19 of 61 setup hooks passed 120 s
    // (run 39549776176); openDriver({ memory: true }) restores the snapshot this setup names.
    globalSetup: ['../scripts/test-setup/pglite-snapshot.ts'],
    pool: 'forks',
    maxWorkers: 2,
    // The same ceilings as the root config: four suites here (heatmap, replay,
    // scan-email and, since S35, scan-wall) each migrate a pglite database in
    // beforeAll, and in parallel that outruns the 10 s default.
    testTimeout: 60000,
    // CVL-388 (2026-10-20): the setup alone (openBench migrating a pglite database per file) ran past 60 s in 6 files
    // at once on a loaded shared-vCPU ARM runner (cvl-arm-6, run 39489041764), the diff unrelated. Setup only gets
    // the longer ceiling; a test itself still fails at 60 s.
    hookTimeout: 120000,
  },
});
