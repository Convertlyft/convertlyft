import { describe, expect, it } from 'vitest';
import { applyFilePatch, changedLines, formatUnifiedDiff, parseUnifiedDiff, type FilePatch } from '../lib/unified-diff.ts';

/**
 * Task 16 — the model's reply, read as a unified diff and nothing else.
 *
 * The reply is text from a model that was shown captured error text, which anyone can forge. So it is
 * PARSED, never executed or evaluated, and strictly: a line that is not part of the diff grammar is a
 * refusal, not something to skip. That is what makes "prose + diff" a refusal — a sentence before or
 * after the patch is a line the grammar has no place for. A reply that creates, deletes or renames a
 * file is refused here, before the guard sees it, because none of those is a change to a file that
 * exists and the guard's modify-only rule should never be the first line of defence.
 */

const CART = [
  "import { useCart } from './store';",
  '',
  'export function Cart() {',
  '  const { items } = useCart();',
  '  return (',
  '    <ul>',
  '      {items.map((item) => (',
  '        <li key={item.id}>{item.name}</li>',
  '      ))}',
  '    </ul>',
  '  );',
  '}',
  '',
].join('\n');

const DIFF = [
  '--- a/src/cart.tsx',
  '+++ b/src/cart.tsx',
  '@@ -2,4 +2,5 @@',
  ' ',
  ' export function Cart() {',
  '-  const { items } = useCart();',
  '+  const cart = useCart();',
  '+  const items = cart?.items ?? [];',
  '   return (',
].join('\n');

const FIXED = CART.replace('  const { items } = useCart();', '  const cart = useCart();\n  const items = cart?.items ?? [];');

function parsed(text: string): FilePatch[] {
  const p = parseUnifiedDiff(text);
  if (!p.ok) throw new Error(`refused: ${p.reason}`);
  return p.files;
}

describe('parseUnifiedDiff — what it reads', () => {
  it('a plain unified diff', () => {
    const files = parsed(DIFF);
    expect(files).toHaveLength(1);
    expect(files[0]!.path).toBe('src/cart.tsx');
    expect(files[0]!.hunks).toHaveLength(1);
    expect(changedLines(files)).toBe(3);
  });

  it('a git-style diff with its diff and index lines', () => {
    const files = parsed(['diff --git a/src/cart.tsx b/src/cart.tsx', 'index 83db48f..bf269f4 100644', DIFF].join('\n'));
    expect(files[0]!.path).toBe('src/cart.tsx');
  });

  it('one enclosing code fence, which carries no words', () => {
    expect(parsed(['```diff', DIFF, '```'].join('\n'))[0]!.path).toBe('src/cart.tsx');
  });

  it('CRLF line endings from the transport', () => {
    expect(parsed(DIFF.split('\n').join('\r\n'))[0]!.path).toBe('src/cart.tsx');
  });

  it('two files in one reply', () => {
    const second = DIFF.replace(/src\/cart\.tsx/g, 'src/basket.tsx');
    expect(parsed(`${DIFF}\n${second}`).map((f) => f.path)).toEqual(['src/cart.tsx', 'src/basket.tsx']);
  });

  it('round-trips through its own formatter', () => {
    const files = parsed(DIFF);
    expect(parsed(formatUnifiedDiff(files))).toEqual(files);
  });
});

describe('parseUnifiedDiff — what it refuses', () => {
  const refused = (text: string): string => {
    const p = parseUnifiedDiff(text);
    expect(p.ok).toBe(false);
    return p.ok ? '' : p.reason;
  };

  it('prose before the diff', () => {
    expect(refused(`Here is the fix for the cart error:\n${DIFF}`)).toMatch(/not part of a unified diff/);
  });

  it('prose after the diff', () => {
    expect(refused(`${DIFF}\nThis makes items default to an empty list.`)).toMatch(/not part of a unified diff/);
  });

  it('prose inside a fence', () => {
    expect(refused(['```diff', 'Fix:', DIFF, '```'].join('\n'))).toMatch(/not part of a unified diff/);
  });

  it('a new file, from /dev/null', () => {
    expect(refused(['--- /dev/null', '+++ b/src/new.ts', '@@ -0,0 +1 @@', '+export const x = 1;'].join('\n'))).toMatch(/creates a file/);
  });

  it('a deleted file, to /dev/null', () => {
    expect(refused(['--- a/src/cart.tsx', '+++ /dev/null', '@@ -1 +0,0 @@', "-import { useCart } from './store';"].join('\n'))).toMatch(/deletes a file/);
  });

  it('a rename, as differing paths', () => {
    expect(refused(DIFF.replace('+++ b/src/cart.tsx', '+++ b/src/basket.tsx'))).toMatch(/renames a file/);
  });

  it('a rename, as git headers', () => {
    expect(refused(['diff --git a/src/cart.tsx b/src/basket.tsx', 'similarity index 100%', 'rename from src/cart.tsx', 'rename to src/basket.tsx'].join('\n'))).toMatch(/renames a file/);
  });

  for (const header of ['new file mode 100644', 'deleted file mode 100644', 'old mode 100644', 'Binary files a/x.png and b/x.png differ', 'GIT binary patch']) {
    it(`a git header that is not a text change: ${header}`, () => {
      expect(refused(['diff --git a/src/cart.tsx b/src/cart.tsx', header, DIFF].join('\n'))).not.toBe('');
    });
  }

  it('a hunk whose header counts do not match its body', () => {
    expect(refused(DIFF.replace('@@ -2,4 +2,5 @@', '@@ -2,4 +2,6 @@'))).toMatch(/hunk/);
    expect(refused(DIFF.replace('@@ -2,4 +2,5 @@', '@@ -2,3 +2,5 @@'))).toMatch(/hunk/);
  });

  it('a file header with no hunk', () => {
    expect(refused(['--- a/src/cart.tsx', '+++ b/src/cart.tsx'].join('\n'))).toMatch(/no change/);
  });

  it('the same file twice', () => {
    expect(refused(`${DIFF}\n${DIFF}`)).toMatch(/same file twice/);
  });

  it('an empty reply', () => {
    expect(refused('   \n')).toMatch(/empty/);
  });
});

describe('applyFilePatch', () => {
  it('applies a hunk where its lines match the file', () => {
    const r = applyFilePatch(CART, parsed(DIFF)[0]!);
    expect(r).toEqual({ ok: true, content: FIXED });
  });

  it('places a hunk by its lines, not by the line number the model wrote', () => {
    const r = applyFilePatch(CART, parsed(DIFF.replace('@@ -2,4 +2,5 @@', '@@ -40,4 +40,5 @@'))[0]!);
    expect(r).toEqual({ ok: true, content: FIXED });
  });

  it('keeps a CRLF file CRLF', () => {
    const r = applyFilePatch(CART.split('\n').join('\r\n'), parsed(DIFF)[0]!);
    expect(r).toEqual({ ok: true, content: FIXED.split('\n').join('\r\n') });
  });

  it('refuses a hunk whose lines are not in the file as it stands', () => {
    const r = applyFilePatch(CART.replace('useCart();', 'useBasket();'), parsed(DIFF)[0]!);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.reason).toMatch(/does not match/);
  });

  it('refuses a hunk that matches in two places and names neither', () => {
    const twice = `${CART}${CART}`;
    const r = applyFilePatch(twice, parsed(DIFF.replace('@@ -2,4 +2,5 @@', '@@ -99,4 +99,5 @@'))[0]!);
    expect(r.ok).toBe(false);
    expect(r.ok ? '' : r.reason).toMatch(/more than one place/);
  });

  it('takes the place the header names when the lines match in two', () => {
    const twice = `${CART}${CART}`;
    const r = applyFilePatch(twice, parsed(DIFF.replace('@@ -2,4 +2,5 @@', '@@ -14,4 +14,5 @@'))[0]!);
    expect(r).toEqual({ ok: true, content: `${CART}${FIXED}` });
  });

  it('refuses a hunk with no line of the file to place it by', () => {
    const r = applyFilePatch(CART, parsed(['--- a/src/cart.tsx', '+++ b/src/cart.tsx', '@@ -0,0 +1 @@', '+// hello'].join('\n'))[0]!);
    expect(r.ok).toBe(false);
  });
});
