/**
 * Task 16 — a model's reply, read as a unified diff and NOTHING ELSE.
 *
 * The reply comes from a model that was shown captured error text, and the tag posts that text behind a
 * public key, so anyone can write it. Nothing here executes or evaluates any of it: the reply is parsed
 * into lines, the lines are matched against a file we read ourselves, and the result goes to the diff
 * guard (`diff-guard.ts`, rule `error-fix`), which judges the two versions and never the diff.
 *
 * STRICT BY DESIGN. Every line must be part of the grammar — a file header, a hunk header, or a hunk
 * line the header's own counts leave room for. A sentence before, inside or after the patch is a line
 * the grammar has no place for, so "prose + diff" is a refusal rather than something to skip past; a
 * parser that skipped would be deciding which of a stranger's lines to believe. The one tolerance is a
 * single code fence wrapped around the whole reply, which carries no words.
 *
 * A NEW, DELETED OR RENAMED FILE IS REFUSED HERE, before the guard: none of them is a change to a file
 * that exists, and the guard's modify-only rule should not be the first thing that says so.
 *
 * WHERE A HUNK GOES is found by its lines, not by the line number the model wrote — those are the part
 * of a model-written diff most often wrong. The hunk's context-and-removed lines must occur in the file
 * EXACTLY; if they occur more than once, the header's line number picks between them or the hunk is
 * refused. A hunk with no line of the file in it (a bare insertion) has nothing to be placed by and is
 * refused.
 */

export interface Hunk {
  /** The header's old start line, 1-based: a tie-breaker only (see the file header). */
  oldStart: number;
  /** Each line with its one-character tag: ' ' context, '-' removed, '+' added. */
  lines: string[];
}
export interface FilePatch { path: string; hunks: Hunk[] }
export type Parsed = { ok: true; files: FilePatch[] } | { ok: false; reason: string };
export type Applied = { ok: true; content: string } | { ok: false; reason: string };

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/;
const GIT_HEADER = /^diff --git a\/(\S+) b\/(\S+)$/;
const INDEX_LINE = /^index [0-9a-f]{4,64}\.\.[0-9a-f]{4,64}(?: [0-7]{6})?$/;
const NO_NEWLINE = '\\ No newline at end of file';

/** `a/x` + `b/x` is git's spelling of `x`; a bare `x` is also accepted. The timestamp after a tab goes. */
function headerPaths(minus: string, plus: string): [string, string] {
  const clean = (s: string) => s.split('\t')[0]!.trim();
  const a = clean(minus);
  const b = clean(plus);
  return a.startsWith('a/') && b.startsWith('b/') ? [a.slice(2), b.slice(2)] : [a, b];
}

export function parseUnifiedDiff(text: string): Parsed {
  const refuse = (reason: string): Parsed => ({ ok: false, reason });
  let lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  while (lines.length > 0 && lines[0]!.trim() === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop();
  if (lines.length >= 2 && /^```(?:diff|patch)?$/.test(lines[0]!) && lines[lines.length - 1] === '```') {
    lines = lines.slice(1, -1);
  }
  if (lines.length === 0) return refuse('the reply is empty');

  const files: FilePatch[] = [];
  let i = 0;
  while (i < lines.length) {
    const git = GIT_HEADER.exec(lines[i]!);
    if (git) {
      if (git[1] !== git[2]) return refuse('the reply renames a file');
      i++;
      if (i < lines.length && INDEX_LINE.test(lines[i]!)) i++;
    }
    // Git's own headers for a create, delete, rename, mode change or binary patch (`new file mode`,
    // `rename from`, `GIT binary patch`…) are not `---` lines, so they are refused right here with
    // every other line outside the grammar.
    const minus = /^--- (.+)$/.exec(lines[i] ?? '');
    const plus = /^\+\+\+ (.+)$/.exec(lines[i + 1] ?? '');
    if (!minus || !plus) return refuse(`line ${i + 1} of the reply is not part of a unified diff`);
    const [oldPath, newPath] = headerPaths(minus[1]!, plus[1]!);
    if (oldPath === '/dev/null') return refuse('the reply creates a file');
    if (newPath === '/dev/null') return refuse('the reply deletes a file');
    if (oldPath !== newPath) return refuse('the reply renames a file');
    if (newPath.startsWith('"')) return refuse(`line ${i + 1} of the reply names a quoted path`);
    if (files.some((f) => f.path === newPath)) return refuse('the reply names the same file twice');
    i += 2;

    const hunks: Hunk[] = [];
    while (i < lines.length && lines[i]!.startsWith('@@')) {
      const h = HUNK_HEADER.exec(lines[i]!);
      if (!h) return refuse(`line ${i + 1} of the reply is not a hunk header`);
      const oldCount = h[2] === undefined ? 1 : Number(h[2]);
      const newCount = h[4] === undefined ? 1 : Number(h[4]);
      i++;
      const body: string[] = [];
      let olds = 0;
      let news = 0;
      while (olds < oldCount || news < newCount) {
        if (i >= lines.length) return refuse('a hunk ends before its header says it does');
        const line = lines[i]!;
        i++;
        if (line === NO_NEWLINE) continue;
        // A context line for an empty line is ' ', and models drop the space; the line still has to
        // match the file exactly when it is applied, so reading it as context costs nothing.
        const tag = line === '' ? ' ' : line[0]!;
        if (tag !== ' ' && tag !== '-' && tag !== '+') return refuse(`line ${i} of the reply is not part of a unified diff`);
        if (tag !== '+') olds++;
        if (tag !== '-') news++;
        if (olds > oldCount || news > newCount) return refuse('a hunk carries more lines than its header says');
        body.push(tag + line.slice(1));
      }
      while (i < lines.length && lines[i] === NO_NEWLINE) i++;
      hunks.push({ oldStart: Number(h[1]), lines: body });
    }
    if (hunks.length === 0) return refuse('the reply names a file but carries no change to it');
    files.push({ path: newPath, hunks });
  }
  return { ok: true, files };
}

/** The file with every hunk applied, or why not. The file's own line ending is kept. */
export function applyFilePatch(before: string, patch: FilePatch): Applied {
  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const trailing = before.endsWith('\n');
  const file = before.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (trailing) file.pop();

  const out: string[] = [];
  let cursor = 0;
  for (const hunk of patch.hunks) {
    const old = hunk.lines.filter((l) => l[0] !== '+').map((l) => l.slice(1));
    const next = hunk.lines.filter((l) => l[0] !== '-').map((l) => l.slice(1));
    if (old.length === 0) return { ok: false, reason: `a change to ${patch.path} has no line of the file to place it by` };
    const at: number[] = [];
    for (let s = cursor; s + old.length <= file.length; s++) {
      if (old.every((l, k) => file[s + k] === l)) at.push(s);
    }
    if (at.length === 0) return { ok: false, reason: `a change to ${patch.path} does not match the file as it stands` };
    const start = at.length === 1 ? at[0]! : at.find((s) => s === hunk.oldStart - 1);
    if (start === undefined) return { ok: false, reason: `a change to ${patch.path} matches more than one place in the file` };
    out.push(...file.slice(cursor, start), ...next);
    cursor = start + old.length;
  }
  out.push(...file.slice(cursor));
  return { ok: true, content: out.join(eol) + (trailing ? eol : '') };
}

/** The canonical text of parsed patches — what a proposal stores, and parses again at approval. */
export function formatUnifiedDiff(files: readonly FilePatch[]): string {
  const out: string[] = [];
  for (const f of files) {
    out.push(`--- a/${f.path}`, `+++ b/${f.path}`);
    for (const h of f.hunks) {
      const olds = h.lines.filter((l) => l[0] !== '+').length;
      const news = h.lines.filter((l) => l[0] !== '-').length;
      out.push(`@@ -${h.oldStart},${olds} +${h.oldStart},${news} @@`, ...h.lines);
    }
  }
  return out.join('\n');
}

/** Added plus removed lines, as the diff states them. For display; the guard counts for itself. */
export function changedLines(files: readonly FilePatch[]): number {
  return files.reduce((n, f) => n + f.hunks.reduce((m, h) => m + h.lines.filter((l) => l[0] !== ' ').length, 0), 0);
}
