import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/**
 * The config `vite-node` reads — which is how every script in scripts/ runs
 * (digest-cron, contract-canary, heatmap-capture, operator-worker).
 *
 * IT EXISTS FOR ONE ALIAS, AND THAT ALIAS WAS A LIVE BUG. `server-only` is
 * a marker package: Next resolves it to an empty module on the server and
 * to a throwing one everywhere else. Under vite-node it resolved to the
 * throwing one, so ANY script importing from apps/web/lib died on the first
 * import with "This module cannot be imported from a Client Component
 * module" — before a single line of its own code ran.
 *
 * vitest.config.ts already carried this alias, which is exactly why the
 * failure was invisible: the whole suite passed while `npm run canary` —
 * CVL-87's vendor-drift alarm, the thing meant to page us within a day of
 * an endpoint moving — could not start at all. A test-only alias made a
 * production entry point untestable by the tests that would have caught it.
 *
 * Keeping the two configs' aliases identical is the point. If you add
 * another marker package to vitest.config.ts, add it here too, or you will
 * ship the same shape of bug again.
 */
export default defineConfig({
  resolve: {
    alias: {
      'server-only': fileURLToPath(new URL('./scripts/stubs/server-only.mjs', import.meta.url)),
    },
  },
});
