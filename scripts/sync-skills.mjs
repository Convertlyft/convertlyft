#!/usr/bin/env node
// Imports the skill packs named in skills-source.json from their upstream repo
// at ONE pinned sha into skills/<name>/, then recompiles ask-skills.gen.ts and
// the public-skills outputs (MCP resources + /.well-known/skills/).
//
// The upstream is the public Convertlyft/skills repo (Agent Surface D1): the
// master copy of every customer skill. The private monorepo only ever PULLS it,
// pinned to an exact commit; it never pushes there. In-app Ask, the MCP door's
// convertlyft://skills/* resources and convertlyft.example/.well-known/skills/ all
// read this one pinned copy. Ask's own pack (product-guide) is never touched —
// a pack whose name collides with it is refused before anything is written.
// Everything lands LF so the build is the same bytes on every platform (see
// build-skills.mjs).
//
//   node scripts/sync-skills.mjs                    # download the tarball at the sha
//   node scripts/sync-skills.mjs --from <checkout>  # copy from a local checkout
//   node scripts/sync-skills.mjs --check [--from …] # exit 1 if skills/ differs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');

/** Ask's own packs. An upstream pack may not wear one of these names. The
 *  manifest's `internal` list (owner decision Q3-A) names them too, each with
 *  its reason — "internal — not published" — and is read below. */
const OWN_PACKS = ['product-guide'];

const readLf = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

/** One pack as {relative path → LF text}: SKILL.md plus references/*.md. */
function readPack(dir) {
  const files = {};
  const skill = join(dir, 'SKILL.md');
  if (!existsSync(skill)) throw new Error(`${dir}: no SKILL.md`);
  files['SKILL.md'] = readLf(skill);
  const refDir = join(dir, 'references');
  if (existsSync(refDir)) {
    for (const ref of readdirSync(refDir).filter((f) => f.endsWith('.md')).sort()) {
      files[`references/${ref}`] = readLf(join(refDir, ref));
    }
  }
  return files;
}

/**
 * THE PIN IS THE TRUST BOUNDARY. These packs are compiled into Ask and reach
 * production as the assistant's own instructions, so they are code with
 * authority. Only the 40-hex sha in skills-source.json is ever fetched, and
 * moving it is a reviewed change in this repo — a push to the public upstream
 * changes nothing here until someone re-pins.
 *
 * The upstream is public, so no token is needed; one is still sent when present
 * (`GITHUB_TOKEN`, `GH_TOKEN`, or `gh auth token`) to avoid anonymous rate
 * limits. It is used and never written anywhere.
 */
function upstreamToken() {
  const fromEnv = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (fromEnv) return fromEnv.trim();
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/** Downloads the tarball at the pinned sha and returns the extracted repo dir. */
export async function download(repo, sha) {
  const url = `https://codeload.github.com/${repo}/tar.gz/${sha}`;
  const token = upstreamToken();
  const res = await fetch(url, token ? { headers: { authorization: `Bearer ${token}` } } : undefined);
  if (res.status === 404 && !token) {
    // A 404 on a private repo is what GitHub answers an ANONYMOUS caller —
    // it does not say "forbidden", because that would confirm the repo exists.
    // Said plainly here so the next reader does not go looking for a deleted
    // sha that is sitting there perfectly intact.
    throw new Error(
      `${url}: HTTP 404. ${repo} is private, and this ran without a token — GitHub answers an ` +
        'anonymous caller 404 rather than 403, so this is almost certainly auth and not a bad sha. ' +
        'Set GITHUB_TOKEN, or sign in with `gh auth login`.',
    );
  }
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const dir = mkdtempSync(join(tmpdir(), 'skills-source-'));
  const tarball = join(dir, 'source.tar.gz');
  writeFileSync(tarball, Buffer.from(await res.arrayBuffer()));
  // `--force-local`, and it is not optional on this machine. GNU tar reads an
  // argument containing a colon as `host:path` — a REMOTE archive — so a
  // perfectly good Windows path is answered with "Cannot connect to C: resolve
  // failed" and an empty extraction, which surfaces downstream as the tarball
  // being corrupt. It is not: measured 2026-08-31, the download was a valid
  // [removed when published: a note that named a real site or a private business detail]
  // keeps the path relative as well, so both halves of the colon problem go.
  execFileSync('tar', ['--force-local', '-xzf', 'source.tar.gz'], { cwd: dir, stdio: 'inherit' });
  const [top] = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
  if (!top) throw new Error(`${url}: tarball held no directory`);
  return join(dir, top.name);
}

/**
 * @param {{ root?: string, from?: string, check?: boolean }} opts
 * @returns {Promise<string[]>} the packs that were (or in --check mode, would be) written
 */
export async function sync({ root = ROOT, from, check = false } = {}) {
  const manifest = JSON.parse(readLf(join(root, 'skills-source.json')));
  const { repo, sha, packs } = manifest;
  const internal = Object.keys(manifest.internal ?? {});
  if (typeof repo !== 'string' || !/^[0-9a-f]{40}$/.test(sha) || !Array.isArray(packs)) {
    throw new Error('skills-source.json: expected { repo, sha (40 hex), packs[] }');
  }
  for (const pack of packs) {
    if (OWN_PACKS.includes(pack) || internal.includes(pack)) {
      throw new Error(`pack "${pack}" collides with a Convertlyft pack that is internal — not published — refused`);
    }
    if (!/^[a-z0-9][a-z0-9-]*$/.test(pack)) throw new Error(`pack "${pack}": not a valid skill name`);
  }

  const source = from ? resolve(from) : await download(repo, sha);
  const dest = join(root, 'skills');
  const stale = [];
  for (const pack of packs) {
    const wanted = readPack(join(source, 'skills', pack));
    const packDir = join(dest, pack);
    if (check) {
      let same = existsSync(packDir);
      try {
        const have = same ? readPack(packDir) : {};
        same = same && JSON.stringify(have) === JSON.stringify(wanted);
      } catch {
        same = false;
      }
      if (!same) stale.push(pack);
      continue;
    }
    rmSync(packDir, { recursive: true, force: true });
    for (const [rel, text] of Object.entries(wanted)) {
      mkdirSync(dirname(join(packDir, rel)), { recursive: true });
      writeFileSync(join(packDir, rel), text);
    }
  }

  if (check) {
    if (stale.length) throw new Error(`skills/ differs from ${repo}@${sha.slice(0, 7)}: ${stale.join(', ')}`);
    console.log(`skills/ is in sync with ${repo}@${sha.slice(0, 7)} (${packs.length} packs)`);
    return packs;
  }
  execFileSync(process.execPath, [join(HERE, 'build-skills.mjs')], { stdio: 'inherit' });
  execFileSync(process.execPath, [join(HERE, 'build-public-skills.mjs')], { stdio: 'inherit' });
  console.log(`synced ${packs.length} packs from ${repo}@${sha.slice(0, 7)}`);
  return packs;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const fromIdx = argv.indexOf('--from');
  sync({ from: fromIdx === -1 ? undefined : argv[fromIdx + 1], check: argv.includes('--check') }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
