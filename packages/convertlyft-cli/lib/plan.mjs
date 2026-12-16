// WHAT `init` WILL DO, decided before anything is done.
//
// Every change is computed first as a step with its before and after, shown
// as a diff, and applied only after a yes. A file that changed between the
// plan and the yes is left alone. Nothing here talks to the network.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CLIENTS } from './clients.mjs';

/** The nearest directory at or above `dir` holding `.git`, or null. */
export function gitRepoAbove(dir) {
  let at = path.resolve(dir);
  for (;;) {
    if (existsSync(path.join(at, '.git'))) return at;
    const up = path.dirname(at);
    if (up === at) return null;
    at = up;
  }
}

/** The first existing ancestor of `file`'s directory (a new file's parent may not exist yet). */
function existingDirOf(file) {
  let at = path.dirname(file);
  while (!existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
  return at;
}

/** A command on PATH, honouring PATHEXT on Windows. */
export function onPath(command, { env, platform, exists = existsSync }) {
  const sep = platform === 'win32' ? ';' : ':';
  const exts = platform === 'win32' ? ['', ...(env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')] : [''];
  for (const dir of (env.PATH ?? env.Path ?? '').split(sep)) {
    if (!dir) continue;
    for (const ext of exts) if (exists(path.join(dir, command + ext))) return true;
  }
  return false;
}

export function detectClients(ctx) {
  return CLIENTS.filter((client) => {
    const { dirs = [], commands = [] } = client.detect(ctx);
    return dirs.some((d) => existsSync(d)) || commands.some((c) => onPath(c, ctx));
  });
}

/** Line diff (LCS) as `+`/`-`/` ` lines. Config files are small. */
export function lineDiff(before, after) {
  const a = before === '' ? [] : before.split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      out.push(`  ${a[i]}`);
      i += 1;
      j += 1;
    } else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) {
      out.push(`+ ${b[j]}`);
      j += 1;
    } else {
      out.push(`- ${a[i]}`);
      i += 1;
    }
  }
  return out.join('\n');
}

const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

/**
 * One client's step. `status`:
 *   'change'  — a file edit (`file`, `before`, `after`), a command or a link to open;
 *   'done'    — already set up exactly like this, nothing to do;
 *   'manual'  — we will not edit it (comments, a git repo, a different entry); `reason` and `paste` say why and what.
 */
export function planClient(client, ctx) {
  const base = { id: client.id, name: client.name, kind: client.kind, next: client.next };
  if (client.kind === 'command') return { ...base, status: 'change', command: client.command };
  if (client.kind === 'link') return { ...base, status: 'change', link: client.link };

  const file = client.file(ctx);
  const repo = gitRepoAbove(existingDirOf(file));
  if (repo !== null) {
    return { ...base, status: 'manual', file, reason: `its config file would be inside a git repository (${repo}), and we never write there`, paste: pasteFor(client) };
  }
  const before = read(file);

  if (client.kind === 'toml') {
    const text = before ?? '';
    const header = `[${client.table}]`;
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex((l) => l.trim() === header);
    if (at >= 0) {
      const existing = [];
      for (let k = at + 1; k < lines.length && !lines[k].trim().startsWith('['); k += 1) if (lines[k].trim()) existing.push(lines[k].trim());
      if (same(existing, client.body)) return { ...base, status: 'done', file };
      return { ...base, status: 'manual', file, reason: `it already has a different ${header} entry; we do not overwrite it`, paste: pasteFor(client) };
    }
    const sep = text === '' ? '' : text.endsWith('\n') ? '\n' : '\n\n';
    const after = `${text}${sep}${header}\n${client.body.join('\n')}\n`;
    return { ...base, status: 'change', file, before: text, after };
  }

  // JSON
  let doc = {};
  if (before !== null && before.trim() !== '') {
    try {
      doc = JSON.parse(before);
    } catch {
      return { ...base, status: 'manual', file, reason: 'the file is not plain JSON (it may have comments), and rewriting it would drop them', paste: pasteFor(client) };
    }
    if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
      return { ...base, status: 'manual', file, reason: 'the file is not a JSON object', paste: pasteFor(client) };
    }
  }
  const [group, name] = client.keyPath;
  const current = doc[group]?.[name];
  if (same(current, client.value)) return { ...base, status: 'done', file };
  if (current !== undefined) {
    return { ...base, status: 'manual', file, reason: `it already has a different "${name}" entry; we do not overwrite it`, paste: pasteFor(client) };
  }
  if (doc[group] !== undefined && (doc[group] === null || typeof doc[group] !== 'object' || Array.isArray(doc[group]))) {
    return { ...base, status: 'manual', file, reason: `"${group}" in that file is not an object`, paste: pasteFor(client) };
  }
  const next = { ...doc, [group]: { ...(doc[group] ?? {}), [name]: client.value } };
  return { ...base, status: 'change', file, before: before ?? '', after: `${JSON.stringify(next, null, 2)}\n` };
}

/** What to paste by hand — the same block /developers shows. */
export function pasteFor(client) {
  if (client.kind === 'toml') return `[${client.table}]\n${client.body.join('\n')}`;
  if (client.kind === 'json') {
    const [group, name] = client.keyPath;
    return JSON.stringify({ [group]: { [name]: client.value } }, null, 2);
  }
  return '';
}

/** Write one planned file change, unless the file moved on since the plan. */
export function applyFile(step) {
  const now = read(step.file) ?? '';
  if (now !== step.before) return { ok: false, reason: 'the file changed since the plan was shown; run init again' };
  mkdirSync(path.dirname(step.file), { recursive: true });
  writeFileSync(step.file, step.after, 'utf8');
  return { ok: true };
}
