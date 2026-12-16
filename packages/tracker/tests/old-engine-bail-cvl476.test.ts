// @vitest-environment happy-dom
import { resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * CVL-476 slice 2 (own-site triage 10-24; Orch 10-31): an engine with no globalThis (an old engine whose user agent
 * claims a modern browser: the 10-21 burst, "ReferenceError: globalThis is not defined" from /rec.js) must cost the page
 * nothing. The recorder bails before it starts (no throw, nothing sent), and no leaf (/rec.js, /heatmap.js, /picker.js)
 * names a bare globalThis. Each leaf is built as build-tag.mjs builds it and run with `globalThis` shadowed to undefined,
 * which is what such an engine sees.
 */
const leaf = (entry: string) => buildSync({
  entryPoints: [resolve(process.cwd(), 'packages/tracker/src', entry)], bundle: true, minify: true, format: 'iife', target: 'es2017', write: false,
}).outputFiles[0]!.text;
const onOldEngine = (text: string) => new Function('globalThis', text)(undefined);

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ['__cvlRec', '__cvlRecStart', '__cvlHeatmap', '__cvlSpot']) delete (window as unknown as Record<string, unknown>)[k];
});

describe('an engine with no globalThis', () => {
  it('each leaf loads without a throw', () => {
    for (const entry of ['rec-entry.js', 'heatmap.ts', 'picker.ts']) {
      expect(() => onOldEngine(leaf(entry)), entry).not.toThrow();
    }
  });

  it('the recorder bails before it starts: no throw, nothing sent', () => {
    const sent = vi.fn();
    vi.stubGlobal('fetch', sent);
    navigator.sendBeacon = sent as unknown as typeof navigator.sendBeacon;
    onOldEngine(leaf('rec-entry.js'));
    const start = (window as unknown as { __cvlRecStart?: (cfg: unknown) => void }).__cvlRecStart;
    expect(start).toBeTypeOf('function');
    expect(() => onOldEngine('window.__cvlRecStart({ upload: "https://convertlyft.example/api/rec", maskPath: [] })')).not.toThrow();
    expect(sent).not.toHaveBeenCalled();
    expect(document.cookie).not.toMatch(/_cvlr/);
  });

  it('no leaf names a bare globalThis (each reads it only behind typeof)', () => {
    for (const entry of ['rec-entry.js', 'heatmap.ts', 'picker.ts']) {
      // Every read is guarded (`typeof globalThis=="undefined"?void 0:globalThis.x`) or a typeof check itself; nothing else.
      const left = leaf(entry).replace(/typeof globalThis=="undefined"\?void 0:globalThis\b/g, '').replace(/typeof globalThis\b/g, '');
      expect(left.match(/\bglobalThis\b/g) ?? [], `${entry}: a bare globalThis`).toEqual([]);
    }
  });

  it('the recorder\'s start bails on such an engine before anything else', () => {
    const src = leaf('rec-entry.js');
    // Minified (es2017), startRecording's first test is the bail, before it reads the upload address.
    expect(src).toMatch(/try\{if\(typeof globalThis=="undefined"\|\|typeof\(([\w$]+)==null\?void 0:\1\.upload\)!="string"/);
  });
});
