/**
 * CVL-452 S4 — RECORD WHAT EACH TEST FILE READS FROM THE REPOSITORY. A root vitest `setupFiles` entry.
 *
 * Tests read migrations, the glossary, fixtures, site files and served roots through `fs`, not through imports, so
 * `vitest --changed` cannot see that a site-only diff breaks them (#1423, #1459, #1464 on 2026-10-22). Four panes
 * named ~40 such paths by hand, each knowing only their own lane. So the reads are recorded instead: while
 * CVL_FS_READS_DIR is set, `fs` and `fs/promises` are wrapped and each repo-relative path a test file touches is
 * written to `<dir>/<hash>.json` as `{ file, reads }` when the file finishes. scripts/ci/fs-reads.mjs builds
 * tests/fs-reads.json from those records and checks a PR's records against it.
 *
 * Unset (every local run), nothing is wrapped. Reads made at import time count: they happen after this file runs.
 *
 * A child process counts by its arguments: a repo file it is handed (the script it runs) is recorded.
 *
 * ponytail: the reading process only. A child's OWN reads are not recorded (its script is); and a path that does not
 * exist (existsSync answering false) is not recorded.
 */
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll } from 'vitest';

const OUT = process.env.CVL_FS_READS_DIR;
// Not `new URL('../../', import.meta.url)`: vite rewrites that form to a served http: URL in DOM-environment files.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SINK = Symbol.for('cvl.fsReads');
type Sink = { reads: Set<string> };
const g = globalThis as typeof globalThis & { [SINK]?: Sink };

/** What a read of the migrated pglite snapshot really depends on: the inputs scripts/test-setup/pglite-snapshot.ts
 *  hashes into its key (the pglite version is the lockfile's). globalSetup migrates in the MAIN process, so a DB
 *  test's worker only ever reads the snapshot, outside the repo, and would otherwise record nothing of it. */
const SNAPSHOT_INPUTS = ['supabase/migrations/', 'packages/db/src/driver.ts', 'packages/db/src/migrate.ts'];
const SNAPSHOTS = process.env.CVL_PGLITE_SNAPSHOT ? dirname(resolve(process.env.CVL_PGLITE_SNAPSHOT)) : null;

/** The repo paths one fs call reads (`dir`: a directory listing, recorded as `path/`). */
function readsOf(p: unknown, dir: boolean): string[] {
  const s = typeof p === 'string' ? p : p instanceof URL ? (p.protocol === 'file:' ? fileURLToPath(p) : null) : Buffer.isBuffer(p) ? p.toString() : null;
  if (!s) return [];
  if (SNAPSHOTS && resolve(s).startsWith(SNAPSHOTS + sep)) return SNAPSHOT_INPUTS;
  const path = repoPath(s);
  return path === null ? [] : [dir ? `${path}/` : path];
}

/** Repo-relative, forward slashes; null outside the repo, inside node_modules or .git, or not a path at all. */
function repoPath(p: unknown): string | null {
  const s = typeof p === 'string' ? p : p instanceof URL ? (p.protocol === 'file:' ? fileURLToPath(p) : null) : Buffer.isBuffer(p) ? p.toString() : null;
  if (!s) return null;
  const rel = relative(ROOT, resolve(s));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  const path = rel.split(sep).join('/');
  return /(^|\/)(node_modules|\.git)(\/|$)/.test(path) ? null : path;
}

if (OUT) {
  // Once per process: a worker reused across files keeps one wrapper and swaps the sink.
  if (!(SINK in fs)) {
    Object.defineProperty(fs, SINK, { value: true });
    const statOriginal = fs.statSync; // before the wrappers: checking an argument is not a read of it
    const wrap = (obj: Record<string, unknown>, names: string[], dir: boolean) => {
      for (const name of names) {
        const original = obj[name] as (...a: unknown[]) => unknown;
        obj[name] = function (this: unknown, p: unknown, ...rest: unknown[]) {
          for (const read of readsOf(p, dir)) g[SINK]?.reads.add(read);
          return original.call(this, p, ...rest);
        };
      }
    };
    const files = fs as unknown as Record<string, unknown>;
    const promises = fs.promises as unknown as Record<string, unknown>;
    wrap(files, ['readFileSync', 'statSync', 'existsSync', 'readFile', 'stat'], false);
    wrap(files, ['readdirSync', 'readdir'], true);
    wrap(promises, ['readFile', 'stat'], false);
    wrap(promises, ['readdir'], true);
    // A test that RUNS a repo script (`node scripts/verify-deploy.mjs …`) depends on it without importing or reading
    // it: every argument of a child process that names an existing repo FILE is recorded (the child's own reads are
    // not). exec/execSync take one command string, split on spaces.
    const isFile = (p: string) => { try { return statOriginal(p).isFile(); } catch { return false; } };
    const spawned = (args: unknown[]) => {
      const words = args.flatMap((a) => (typeof a === 'string' ? a.split(/\s+/) : Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []));
      // `git ls-files` lists the tree: the test depends on every file there, including the next one a PR adds, so it
      // is recorded as `./` (the repository), or as each `-- <path>` it was limited to (`apps/web/src/`), not as the
      // thousands of files it then reads.
      // `git grep` reads the tree the same way (service-registry greps the code for API hosts).
      if (/(^|[\\/])git(\.exe)?$/.test(words[0] ?? '') && (words.includes('ls-files') || words.includes('grep'))) {
        const specs = words.includes('--') ? words.slice(words.indexOf('--') + 1) : [];
        // only pathspecs that are real paths; a glob (`'*.ts'`) or `:(exclude)` magic lists the whole tree: `./`
        const exists = (p: string) => { try { statOriginal(join(ROOT, p)); return true; } catch { return false; } };
        const paths = specs.map((w) => repoPath(w)).filter((p): p is string => p !== null && exists(p));
        if (paths.length < specs.length) paths.length = 0;
        for (const read of paths.length ? paths.map((p) => (isFile(join(ROOT, p)) ? p : `${p}/`)) : ['./']) g[SINK]?.reads.add(read);
      }
      for (const w of words) {
        const path = w ? repoPath(w) : null;
        if (path !== null && isFile(join(ROOT, path))) g[SINK]?.reads.add(path);
      }
    };
    const processes = childProcess as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
      const original = processes[name]!;
      processes[name] = function (this: unknown, ...args: unknown[]) {
        spawned(args.slice(0, 2));
        return original.apply(this, args);
      };
      // execFile/exec carry util.promisify.custom (it resolves { stdout, stderr }); a bare wrapper would lose it and
      // `promisify(execFile)` would resolve a string.
      const custom = (original as unknown as Record<symbol, ((...a: unknown[]) => unknown) | undefined>)[promisify.custom];
      if (custom) {
        Object.defineProperty(processes[name], promisify.custom, {
          value: function (this: unknown, ...args: unknown[]) {
            spawned(args.slice(0, 2));
            return custom.apply(this, args);
          },
        });
      }
    }
    syncBuiltinESMExports(); // `import { readFileSync } from 'node:fs'` (and child_process) see the wrappers too
  }
  const started = performance.now(); // the file's duration, for the shard balancer (CVL-452 S6)
  const sink: Sink = { reads: new Set() };
  g[SINK] = sink;
  let file = '';
  beforeAll(({}, suite) => {
    file = (suite as { file?: { filepath?: string } }).file?.filepath ?? '';
  });
  afterAll(() => {
    g[SINK] = undefined; // nothing the writes below do is a read
    const rel = repoPath(file);
    if (!rel) return;
    const exists = fs.existsSync;
    const reads = [...sink.reads].filter((p) => p !== rel && exists(join(ROOT, p))).sort();
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(join(OUT, `${createHash('sha1').update(rel).digest('hex').slice(0, 16)}.json`), JSON.stringify({ file: rel, reads, ms: Math.round(performance.now() - started) }));
  });
}
