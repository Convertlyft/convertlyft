// @vitest-environment happy-dom
import { resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { beforeAll, describe, expect, it } from 'vitest';
import { elKey, hash, inElement, spot } from '../src/el-hash';

/**
 * F1 (SPEED-SCALE-BUILD) — the element key heatmaps and replays share. The main tag computes it
 * for the one element clicked; the recorder computes it while it walks the page. They must be
 * the same string, or a heatmap hotspot cannot open the replays behind it. So the check runs the
 * recorder's own discovery code (tests/fixtures/rec-hash-entry.js) on the same page and compares.
 */

const ROOT = process.cwd();
let bundle = '';
beforeAll(() => {
  const r = buildSync({ entryPoints: [resolve(ROOT, 'packages/tracker/tests/fixtures/rec-hash-entry.js')], bundle: true, write: false, format: 'iife', target: 'es2017' });
  bundle = r.outputFiles[0]!.text;
});

const PAGE = `
  <div id="app">
    <header class="site-header"><nav>
      <a class="nav-link" href="/a">A</a><a class="nav-link active" href="/b">B</a><a href="/c">C</a>
    </nav></header>
    <main>
      <section class="card"><button class="btn btn-primary">Pay</button></section>
      <section class="card"><span>x</span><button class="btn btn-primary">Pay again</button></section>
      <ul><li>one</li><li>two <b>bold</b></li></ul>
      <div id="item-123"><p class="x9">p</p><p>q</p></div>
      <svg width="10" height="10"><circle class="dot" r="4"></circle></svg>
    </main>
  </div>`;

const TARGETS = ['a.nav-link', 'a.active', 'a[href="/c"]', 'section:nth-of-type(2) button', 'li:nth-of-type(2) b', 'p.x9', 'p:not(.x9)', 'circle', 'section:nth-of-type(1)', 'header'];

describe('the main tag and the recorder name an element the same way', () => {
  it('matches the key the recorder gives the same element', () => {
    document.body.innerHTML = PAGE;
    // eslint-disable-next-line no-new-func
    new Function(bundle)();
    const recKey = (window as unknown as { __recKeys: () => (el: Element) => string | null }).__recKeys();
    for (const sel of TARGETS) {
      const el = document.querySelector(sel)!;
      expect(elKey(el), sel).toMatch(/^[0-9a-z]+\.[0-9a-z]+$/);
      expect(elKey(el), sel).toBe(recKey(el));
    }
  });

  it('the key does not depend on the screen: the same element at 390 and 1280 px', () => {
    document.body.innerHTML = PAGE;
    const el = document.querySelector('section:nth-of-type(2) button')!;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    const phone = elKey(el);
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
    expect(elKey(el)).toBe(phone);
    // Two look-alike buttons are two keys.
    expect(elKey(document.querySelector('section:nth-of-type(1) button')!)).not.toBe(phone);
  });

  it('the heatmap lane hands it to the main tag', async () => {
    await import('../src/heatmap');
    expect((globalThis as unknown as { __cvlSpot?: unknown }).__cvlSpot).toBe(spot);
  });

  it('hash is Clarity\'s', () => {
    // Pinned so a "harmless" tidy of the port cannot silently fork the key.
    expect(hash('')).toBe((5381 + 5381 * 11579).toString(36));
  });

  it('the position inside the element is out of 32767, walking up when the click falls outside', () => {
    document.body.innerHTML = '<div id="box"><span id="in">t</span></div>';
    const box = document.getElementById('box')!;
    const span = document.getElementById('in')!;
    box.getBoundingClientRect = () => ({ left: 100, top: 200, width: 200, height: 100 }) as DOMRect;
    span.getBoundingClientRect = () => ({ left: 100, top: 200, width: 10, height: 10 }) as DOMRect;
    expect(inElement(span, 105, 205)).toEqual([16383, 16383]);
    expect(inElement(span, 200, 250)).toEqual([16383, 16383]); // outside the span: measured on the div
    expect(inElement(span, 0, 0)).toEqual([0, 0]);
  });
});
