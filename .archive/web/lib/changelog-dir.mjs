// The API changelog directory reader, plain JS so scripts/build-staging.mjs can inline it into the bundles
// (api-version.ts says why). api-version.ts re-exports both.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Orders "YYYY-MM-DD" and "YYYY-MM-DD.N" versions: by date, then N as a number (a bare date is N = 0). */
export function compareVersions(a, b) {
  const [da = '', na = '0'] = a.split('.');
  const [db = '', nb = '0'] = b.split('.');
  return da === db ? Number(na) - Number(nb) : da < db ? -1 : 1;
}

/**
 * Reads `dir` as the changelog, newest first, each entry with exactly the served keys (`note` is dropped).
 * Throws on an empty dir or a file whose name is not its version.
 * @param {string} [dir]
 * @returns {{ version: string; fingerprint: string; changes: string[] }[]}
 */
export function readChangelogDir(dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'changelog')) {
  const names = readdirSync(dir).filter((n) => n.endsWith('.json'));
  if (names.length === 0) throw new Error(`api-version: no changelog entries in ${dir}`);
  return names
    .map((name) => {
      const e = JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
      if (`${e.version}.json` !== name) throw new Error(`api-version: ${name} holds version ${e.version}`);
      return { version: e.version, fingerprint: e.fingerprint, changes: e.changes };
    })
    .sort((a, b) => compareVersions(b.version, a.version));
}
