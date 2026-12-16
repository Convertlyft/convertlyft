#!/usr/bin/env node
/**
 * R2-Q4 DRIFT CHECK (master plan 2026-10-13, "How the programme runs").
 *
 * Re-runs the evidence checks the hardening programme's rows were written
 * against (dead-code proof, route counts, fork diffs, bundle sizes, round
 * trips, migration numbering) on the current checkout and compares each with
 * scripts/drift-baseline.json. Run it at the start of every lane and every
 * slice: if a fact your row cites moved, update the row and stop before
 * editing.
 *
 *   node scripts/drift-check.mjs                 every fast check
 *   node scripts/drift-check.mjs --slice B4      checks tagged B4, plus the always-on ones
 *   node scripts/drift-check.mjs --slow          also the slow ones (ingest round trips, bundle)
 *   node scripts/drift-check.mjs --with-prs      also list migration numbers open PRs claim (gh, network)
 *   node scripts/drift-check.mjs --json          machine-readable rows
 *   node scripts/drift-check.mjs --update [ids]  rewrite the baseline for those ids (default: all that ran)
 *
 * Exit 0 = no drift, 1 = drift (a table names the slices affected), 2 = a
 * check errored. A SKIP (no build output, slow without --slow) is never drift.
 * The bundle check reads apps/web/dist/.vite/manifest.json, so build first
 * (`npm run build --workspace @convertlyft/web`) or it SKIPs.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE = path.join(REPO, 'scripts', 'drift-baseline.json');

// ---------------------------------------------------------------- the engine

class Skip {
  constructor(reason) {
    this.reason = reason;
  }
}

/** A check returns this when it cannot measure here; it is reported, never drift. */
export function skip(reason) {
  return new Skip(reason);
}

/** JSON with object keys sorted at every depth: the form values are compared and stored in. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export async function runCheck(check, ctx) {
  try {
    const value = await check.run(ctx);
    if (value instanceof Skip) return { status: 'skip', reason: value.reason };
    return { status: 'value', value: canonical(value) };
  } catch (error) {
    return { status: 'error', error: error?.message ?? String(error) };
  }
}

function parseArgs(argv) {
  const opts = { slice: null, slow: false, json: false, update: null, withPrs: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--slice') opts.slice = argv[(i += 1)];
    else if (a === '--slow') opts.slow = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--with-prs') opts.withPrs = true;
    else if (a === '--update') {
      opts.update = [];
      while (argv[i + 1] && !argv[i + 1].startsWith('--')) opts.update.push(argv[(i += 1)]);
    } else throw new Error(`drift-check: unknown argument ${a}`);
  }
  return opts;
}

function readBaseline(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}

/** One entry per line, ids sorted, so two slices recording different ids rarely conflict. */
export function serializeBaseline(baseline) {
  const ids = Object.keys(baseline).sort();
  const lines = ids.map((id, i) => {
    const e = baseline[id];
    const entry = { value: canonical(e.value), slices: e.slices, evidence: e.evidence, recorded: e.recorded };
    return `  ${JSON.stringify(id)}: ${JSON.stringify(entry)}${i < ids.length - 1 ? ',' : ''}`;
  });
  return `{\n${lines.join('\n')}\n}\n`;
}

function shortJson(v, max = 100) {
  const s = v === undefined ? '(none)' : JSON.stringify(v);
  return s.length > max ? `${s.slice(0, max - 3)}...` : s;
}

/** The fields that moved: per top-level key for objects, the whole value otherwise. */
function changes(before, now) {
  const plain = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!plain(before) || !plain(now)) return [{ field: '', baseline: before, now }];
  const keys = [...new Set([...Object.keys(before), ...Object.keys(now)])].sort();
  return keys.filter((k) => !same(before[k], now[k])).map((k) => ({ field: k, baseline: before[k], now: now[k] }));
}

/**
 * The CLI, as a function so it can be tested with fake checks. Returns the
 * exit code; `log` receives every output line.
 */
export async function main(argv, { checks = CHECKS, baselinePath = BASELINE, log = console.log, recorded, root = REPO } = {}) {
  const opts = parseArgs(argv);
  const baseline = readBaseline(baselinePath);
  const ctx = { root, withPrs: opts.withPrs, memo: new Map() };
  const rows = [];
  for (const check of checks) {
    if (opts.slice && !check.always && !check.slices.includes(opts.slice)) continue;
    const row = { id: check.id, slices: check.slices, evidence: check.evidence };
    if (check.slow && !opts.slow) {
      rows.push({ ...row, status: 'skip', reason: 'slow check; pass --slow' });
      continue;
    }
    const result = await runCheck(check, ctx);
    if (result.status === 'skip') rows.push({ ...row, status: 'skip', reason: result.reason });
    else if (result.status === 'error') rows.push({ ...row, status: 'error', reason: result.error });
    else if (check.report) rows.push({ ...row, status: 'report', now: result.value });
    else {
      const before = baseline[check.id]?.value;
      rows.push({ ...row, status: before !== undefined && same(before, result.value) ? 'ok' : 'drift', baseline: before, now: result.value });
    }
  }

  if (opts.update) {
    const stamp = recorded ?? recordedStamp(root);
    const next = { ...baseline };
    for (const r of rows) {
      if (!('now' in r) || r.status === 'report') continue;
      if (opts.update.length > 0 && !opts.update.includes(r.id)) continue;
      next[r.id] = { value: r.now, slices: r.slices, evidence: r.evidence, recorded: stamp };
      r.status = 'ok';
      r.baseline = r.now;
    }
    for (const id of opts.update) {
      if (!rows.some((r) => r.id === id && 'now' in r)) log(`drift-check: --update ${id}: that check did not run here, baseline left as it was`);
    }
    writeFileSync(baselinePath, serializeBaseline(next));
  }

  const code = rows.some((r) => r.status === 'error') ? 2 : rows.some((r) => r.status === 'drift') ? 1 : 0;
  if (opts.json) {
    log(JSON.stringify({ exit: code, rows }, null, 2));
    return code;
  }
  for (const r of rows) {
    if (r.status === 'ok') log(`  ok      ${r.id}`);
    else if (r.status === 'skip') log(`  SKIP    ${r.id} — ${r.reason}`);
    else if (r.status === 'error') log(`  ERROR   ${r.id} — ${r.reason}`);
    else if (r.status === 'report') log(`  REPORT  ${r.id} ${JSON.stringify(r.now)}`);
    else log(`  DRIFT   ${r.id} [${r.slices.join(', ')}]`);
  }
  const drifted = rows.filter((r) => r.status === 'drift');
  if (drifted.length > 0) {
    log('');
    log('DRIFT — the rows these slices were written against no longer match master:');
    log('  id | slices | field | baseline | now | evidence');
    for (const r of drifted) {
      for (const c of changes(r.baseline, r.now)) {
        log(`  ${r.id} | ${r.slices.join(',')} | ${c.field || '-'} | ${shortJson(c.baseline)} | ${shortJson(c.now)} | ${r.evidence}`);
      }
    }
    log('');
    log('Update the slice row from the "now" column and stop before editing; once the row is right, record the fact with --update <id>.');
  }
  const count = (s) => rows.filter((r) => r.status === s).length;
  log(`drift-check: ${rows.length} checks — ${count('ok')} ok, ${count('drift')} drift, ${count('error')} error, ${count('skip')} skipped (exit ${code})`);
  return code;
}

function recordedStamp(root) {
  const sha = git(root, ['rev-parse', '--short=8', 'HEAD']).trim();
  return `${new Date().toISOString().slice(0, 10)} @ ${sha}`;
}

// ------------------------------------------------------------------ helpers

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** Tracked files under the given repo-relative paths (never node_modules or build output). */
function tracked(root, ...paths) {
  return git(root, ['ls-files', '-z', '--', ...paths]).split('\0').filter(Boolean);
}

const files = new Map();
/** A repo file's text, read once per process: several checks walk the same trees. */
function read(root, rel) {
  const full = path.join(root, rel);
  if (!files.has(full)) files.set(full, readFileSync(full, 'utf8'));
  return files.get(full);
}

/**
 * Source with whole-line comments dropped: `//`, `/*`, ` *` and SQL `--`
 * lines, plus `#` lines when `hash` is set (YAML, shell, ignore files).
 * Deliberately line-based: a block-comment regex would eat code after a glob
 * string such as 'src/**' + '/*.ts'. Trailing comments survive.
 */
export function codeLines(text, { hash = false } = {}) {
  return text.split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*|--)/.test(l) && !(hash && /^\s*#/.test(l)));
}
const codeOf = (text, opts) => codeLines(text, opts).join('\n');
const isScript = (f) => /\.[cm]?[jt]sx?$/.test(f);

const isTestFile = (f) => /(^|\/)(tests?|__tests__)\//.test(f) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(f);

function memo(ctx, key, fn) {
  if (!ctx.memo) ctx.memo = new Map();
  if (!ctx.memo.has(key)) ctx.memo.set(key, fn());
  return ctx.memo.get(key);
}

// ---------------------------------------------------------------- the checks

const MIGRATIONS = 'supabase/migrations';

function migrationNumbers(root) {
  return readdirSync(path.join(root, MIGRATIONS))
    .map((f) => /^(\d{4})_.*\.sql$/.exec(f)?.[1])
    .filter(Boolean);
}

const A1_SUITES = [
  '01-ingest-pageview', '04-duplicate-replay', '07-poll-fallback', '10-ingest-cors', '12-sessions',
  '24-session-utm-attribution', '25-first-touch-attribution', '28-ingest-defense',
  '113-attribution-inheritance', '411-ingest-kill-switch', '86-event-bus-transport',
].map((n) => `.archive/web/tests/${n}.test.ts`);

/**
 * The root vitest config's `include`, from the config itself rather than a
 * copy: bundled with esbuild (as vitest does) into node_modules/.cache so
 * its bare imports still resolve, then imported. Bundled, not transformed:
 * the config's own relative imports (CVL-452 S6's shard sequencer) would not
 * resolve from the cache folder; packages stay external imports.
 */
async function vitestInclude(root) {
  const require = createRequire(path.join(root, 'package.json'));
  const esbuild = require('esbuild');
  const { outputFiles } = esbuild.buildSync({
    entryPoints: [path.join(root, 'vitest.config.ts')], bundle: true, packages: 'external', platform: 'node', format: 'esm', write: false,
  });
  const code = outputFiles[0].text;
  const dir = path.join(root, 'node_modules', '.cache', 'drift-check');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `vitest.config.${process.pid}.${Date.now()}.mjs`);
  writeFileSync(file, code);
  try {
    const mod = await import(pathToFileURL(file).href);
    return mod.default.test.include;
  } finally {
    rmSync(file, { force: true });
  }
}

/** esbuild's closure of the ingest route, bundled as build-staging bundles archived routes. */
async function ingestClosure(ctx) {
  return memo(ctx, 'ingest-closure', async () => {
    const require = createRequire(path.join(ctx.root, 'package.json'));
    const esbuild = require('esbuild');
    const result = await esbuild.build({
      entryPoints: [path.join(ctx.root, '.archive/web/app/api/ingest/route.ts')],
      absWorkingDir: ctx.root,
      bundle: true,
      platform: 'node',
      format: 'esm',
      external: ['pg'],
      alias: { 'server-only': path.join(ctx.root, 'scripts', 'stubs', 'server-only.mjs') },
      minify: true,
      write: false,
      metafile: true,
      outdir: path.join(tmpdir(), 'drift-ingest'),
      logLevel: 'silent',
    });
    const inputs = Object.keys(result.metafile.inputs).map((f) => f.replace(/\\/g, '/'));
    return {
      repoFiles: inputs.filter((f) => !f.includes('node_modules/')),
      packageFiles: inputs.filter((f) => f.includes('node_modules/')).length,
      minifiedBytes: result.outputFiles.reduce((s, f) => s + f.contents.length, 0),
    };
  });
}

/** Brotli sizes of the signed-out entry and the signed-in set (entry + the lazy Dashboard). */
async function bundleSizes(root) {
  const manifestPath = path.join(root, 'apps', 'web', 'dist', '.vite', 'manifest.json');
  if (!existsSync(manifestPath)) return skip('no apps/web/dist/.vite/manifest.json; run `npm run build --workspace @convertlyft/web` first');
  const { brotliBytes, entryChunks } = await import(pathToFileURL(path.join(root, 'scripts', 'ci', 'bundle-budget.mjs')).href);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const dist = path.dirname(path.dirname(manifestPath));
  const dashboardKey = Object.keys(manifest).find((k) => /(^|\/)dashboard\/Dashboard\.jsx$/.test(k));
  if (!dashboardKey) throw new Error('the manifest has no dashboard/Dashboard.jsx chunk');
  const keyOf = new Map(Object.entries(manifest).map(([k, v]) => [v.file, k]));
  const signedOut = entryChunks(manifest).filter((f) => f.endsWith('.js'));
  const signedIn = [...new Set([...signedOut, ...entryChunks(manifest, dashboardKey)])].filter((f) => f.endsWith('.js'));
  const sizes = new Map(signedIn.map((f) => [f, brotliBytes(readFileSync(path.join(dist, f)))]));
  const sum = (files) => files.reduce((s, f) => s + sizes.get(f), 0);
  const largest = signedIn.reduce((a, b) => (sizes.get(b) > sizes.get(a) ? b : a));
  return {
    signedOutBrotli: sum(signedOut),
    signedInBrotli: sum(signedIn),
    signedInChunks: signedIn.length,
    // Named by manifest key, not hashed file name, so a rebuild alone is not drift.
    largestChunk: { source: keyOf.get(largest), brotli: sizes.get(largest) },
  };
}

function runIngestProbe(root) {
  const dir = mkdtempSync(path.join(tmpdir(), 'drift-probe-'));
  const out = path.join(dir, 'probe.json');
  try {
    const vitest = path.join(root, 'node_modules', 'vitest', 'vitest.mjs');
    const res = spawnSync(process.execPath, [vitest, 'run', '--config', 'scripts/tests/drift/probe.config.ts', 'scripts/tests/drift/ingest-round-trips.probe.ts'], {
      cwd: root,
      env: { ...process.env, DRIFT_PROBE_OUT: out },
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (res.status !== 0 || !existsSync(out)) {
      throw new Error(`ingest probe failed (exit ${res.status}): ${(res.stdout + res.stderr).split('\n').slice(-15).join(' | ')}`);
    }
    return JSON.parse(readFileSync(out, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function sha(root, rel) {
  return createHash('sha256').update(readFileSync(path.join(root, rel))).digest('hex');
}

/**
 * Files outside docs/ and Markdown that mention `needle` on a code line (not a
 * whole-line comment). The drift check's own files name every item it checks,
 * so they are never counted.
 */
const SELF = ['scripts/drift-check.mjs', 'scripts/drift-check.d.mts', 'scripts/drift-baseline.json', 'scripts/tests/drift*'];
function referencers(root, needle, { exclude = [] } = {}) {
  let hits = [];
  try {
    hits = git(root, ['grep', '-l', '-F', needle, '--', '.', ':!docs', ':!*.md', ...[...SELF, ...exclude].map((e) => `:!${e}`)]).split('\n').filter(Boolean);
  } catch (error) {
    if (error.status !== 1) throw error; // 1 = no match
  }
  return hits.filter((f) => codeOf(read(root, f), { hash: !isScript(f) }).includes(needle)).sort();
}

const VIEWS = ['rollup_daily_events', 'rollup_daily_stage_visitors', 'rollup_daily_paths'];

export const CHECKS = [
  {
    id: 'migrations',
    slices: ['all'],
    always: true,
    evidence: 'master plan Rules §7; coordinator brief (next free 0302-0304, 0308+)',
    run: ({ root }) => {
      const nums = migrationNumbers(root);
      const seen = new Set();
      const duplicates = [...new Set(nums.filter((n) => (seen.has(n) ? true : (seen.add(n), false))))].sort();
      const unique = [...seen].sort();
      return { highest: unique.at(-1), duplicates, numbersFrom0280: unique.filter((n) => n >= '0280') };
    },
  },
  {
    id: 'migrations-open-prs',
    slices: ['all'],
    always: true,
    report: true,
    evidence: 'gh pr list (live); numbers open PRs add under supabase/migrations',
    run: ({ root, withPrs }) => {
      if (!withPrs) return skip('network; pass --with-prs');
      const prs = JSON.parse(execFileSync('gh', ['pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,files'], { cwd: root, encoding: 'utf8' }));
      const onMaster = new Set(readdirSync(path.join(root, MIGRATIONS)));
      const masterNums = new Set(migrationNumbers(root));
      const claims = {};
      const byNumber = {};
      for (const pr of prs) {
        for (const f of pr.files ?? []) {
          const m = /^supabase\/migrations\/((\d{4})_[^/]*\.sql)$/.exec(f.path);
          if (!m || onMaster.has(m[1])) continue;
          (claims[`#${pr.number}`] ??= []).push(m[1]);
          (byNumber[m[2]] ??= []).push(pr.number);
        }
      }
      const collisions = Object.entries(byNumber)
        .filter(([n, list]) => list.length > 1 || masterNums.has(n))
        .map(([n, list]) => ({ number: n, prs: list, onMaster: masterNums.has(n) }));
      return { claims, collisions };
    },
  },
  {
    id: 'routes',
    slices: ['2.2', '2.3', '2.4', 'H6'],
    evidence: 'evidence/dead-code.md §3 (106 route files / 76 generated / 11 forwarded / 18 shadowed / 1 quarantined)',
    run: async ({ root }) => {
      const routes = await import(pathToFileURL(path.join(root, 'scripts', 'archive-routes.mjs')).href);
      const files = routes.archiveRouteFiles();
      const served = routes.archiveRoutes();
      const { generate, skipped } = routes.planGeneration(served, routes.nativeRouteFiles(routes.STAGING_API));
      return {
        archiveRouteFiles: files.length,
        served: served.length,
        generated: generate.length,
        claimedByNative: skipped.length,
        quarantined: routes.QUARANTINE,
      };
    },
  },
  {
    id: 'routes-built',
    slices: ['2.2', '2.3'],
    evidence: 'staging/api/_generated.json (written by scripts/build-staging.mjs)',
    run: ({ root }) => {
      const file = path.join(root, 'staging', 'api', '_generated.json');
      if (!existsSync(file)) return skip('no staging/api/_generated.json; run `node scripts/build-staging.mjs` first');
      const j = JSON.parse(readFileSync(file, 'utf8'));
      return { generated: j.generated?.length ?? 0, skippedAsNative: j.skippedAsNative?.length ?? 0 };
    },
  },
  {
    id: 'a1-ingest-suites',
    slices: ['A1', 'B3', 'B4', 'B5', '6.1'],
    evidence: 'SPEED-SCALE-BUILD A1; master plan 6.1',
    run: async ({ root }) => {
      const require = createRequire(path.join(root, 'package.json'));
      const picomatch = require('picomatch');
      const isIncluded = picomatch(await vitestInclude(root), { dot: true });
      const missing = A1_SUITES.filter((f) => !existsSync(path.join(root, f)));
      return {
        selected: A1_SUITES.filter((f) => isIncluded(f)),
        dark: A1_SUITES.filter((f) => !isIncluded(f)),
        missing,
      };
    },
  },
  {
    id: 'b3-notify-on-ingest',
    slices: ['B3'],
    evidence: 'evidence/scale.md §2a (+1 pg_notify per event, .archive/web/lib/event-bus.ts)',
    run: async (ctx) => {
      const { repoFiles } = await ingestClosure(ctx);
      const code = (f) => codeOf(read(ctx.root, f));
      return {
        pgNotifyFiles: repoFiles.filter((f) => /pg_notify\s*\(/.test(code(f))).sort(),
        publishEventCallers: repoFiles.filter((f) => /\bpublishEvent\s*\(/.test(code(f).replace(/export (async )?function publishEvent/g, ''))).sort(),
      };
    },
  },
  {
    id: 'ingest-closure',
    slices: ['3.1', 'B3'],
    evidence: 'evidence/architecture.md §2.6 (closure.mjs: 390 files, 1,277 KB minified)',
    run: async (ctx) => {
      const c = await ingestClosure(ctx);
      return { repoFiles: c.repoFiles.length, packageFiles: c.packageFiles, minifiedKB: Math.round(c.minifiedBytes / 1024) };
    },
  },
  {
    id: 'ingest-round-trips',
    slices: ['B4', 'B5', '6.3', '6.4'],
    slow: true,
    evidence: 'evidence/scale.md §2a (20-event batch 284 trips / 40 tx; bot path one SELECT per event)',
    run: ({ root }) => runIngestProbe(root),
  },
  {
    id: 'c-uselivejson',
    slices: ['C8', '7.1'],
    evidence: 'evidence/speed.md §2.2 (46 call sites in 30 files)',
    run: ({ root }) => {
      const files = tracked(root, 'apps/web/src').filter((f) => /\.[cm]?jsx?$|\.tsx?$/.test(f) && !isTestFile(f) && !f.endsWith('internals/useLiveJson.jsx'));
      let callSites = 0;
      let inFiles = 0;
      for (const f of files) {
        const n = (codeOf(read(root, f)).match(/\buseLiveJson\s*\(/g) ?? []).length;
        callSites += n;
        if (n > 0) inFiles += 1;
      }
      return { callSites, files: inFiles };
    },
  },
  {
    id: 'c-insights-readers',
    slices: ['C8', '7.1'],
    evidence: 'evidence/speed.md §2.2 (/insights?ws= read in 5 places); SPEED-SCALE-BUILD C8',
    run: ({ root }) =>
      tracked(root, 'apps/web/src')
        .filter((f) => !isTestFile(f) && /[`'"]\/insights\?/.test(codeOf(read(root, f))))
        .sort(),
  },
  {
    id: 'c-lazy-rooms',
    slices: ['C4', 'C5', '7.4', '7.5'],
    evidence: 'evidence/speed.md §2.2 (1 React.lazy / 1 import()), §2.4 (RoomSwitch: 25 rooms, 29 import lines)',
    run: ({ root }) => {
      let reactLazy = 0;
      let dynamicImport = 0;
      for (const f of tracked(root, 'apps/web/src')) {
        if (isTestFile(f) || !/\.[cm]?jsx?$|\.tsx?$/.test(f)) continue;
        const code = codeOf(read(root, f));
        reactLazy += (code.match(/\b(React\.)?lazy\s*\(/g) ?? []).length;
        dynamicImport += (code.match(/\bimport\s*\(/g) ?? []).length;
      }
      const rs = codeLines(read(root, 'apps/web/src/dashboard/components/RoomSwitch.jsx')).filter((l) => /^import\s/.test(l));
      return {
        reactLazy,
        dynamicImport,
        roomSwitchImportLines: rs.length,
        roomSwitchStaticRoomImports: rs.filter((l) => /from\s+['"]\.\.?\//.test(l)).length,
      };
    },
  },
  {
    id: 'c-bundle',
    slices: ['C4', 'C5', 'C7', '4.3', '7.4', '7.5'],
    slow: true,
    evidence: 'evidence/speed.md §2.6 (signed-in 843,566 B br; Dashboard chunk 477,082 B br)',
    run: ({ root }) => bundleSizes(root),
  },
  {
    id: 'd-matviews',
    slices: ['D2', 'D3', 'D4', '5.4'],
    evidence: 'SPEED-SCALE-BUILD D3 ("the 10 files that actually query the views"); supabase/migrations 0016, 0034',
    run: ({ root }) => {
      const sql = readdirSync(path.join(root, MIGRATIONS)).sort().map((f) => codeOf(read(root, `${MIGRATIONS}/${f}`)).toLowerCase()).join('\n');
      const alive = VIEWS.filter((v) => {
        const created = new RegExp(`create materialized view (if not exists )?${v}\\b`).test(sql);
        const dropped = new RegExp(`drop materialized view (if exists )?${v}\\b`).test(sql);
        return created && !dropped;
      });
      const readers = {};
      for (const v of VIEWS) {
        readers[v] = tracked(root, 'apps/web', 'packages/db/src', '.archive/web/lib', 'staging/api')
          .filter((f) => !isTestFile(f) && /\.(m?[jt]sx?|sql)$/.test(f) && codeOf(read(root, f)).includes(v))
          .sort();
      }
      return { alive, readers };
    },
  },
  {
    id: 'd-rollups-refresh',
    slices: ['D4', '5.4'],
    evidence: 'SPEED-SCALE-BUILD D4 (unschedule rollups-refresh); migrations 0016, 0034',
    run: ({ root }) => {
      const files = readdirSync(path.join(root, MIGRATIONS)).sort();
      const scheduledBy = files.filter((f) => /cron\.schedule\s*\(\s*'rollups-refresh'/.test(codeOf(read(root, `${MIGRATIONS}/${f}`)).replace(/\s+/g, ' ')));
      const unscheduledBy = files.filter((f) => /cron\.unschedule\s*\(\s*'rollups-refresh'/.test(codeOf(read(root, `${MIGRATIONS}/${f}`))));
      const registry = codeOf(read(root, 'packages/db/src/job-registry.mjs')).includes("'rollups-refresh'");
      return { scheduledBy, unscheduledBy, inJobRegistry: registry };
    },
  },
  {
    id: 'dead-code-2.1',
    slices: ['2.1'],
    evidence: 'evidence/dead-code.md §1 (2.1-2.3) and §3',
    run: ({ root }) => {
      const w7 = tracked(root, '.archive/web-w7');
      const items = {};
      items['.archive/web-w7'] = { files: w7.length, referencedFrom: w7.length ? referencers(root, 'web-w7', { exclude: ['.archive/web-w7'] }) : [] };
      const single = [
        ['apps/web/src/shared-theme/ColorModeSelect.jsx', 'ColorModeSelect'],
        ['scripts/migrate-to-supabase.mjs', 'migrate-to-supabase'],
        ['scripts/backfill-referring-path.sql', 'backfill-referring-path'],
        ['scripts/board-dump.mjs', 'board-dump'],
      ];
      for (const [file, needle] of single) {
        const exists = existsSync(path.join(root, file));
        items[file] = { exists, referencedFrom: exists ? referencers(root, needle, { exclude: [file] }) : [] };
      }
      return items;
    },
  },
  {
    id: 'fork-diffs',
    slices: ['3.2', '3.4', '2.1'],
    evidence: 'evidence/architecture.md §2.2 (MCP response-budget) and §2.3 (connect-server vs packages/operator)',
    run: ({ root }) => {
      const pairs = [
        ['apps/connect-server/lib/diff-guard.ts', 'packages/operator/src/diff-guard.ts'],
        ['apps/connect-server/lib/repo-pr.ts', 'packages/operator/src/repo-pr.ts'],
        ['apps/connect-server/lib/connect-native.ts', 'packages/operator/src/connect-native.ts'],
        ['apps/connect-server/lib/github-app-client.ts', 'packages/operator/src/github-app-client.ts'],
        ['packages/operator/src/vendor-endpoints.ts', 'apps/web/lib/vendor-endpoints.ts'],
        ['.archive/web/lib/mcp/response-budget.ts', 'apps/mcp-server/lib/response-budget.ts'],
      ];
      const out = {};
      for (const [a, b] of pairs) {
        const name = path.basename(a).replace(/\.[^.]+$/, '');
        const both = existsSync(path.join(root, a)) && existsSync(path.join(root, b));
        out[name] = both
          ? { identical: sha(root, a) === sha(root, b), lines: [read(root, a).split('\n').length, read(root, b).split('\n').length] }
          : { identical: null, exists: [existsSync(path.join(root, a)), existsSync(path.join(root, b))] };
      }
      return out;
    },
  },
];

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error?.message ?? error);
      process.exit(2);
    },
  );
}
