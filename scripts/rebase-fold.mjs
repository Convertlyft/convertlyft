#!/usr/bin/env node
// CVL-388 S0b-2: resolves the rebase conflicts every parallel PR hits on the same append-only lines —
// the API changelog's top entry (.archive/web/lib/api-version.ts), the route lock's tool list and the
// door's tool order (catalogue.ts, server-tools.ts, the CORE/353 test pins). Each mode rewrites the
// conflict hunks of the files named, in place; then `git add` them and `git rebase --continue`.
//
//   node scripts/rebase-fold.mjs fold <api-version.ts>             # both sides add lines to the same UNSERVED entry
//   node scripts/rebase-fold.mjs new-entry <api-version.ts> <date> # master's top entry is SERVED: yours becomes <date> above it
//   node scripts/rebase-fold.mjs append <file>...                  # append-only lists: master's lines, then yours
//
// [removed when published: a note that named a real site or a private business detail]
// with no conflict is left as it is; a mode that cannot read a hunk throws and writes nothing.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

/** Each conflict as { start, end, ours, theirs } (line indexes; ours = HEAD = master during a rebase). */
function hunks(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('<<<<<<< ')) continue;
    const base = lines.findIndex((l, j) => j > i && l.startsWith('||||||| '));
    const mid = lines.findIndex((l, j) => j > i && l === '=======');
    const end = lines.findIndex((l, j) => j > mid && l.startsWith('>>>>>>> '));
    if (mid < 0 || end < 0) throw new Error(`unclosed conflict at line ${i + 1}`);
    out.push({ start: i, end, ours: lines.slice(i + 1, base > i && base < mid ? base : mid), theirs: lines.slice(mid + 1, end) });
    i = end;
  }
  return out;
}

function rewrite(text, each) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  for (const h of hunks(lines).reverse()) lines.splice(h.start, h.end - h.start + 1, ...each(h));
  return lines.join(eol);
}

const CHANGE = /^\s+['"`]/; // one line of an entry's changes: [...]

/** Same unserved entry on both sides: master's hunk, then the change lines only yours has. */
export function fold(text) {
  return rewrite(text, ({ ours, theirs }) => {
    const add = theirs.filter((l) => CHANGE.test(l) && !ours.includes(l));
    const last = ours.reduce((k, l, i) => (CHANGE.test(l) ? i : k), ours.length - 1);
    return [...ours.slice(0, last + 1), ...add, ...ours.slice(last + 1)];
  });
}

/** Master's top entry is served: yours becomes a new entry, dated `version`, above it. The conflict
 *  must open just inside the first entry's `{` (it does when both sides changed the top entry). */
export function newEntry(text, version) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(version)) throw new Error(`new-entry needs a date (YYYY-MM-DD), got "${version}"`);
  let n = 0;
  const out = rewrite(text, ({ ours, theirs }) => {
    if (n++) throw new Error('new-entry reads one conflict (the top entry); resolve the rest by hand');
    if (!theirs.some((l) => /version: '/.test(l))) throw new Error('your side of the conflict has no version line');
    return [...theirs.map((l) => l.replace(/version: '[\d-]+'/, `version: '${version}'`)), '    ],', '  },', '  {', ...ours];
  });
  return out;
}

/** Append-only lists: master's lines first, then yours. In JSON a comma joins the two. */
export function append(text, json = false) {
  return rewrite(text, ({ ours, theirs }) => {
    const head = [...ours];
    if (json && head.length && theirs.length && !/,\s*$/.test(head.at(-1))) head[head.length - 1] = head.at(-1).replace(/\s*$/, ',');
    return [...head, ...theirs];
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2);
  const run = (file, fn) => {
    const text = readFileSync(file, 'utf8');
    const next = fn(text);
    if (next !== text) writeFileSync(file, next);
    console.log(`${mode}: ${file}${next === text ? ' (no conflict)' : ''}`);
  };
  if (mode === 'fold' && rest.length === 1) run(rest[0], fold);
  else if (mode === 'new-entry' && rest.length === 2) run(rest[0], (t) => newEntry(t, rest[1]));
  else if (mode === 'append' && rest.length) for (const f of rest) run(f, (t) => append(t, f.endsWith('.json')));
  else {
    console.error('usage: rebase-fold.mjs fold <api-version.ts> | new-entry <api-version.ts> <YYYY-MM-DD> | append <file>...');
    process.exit(2);
  }
}
