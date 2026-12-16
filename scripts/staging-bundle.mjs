// CVL-480 item 2: the staging deploy's apps/web code, BUNDLED from what staging actually imports.
//
// It used to be a hand-kept list of ~180 file names in build-staging.mjs (`webDelegates`), copied one by one, plus a
// dozen hand-copied src/ files beside it. A name nobody added was a module-not-found on the first request — every
// stats route 500 at once (twice before the list's own test, and the 2026-10-17 /seo/* outage after it). 72% of the
// build script's commits only added a name.
//
// Now the entry points are read off staging's own imports of `vendor/web/<file>`, and esbuild takes everything they
// import, as it already does for packages/db, connect-server and the archived routes. A module the code imports is in
// the deploy by construction; a missing one fails the BUILD.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** Written by build-staging itself into vendor/web (from the Vite manifest), never bundled from apps/web. */
export const GENERATED_WEB = ['report-assets.mjs', 'admin-assets.mjs', 'seo-audit-page.mjs'];

// The build's own output and the tests, at staging's TOP level only: staging/api/public holds real functions.
const SKIP_DIRS = ['vendor', 'tests', 'public', 'node_modules', '.vercel'];
const IMPORT = /vendor\/web\/([A-Za-z0-9_./-]+\.m?js)/g;

/** Every apps/web module a staging function or the middleware imports (static or dynamic), generated ones aside. */
export function webEntries(stagingDir) {
  const found = new Set();
  const skip = new Set(SKIP_DIRS.map((d) => path.join(stagingDir, d)));
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) {
        if (!skip.has(full)) walk(full);
      } else if (/\.m?js$/.test(name)) {
        for (const m of readFileSync(full, 'utf8').matchAll(IMPORT)) found.add(m[1]);
      }
    }
  };
  walk(stagingDir);
  return [...found].filter((f) => !GENERATED_WEB.includes(f)).sort();
}

/** The externals of the web bundle: the generated files sit beside its output and are imported by relative path. */
export const WEB_EXTERNAL = GENERATED_WEB.map((f) => `./${f}`);


/**
 * THE CJS SHIM, AND WHY AN ESM BUNDLE NEEDS ONE.
 *
 * These bundles are ESM (`format: 'esm'`, emitted as `.mjs`), and in an ES
 * module `require`, `__filename` and `__dirname` do not exist. esbuild knows
 * that: when it inlines a CommonJS package it emits a `__require` shim whose
 * whole body is `throw Error('Dynamic require of "' + x + '" is not supported')`
 * unless a `require` happens to be in scope. Nothing in the bundle puts one
 * there, so the throw is unconditional.
 *
 * MEASURED ON STAGING, 2026-08-25 — the fault this exists to end. Every single
 * `/connect/*` route answered `500 FUNCTION_INVOCATION_FAILED`, and the runtime
 * log said:
 *
 *   Error: Dynamic require of "fs" is not supported
 *     at getNodeSystem (file:///var/task/vendor/connect/server.mjs:8579:23)
 *     at node_modules/typescript/lib/typescript.js (…/server.mjs:209581:7)
 *
 * `apps/connect-server/lib/reports/repo-scan.ts` does `import ts from
 * 'typescript'`, and it is reachable from `server.ts` by a static chain
 * (`server.ts` -> `lib/github-ops.ts` -> `lib/reports/repo-scan-run.ts` ->
 * `repo-scan-loop.ts` -> `repo-scan.ts`). So the ENTIRE TypeScript compiler is
 * inlined — it is ~10MB of this 10.2MB bundle — and it calls `require("fs")`
 * and reads `__filename` while it is still initialising. The throw therefore
 * happened on FIRST IMPORT of the delegate, before any route was consulted.
 *
 * WHAT IT COST, AND WHY NOBODY SAW IT. The wrapper's own module loads fine, and
 * its session gate runs BEFORE the delegate is imported — so an unauthenticated
 * probe got a truthful `401` from every connect path and looked healthy. Only a
 * request carrying a real session reached the import and the 500. Ask was
 * simply the page the owner happened to open; the Connections page, the board,
 * alerts, funnels, insights and the heatmap request were all equally dead.
 *
 * A SHIM RATHER THAN `external: ['typescript']`. Marking it external would need
 * `typescript` added to `staging/package.json` as a deployed runtime dependency;
 * this costs nothing at install time and fixes the whole CLASS — the next
 * CommonJS package that arrives through somebody's import graph works instead of
 * taking the surface down on first import. Guarded by
 * `scripts/tests/staging-bundle-loads.test.ts`, which imports the real bundle.
 * (Moved here from build-staging.mjs with the other shared options, CVL-480 item 2.)
 */
export const CJS_SHIM = [
  "import { createRequire as __cvlRequire } from 'node:module';",
  "import { fileURLToPath as __cvlFromUrl } from 'node:url';",
  "import { dirname as __cvlDirname } from 'node:path';",
  'var require = __cvlRequire(import.meta.url);',
  'var __filename = __cvlFromUrl(import.meta.url);',
  'var __dirname = __cvlDirname(__filename);',
].join('\n');

/** Modules a bundle swaps for a stub (a Next-only guard that throws outside Next). */
export const stubs = (repo) => ({ 'server-only': path.join(repo, 'scripts', 'stubs', 'server-only.mjs') });

/**
 * The esbuild options EVERY staging bundle shares: build-staging's bundle() spreads them, and so does the web bundle's
 * CI proof (scripts/tests/staging-web-bundle.test.ts), so the test loads what the deploy ships.
 */
export function bundleOptions({ repo, changelog, external = [], splitting = false }) {
  return {
    bundle: true, format: 'esm', platform: 'node',
    // CVL-602 R2: the free scan's page function renders the room's JSX (free-scan-page.mjs), without React in scope.
    jsx: 'automatic',
    external: ['pg', ...external], alias: stubs(repo),
    outExtension: { '.js': '.mjs' },
    banner: { js: CJS_SHIM },
    // A bundle carries no files: the API changelog rides in as a constant (.archive/web/lib/api-version.ts).
    define: { __CVL_CHANGELOG__: JSON.stringify(changelog) },
    splitting, logLevel: 'warning',
  };
}
