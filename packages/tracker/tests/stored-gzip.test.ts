import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { storedGzip } from '../vendor/clarity-js/src/data/stored-gzip';

/**
 * E4 on prod (2026-10-13): a recording lost the seconds before a visitor left the page. The flush
 * on visibilitychange gzipped with the async CompressionStream, and the page was gone before the
 * compression finished, so nothing was sent. The flush now builds a gzip body synchronously —
 * stored (uncompressed) deflate blocks inside a valid gzip container — that the server gunzips
 * like any other upload.
 */
describe('storedGzip', () => {
  it('is a gzip the server can open, for small, empty and multi-block payloads', () => {
    for (const text of ['', '{"e":[1],"a":[]}', 'é—✓ '.repeat(10), 'x'.repeat(200_000)]) {
      expect(gunzipSync(storedGzip(text)).toString('utf8')).toBe(text);
    }
  });
});

/**
 * The same visit, second probe: leaving by a link fires pagehide first, which stops the recorder
 * with its final upload — and that one still awaited CompressionStream, so the tap that opened the
 * next page never arrived. The final upload is a leaving upload too.
 */
describe('the final upload', () => {
  it('builds its body synchronously, like the flush', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../vendor/clarity-js/src/data/upload.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/const now = leaving \|\| last;/);
    expect(src).toMatch(/let zipped = now \? storedGzip\(payload\) : await compress\(payload\);/);
  });
});
