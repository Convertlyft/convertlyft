// @vitest-environment happy-dom
/**
 * TAG-OPTIMIZATION Q2/Q3/Q4 — the boot split, at the artifact seam.
 *
 *   /tracker.js        LITE boot (src/boot-lite.ts): no swap engine.
 *   /tracker-swaps.js  FULL boot (src/boot.ts): today's boot, engine pre-paint.
 *   /swap.js           the engine alone (src/swap-entry.ts), loaded by LITE on ?cvl_preview only.
 *
 * Built the way packages/tracker/build-tag.mjs builds them (es2017 iife, minified, with the
 * `__CVL_V__` define for the files each one loads).
 */
import { gzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildSync, type Metafile } from 'esbuild';

const SRC = resolve(process.cwd(), 'packages/tracker/src');
const KEY = 'pk_boot_split';
const V = { '/tracker-main.js': 'aaaaaaaaaa', '/picker.js': 'bbbbbbbbbb', '/swap.js': 'cccccccccc' };

function build(entry: string, define = true): { code: string; meta: Metafile } {
  const r = buildSync({
    entryPoints: [resolve(SRC, entry)], bundle: true, minify: true, format: 'iife', target: 'es2017',
    write: false, metafile: true, ...(define ? { define: { __CVL_V__: JSON.stringify(V) } } : {}),
  });
  return { code: r.outputFiles[0]!.text, meta: r.metafile! };
}
const inputs = (m: Metafile): string[] => Object.keys(m.inputs).map((p) => p.replace(/\\/g, '/'));
/** What the route does: ONE replace, function replacer, double-stringified config. */
const bake = (code: string, cfg: unknown): string => {
  const lit = code.indexOf("'__CVL_CONFIG__'") !== -1 ? "'__CVL_CONFIG__'" : '"__CVL_CONFIG__"';
  return code.replace(lit, () => JSON.stringify(JSON.stringify(cfg)));
};

let lite: { code: string; meta: Metafile };
let full: { code: string; meta: Metafile };
let swapJs: { code: string; meta: Metafile };

beforeAll(() => {
  lite = build('boot-lite.ts');
  full = build('boot.ts');
  swapJs = build('swap-entry.ts', false);
});

const w = window as unknown as Record<string, unknown>;
function install(src = `https://convertlyft.example/k/${KEY}/tracker.js`): void {
  document.head.insertAdjacentHTML('beforeend', `<script src="${src}" data-workspace-key="${KEY}"></script>`);
}
const injected = (): string[] =>
  Array.from(document.head.querySelectorAll('script[src]')).map((s) => s.getAttribute('src') || '').filter((s) => !s.includes('/k/'));

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL('https://shop.example/');
  document.head.innerHTML = '';
  document.body.innerHTML = '<h1 id="cta">Sign up</h1>';
  // happy-dom would really fetch an injected <script src>; nothing here may leave the machine.
  (window as unknown as { happyDOM: { settings: { disableJavaScriptFileLoading: boolean } } }).happyDOM.settings.disableJavaScriptFileLoading = true;
});
afterEach(() => {
  const b = w.__cvlB as { h?: Array<[string, EventListener]> } | undefined;
  for (const [t, fn] of b?.h ?? []) removeEventListener(t, fn, true);
  delete w.__cvlB;
  delete w.convertlyft;
  delete w.__cvlSwap;
  vi.unstubAllGlobals();
});

describe('LITE boot (/tracker.js)', () => {
  it('carries the config sentinel EXACTLY ONCE', () => {
    expect(lite.code.match(/__CVL_CONFIG__/g)).toHaveLength(1);
  });

  it('bundles no swap engine — not swap.ts, not swap-plan.ts, not dom-mutator', () => {
    const files = inputs(lite.meta);
    expect(files.some((f) => /src\/swap(-plan)?\.ts$/.test(f))).toBe(false);
    expect(files.some((f) => f.includes('dom-mutator'))).toBe(false);
    expect(lite.code).not.toContain('Jeremy Dorn');
  });

  it('is within its 1.5 KB gzip budget (full boot stays < 10 KB)', () => {
    expect(gzipSync(lite.code).byteLength).toBeLessThanOrEqual(1536);
    expect(gzipSync(full.code).byteLength).toBeLessThan(10 * 1024);
  });

  it('keeps the shim, __cvlB (with the contract number), the device mark and the main injection', () => {
    (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL('https://shop.example/#cvl_mark=tok');
    install();
    (0, eval)(bake(lite.code, { mask_paths: ['/account/*'] }));
    const b = w.__cvlB as { c: number; cfg: string; q: Array<[string, Event]>; h: unknown[] };
    expect(b.c).toBe(1);
    expect(JSON.parse(b.cfg)).toEqual({ mask_paths: ['/account/*'] }); // config passthrough intact
    expect(b.h.length).toBe(14);
    document.getElementById('cta')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect((b.q as Array<[string, Event]>).filter(([t]) => t === 'click')).toHaveLength(1);
    expect(localStorage.getItem('cvl_mark')).toBe('tok');
    expect(location.hash).toBe('');
    expect(injected()).toEqual(['https://convertlyft.example/tracker-main.js?v=aaaaaaaaaa']);
    localStorage.removeItem('cvl_mark');
  });

  it('a second install is a no-op (double-install guard)', () => {
    install();
    (0, eval)(lite.code);
    const first = w.__cvlB;
    (0, eval)(lite.code);
    expect(w.__cvlB).toBe(first);
    expect(injected()).toHaveLength(1);
  });

  // CVL-935: <h2 id="convertlyft"> makes window.convertlyft an element (named access); that is not a tag.
  it('boots on a page with an element id="convertlyft"', () => {
    document.body.innerHTML = '<h2 id="convertlyft">How Convertlyft labels this</h2>';
    w.convertlyft = document.getElementById('convertlyft'); // vitest's global window has no named access
    install();
    (0, eval)(lite.code);
    expect(w.__cvlB).toBeTruthy();
    expect(injected()).toEqual(['https://convertlyft.example/tracker-main.js?v=aaaaaaaaaa']);
  });

  it('no-ops when a main tag is already installed (an old direct tracker-main snippet)', () => {
    w.convertlyft = { track() {} };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    install();
    (0, eval)(lite.code);
    expect(w.__cvlB).toBeUndefined();
    expect(injected()).toHaveLength(0);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('already installed'))).toHaveLength(1);
    warn.mockRestore();
  });

  it('loads the picker only for an opener with ?cvl_pick', () => {
    (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL('https://shop.example/?cvl_pick=1');
    vi.stubGlobal('opener', {});
    install();
    (0, eval)(lite.code);
    expect(injected()).toEqual(['https://convertlyft.example/picker.js?v=bbbbbbbbbb', 'https://convertlyft.example/tracker-main.js?v=aaaaaaaaaa']);
  });

  it('does NOT run a baked swap (that is what the full boot is for)', () => {
    install();
    (0, eval)(bake(lite.code, { swaps: { v: 1, items: [{ id: 's1', name: 'x', on: { kind: 'any' }, el: '#cta', do: { kind: 'text', value: 'Log in' }, who: { kind: 'rule', all: [] } }], watch: [] } }));
    expect(document.getElementById('cta')!.textContent).toBe('Sign up');
  });

  it('?cvl_preview: fetches the preview with its own key, lazy-loads /swap.js, then applies the swap', async () => {
    (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL('https://shop.example/?cvl_preview=tok.sig');
    document.body.innerHTML = '<h1 id="pv">Sign up</h1>';
    const preview = { v: 1, items: [{ id: 'p1', name: 'draft', on: { kind: 'any' }, el: '#pv', do: { kind: 'text', value: 'Preview!' }, who: { kind: 'rule', all: [] } }], watch: [] };
    const fetchSpy = vi.fn(() => Promise.resolve(new Response(JSON.stringify(preview), { status: 200 })));
    vi.stubGlobal('fetch', fetchSpy);
    install();
    (0, eval)(lite.code);
    expect(String((fetchSpy.mock.calls[0] as unknown as [string])[0])).toBe(`https://convertlyft.example/connect/swaps/preview?token=tok.sig&k=${KEY}`);
    const swapTag = document.head.querySelector('script[src*="/swap.js"]') as HTMLScriptElement;
    expect(swapTag.getAttribute('src')).toBe('https://convertlyft.example/swap.js?v=cccccccccc');
    expect(document.getElementById('pv')!.textContent).toBe('Sign up'); // nothing before the engine lands
    // The browser runs /swap.js, then fires the element's load event.
    (0, eval)(swapJs.code);
    expect(typeof w.__cvlSwap).toBe('function');
    swapTag.onload!(new Event('load'));
    await vi.waitFor(() => expect(document.getElementById('pv')!.textContent).toBe('Preview!'));
  });

  it('?cvl_preview that 404s leaves the page alone even after /swap.js loads', async () => {
    (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL('https://shop.example/?cvl_preview=bad');
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('', { status: 404 }))));
    install();
    (0, eval)(lite.code);
    (0, eval)(swapJs.code);
    (document.head.querySelector('script[src*="/swap.js"]') as HTMLScriptElement).onload!(new Event('load'));
    await new Promise((r) => setTimeout(r, 10));
    expect(document.getElementById('cta')!.textContent).toBe('Sign up');
  });
});

describe('/swap.js', () => {
  it('is the engine (with its dom-mutator notice) and has no sender', () => {
    expect(inputs(swapJs.meta).some((f) => f.endsWith('src/swap.ts'))).toBe(true);
    expect(swapJs.code).toContain('dom-mutator 0.7.0 (MIT)');
    expect(swapJs.code).not.toContain('sendBeacon');
    expect(swapJs.code).not.toContain('__CVL_CONFIG__');
  });
});

describe('FULL boot (/tracker-swaps.js) == today\'s boot', () => {
  const plan = (el: string) => ({ swaps: { v: 1, items: [{ id: 's1', name: 'x', on: { kind: 'any' }, el: '#' + el, do: { kind: 'text', value: 'Log in' }, who: { kind: 'rule', all: [] } }], watch: [] }, mask_paths: ['/a/*'] });

  /** Run one boot on a fresh page (its own element id — applied swaps keep observing) and record everything observable. */
  function observe(code: string, el: string): Record<string, unknown> {
    document.head.innerHTML = '';
    document.body.innerHTML = `<h1 id="${el}">Sign up</h1>`;
    delete w.__cvlB;
    install();
    (0, eval)(bake(code, plan(el)));
    const textAtOnce = document.getElementById(el)!.textContent; // pre-paint: synchronous
    const b = w.__cvlB as { c?: number; s: Element; cfg: string; q: unknown[]; h: Array<[string, EventListener]> };
    const out = {
      textAtOnce,
      keys: Object.keys(b).filter((k) => k !== 'c').sort(),
      cfg: (JSON.parse(b.cfg) as { mask_paths: unknown }).mask_paths,
      shimTypes: b.h.map(([t]) => t),
      injected: injected().map((s) => s.replace(/\?v=\w+$/, '')),
    };
    for (const [t, fn] of b.h) removeEventListener(t, fn, true);
    return out;
  }

  it('carries the sentinel once and the engine', () => {
    expect(full.code.match(/__CVL_CONFIG__/g)).toHaveLength(1);
    expect(inputs(full.meta).some((f) => f.endsWith('src/swap.ts'))).toBe(true);
    expect(full.code).toContain('dom-mutator 0.7.0 (MIT)');
  });

  it('applies a baked swap before paint, hands over the full state, and loads main + picker only', () => {
    const got = observe(full.code, 'f1');
    expect(got.textAtOnce).toBe('Log in'); // synchronous: before the browser can paint the original
    expect(got.keys).toEqual(['cfg', 'h', 'q', 's']);
    expect(got.cfg).toEqual(['/a/*']); // mask_paths travels to the main tag
    expect((got.injected as string[]).map((u) => u.replace(/^https?:\/\/[^/]+/, ''))).toEqual(['/tracker-main.js']);
  });
});
