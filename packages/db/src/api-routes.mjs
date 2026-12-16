// Every API function in staging/api, as the route name Vercel's request logs use (CVL-372 S3).
// scripts/build-staging.mjs writes the list to staging/vendor/db/api-routes.json for the deploy
// (a function cannot list the other functions' files); the repo and the tests walk the tree.
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** @param {string} apiDir absolute path of staging/api @returns {string[]} sorted routes */
export function listApiRoutes(apiDir) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) {
        if (name !== '_lib') walk(full);
      } else if (name.endsWith('.mjs') && !name.startsWith('_')) {
        out.push(`/api/${relative(apiDir, full).split('\\').join('/').replace(/\.mjs$/, '')}`);
      }
    }
  };
  walk(apiDir);
  return out.sort();
}
