// @vitest-environment happy-dom
/**
 * Shopify epic, owner ruling D3 (2026-10-15): on Shopify only, the tag waits
 * for Shopify's consent decision before the main tag (which mints identity and
 * sends) is loaded. The Shopify app's theme embed opts in with
 * data-cvl-consent="shopify"; every other install is unchanged (the 08-14
 * rule, test 111). The boot still buffers in memory and still runs swaps.
 */
import { gzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildSync } from 'esbuild';

const SRC = resolve(process.cwd(), 'packages/tracker/src');
const KEY = 'pk_shopify_consent';
const V = { '/tracker-main.js': 'aaaaaaaaaa', '/picker.js': 'bbbbbbbbbb', '/swap.js': 'cccccccccc' };
let lite = '';

beforeAll(() => {
  lite = buildSync({
    entryPoints: [resolve(SRC, 'boot-lite.ts')], bundle: true, minify: true, format: 'iife', target: 'es2017',
    write: false, define: { __CVL_V__: JSON.stringify(V) },
  }).outputFiles[0]!.text;
});

const w = window as unknown as Record<string, unknown>;
const MAIN = 'https://convertlyft.example/tracker-main.js?v=aaaaaaaaaa';
const injected = (): string[] =>
  Array.from(document.head.querySelectorAll('script[src]')).map((s) => s.getAttribute('src') || '').filter((s) => !s.includes('/k/'));

function install(consent: string | null): void {
  const attr = consent ? ` data-cvl-consent="${consent}"` : '';
  document.head.insertAdjacentHTML('beforeend', `<script src="https://convertlyft.example/k/${KEY}/tracker.js" data-workspace-key="${KEY}"${attr}></script>`);
}

/* [removed when published: a note that named a real site or a private business detail] */
function shopify(allowed: boolean, opts: { loadError?: boolean } = {}) {
  const privacy = { analyticsProcessingAllowed: () => allowed };
  w.Shopify = {
    loadFeatures: (_features: unknown, cb: (error?: unknown) => void) => {
      if (!opts.loadError) (w.Shopify as { customerPrivacy?: unknown }).customerPrivacy = privacy;
      cb(opts.loadError ? new Error('load failed') : undefined);
    },
  };
  return privacy;
}

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL('https://shop.example/');
  (window as unknown as { happyDOM: { settings: { disableJavaScriptFileLoading: boolean } } }).happyDOM.settings.disableJavaScriptFileLoading = true;
  document.head.innerHTML = '';
});
afterEach(() => {
  const b = w.__cvlB as { h?: Array<[string, EventListener]> } | undefined;
  for (const [t, fn] of b?.h ?? []) removeEventListener(t, fn, true);
  delete w.__cvlB;
  delete w.Shopify;
});

describe('data-cvl-consent="shopify"', () => {
  it('loads the main tag at once when Shopify says analytics is allowed', () => {
    shopify(true);
    install('shopify');
    (0, eval)(lite);
    expect(injected()).toEqual([MAIN]);
  });

  it('holds the main tag while analytics is not allowed, and loads it when the visitor consents', () => {
    shopify(false);
    install('shopify');
    (0, eval)(lite);
    expect(injected()).toEqual([]);
    expect(w.__cvlB).toBeDefined(); // still buffering in memory, sending nothing

    document.dispatchEvent(new CustomEvent('visitorConsentCollected', { detail: { analyticsAllowed: false } }));
    expect(injected()).toEqual([]);
    document.dispatchEvent(new CustomEvent('visitorConsentCollected', { detail: { analyticsAllowed: true } }));
    expect(injected()).toEqual([MAIN]);
    document.dispatchEvent(new CustomEvent('visitorConsentCollected', { detail: { analyticsAllowed: true } }));
    expect(injected()).toEqual([MAIN]); // once
  });

  it('fails closed: no Shopify consent API, or it cannot load, means no main tag', () => {
    install('shopify');
    (0, eval)(lite);
    expect(injected()).toEqual([]);

    document.head.innerHTML = '';
    delete w.__cvlB;
    shopify(true, { loadError: true });
    install('shopify');
    (0, eval)(lite);
    expect(injected()).toEqual([]);
  });

  it('changes nothing for every other install (the 08-14 rule)', () => {
    shopify(false);
    install(null);
    (0, eval)(lite);
    expect(injected()).toEqual([MAIN]);
  });

  it('keeps the lite boot inside its 1.5 KB gzip budget', () => {
    expect(gzipSync(lite).byteLength).toBeLessThanOrEqual(1536);
  });
});
