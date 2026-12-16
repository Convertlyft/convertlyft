// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cssValueIndexes as serverIndexes, extractRecBlobs, recBlobRefs } from '../../db/src/rec-blobs';

/**
 * CVL-499 S4 part b: the tag names a sheet the server acked by "\u0001cvl-css:<sha256>" (vendor/clarity-js/src/data/
 * css-once.ts). The server (#1889) only accepts a marker at a CSS position and only for the sha256 it computes itself,
 * so the tag's positions and hash must be the server's, exactly. These pin both against the server's own code.
 */
const sheet = (tag: string) => `${tag} { color: rgb(1, 2, 3); }\n`.repeat(40); // ≥ 512 chars
const BIG = sheet('.gold');
const OTHER = sheet('.ring');

type Mod = typeof import('../vendor/clarity-js/src/data/css-once');
let m: Mod;
beforeEach(async () => {
  sessionStorage.clear();
  vi.resetModules();
  m = await import('../vendor/clarity-js/src/data/css-once');
});

// One event of each kind the server reads, with STYLE text at every shape the decoder groups (a tag named directly, a
// tag reached by a back-reference, a STYLE with attributes) and the same text where it is page text, not CSS.
const EVENTS: unknown[][] = [
  [100, 5, 1, 0, 'HTML', 2, 1, 'HEAD', 3, 2, 'STYLE', BIG, 4, 2, 'P', BIG],
  [101, 6, 7, 3, 'STYLE~media=screen', OTHER, 8, 3, 'DIV', 'class=x'],
  [102, 6, 9, 3, 'STYLE', 'a{}', 11, 3, [4], BIG, 12, 3, [99], BIG],
  [103, 43, 12, 0, 'STYLE', BIG],
  [104, 46, 3, 1, BIG],
  [105, 45, 3, 1, BIG],
  [106, 9, BIG],
  [107, 6, 13, 3, 'STYLE'],
];

describe('the tag hashes and positions are the server\'s', () => {
  it('sha256 equals node crypto over UTF-8: empty, unicode, a lone surrogate, every block boundary, a big sheet', () => {
    const cases = ['', 'abc', 'é—✓ 💛', '\ud800 lone', BIG, 'x'.repeat(200_000)];
    for (let n = 50; n <= 130; n++) cases.push('y'.repeat(n));
    for (const s of cases) expect(m.sha256(s), JSON.stringify(s.slice(0, 20))).toBe(createHash('sha256').update(s, 'utf8').digest('hex'));
  });

  it('cssValueIndexes is the server\'s rec-blobs.ts cssValueIndexes on every event shape', () => {
    for (const e of EVENTS) expect(m.cssValueIndexes(e as never), JSON.stringify(e.slice(0, 3))).toEqual(serverIndexes(e));
  });
});

describe('mark / unmark', () => {
  it('names nothing until the server acks a sheet; then only that sheet, only at CSS positions', () => {
    const e = EVENTS[0] as never;
    expect(m.mark(e)).toBe(e);
    m.ack(m.sha256(BIG));
    const out = m.mark(e) as unknown[];
    expect(out).not.toBe(e);
    expect(out[11]).toBe(`\u0001cvl-css:${m.sha256(BIG)}`);
    expect(out[15], 'the same text as page text stays text').toBe(BIG);
    expect((e as unknown[])[11], 'the event itself is not changed').toBe(BIG);
  });

  it('the server reads exactly the named hash back (recBlobRefs), and finds the same hash itself when sent in full', () => {
    const h = m.sha256(BIG);
    m.ack(h);
    const upload = { a: [], p: EVENTS.slice(0, 5).map((e) => m.mark(e as never) as unknown[]) };
    expect(recBlobRefs(JSON.parse(JSON.stringify(upload)))).toEqual([h]);
    expect([...extractRecBlobs({ a: [], p: [EVENTS[0]] }).blobs.keys()]).toEqual([h]);
  });

  it('unmark gives back byte for byte the payload the page would have sent without names', () => {
    m.ack([m.sha256(BIG), m.sha256(OTHER)].join(','));
    const plain = '{"e":[1],"a":[],"p":[' + EVENTS.map((e) => JSON.stringify(e)).join() + ']}';
    const marked = '{"e":[1],"a":[],"p":[' + EVENTS.map((e) => JSON.stringify(m.mark(e as never))).join() + ']}';
    expect(m.named(marked)).toBe(true);
    expect(marked.length).toBeLessThan(plain.length);
    expect(m.unmark(marked)).toBe(plain);
    expect(m.unmark(plain)).toBe(plain);
  });

  it('a short sheet is never named, and at most 50 sheets an upload until rotated', () => {
    const short = '.a{}';
    m.ack(m.sha256(short));
    expect(m.mark([1, 46, 3, 1, short] as never)).toEqual([1, 46, 3, 1, short]);
    m.ack(m.sha256(BIG));
    for (let i = 0; i < 50; i++) expect((m.mark([1, 46, 3, 1, BIG] as never) as unknown[])[4]).not.toBe(BIG);
    expect((m.mark([1, 46, 3, 1, BIG] as never) as unknown[])[4], 'the 51st goes in full').toBe(BIG);
    m.rotated();
    expect((m.mark([1, 46, 3, 1, BIG] as never) as unknown[])[4]).not.toBe(BIG);
  });

  it('acks last the tab (sessionStorage), refuse junk, and a forgotten sheet goes in full again', async () => {
    const h = m.sha256(BIG);
    m.ack(`${h},not-a-hash,${'A'.repeat(64)}`);
    expect(JSON.parse(sessionStorage.getItem('cvl_css')!)).toEqual([h]);
    vi.resetModules();
    const next: Mod = await import('../vendor/clarity-js/src/data/css-once');
    expect((next.mark([1, 46, 3, 1, BIG] as never) as unknown[])[4], 'the next page of the tab names it').not.toBe(BIG);
    next.forget([h]);
    next.rotated();
    expect((next.mark([1, 46, 3, 1, BIG] as never) as unknown[])[4]).toBe(BIG);
  });
});
