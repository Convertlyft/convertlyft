#!/usr/bin/env node
// CVL-994 C8: copies the workbench lab's read modules, as they are at one commit, into packages/db/src/workbench/lab/
// and writes the manifest the tests hold them to. The lab is another repository; this is the only way its files get here.
//
//   node scripts/workbench-lab-pin.mjs <the lab's repository folder> <commit>
//
// After a re-pin: run packages/db/tests/workbench-reads-*.test.ts. They fail if a copied file was edited by hand, and if
// a read no longer gives the same answer with bound values as with the lab's own quoted ones.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const [repo, rev] = process.argv.slice(2);
if (!repo || !rev) {
  console.error('usage: node scripts/workbench-lab-pin.mjs <the lab\'s repository folder> <commit>');
  process.exit(2);
}

// db.js and data.js are not copied: lab/db.js is the product's own door (bound values, one site), and lab/data.js holds
// the two constants the copied files take from the lab's sample-data file.
const FILES = ['answer.js', 'days.js', 'defs.js', 'format.js', 'funnel.js', 'heat.js', 'live.js', 'state.js'];
// One block of live.js is left out: the lab's rule for a site that is read only from its own screen. It names another
// project's site, and nothing here can call it: this module reads one site, the caller's.
const LEFT_OUT = /\/\*\*\n \* CVL-1007: sites read only from their own screen\.[\s\S]*?\nexport const ownScreenOnly = [^\n]*\n/g;

const out = fileURLToPath(new URL('../packages/db/src/workbench/lab/', import.meta.url));
const sha = (text) => createHash('sha256').update(text).digest('hex');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 24 });

const pin = git('rev-parse', `${rev}^{commit}`).trim();
const files = {};
for (const name of FILES) {
  const lab = git('show', `${pin}:${name}`);
  let here = lab;
  if (name === 'live.js') {
    if ((lab.match(LEFT_OUT) || []).length !== 1) throw new Error('live.js: the block to leave out was not found exactly once. Read the lab\'s file and change LEFT_OUT.');
    here = lab.replace(LEFT_OUT, '');
  }
  writeFileSync(join(out, name), here);
  files[name] = { lab: sha(lab), here: sha(here) };
}
writeFileSync(join(out, 'manifest.json'), `${JSON.stringify({ pin, files }, null, 2)}\n`);
console.log(`pinned ${FILES.length} files at ${pin}`);
