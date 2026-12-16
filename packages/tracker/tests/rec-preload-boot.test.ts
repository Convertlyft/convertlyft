// @vitest-environment happy-dom
/**
 * CVL-388 (every visit recorded): the boot preloads /rec.js beside the main tag when the keyed tag says the site
 * records (`rec`, baked by the serve route) or this visitor's cached answer does — so the recorder no longer
 * downloads only after the main tag and the config answer. A preload only fetches; the replay lane decides.
 */
import { gzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSync } from 'esbuild';

const SRC = resolve(process.cwd(), 'packages/tracker/src');
const KEY = 'pk_rec_preload';
const V = { '/tracker-main.js': 'aaaaaaaaaa', '/picker.js': 'bbbbbbbbbb', '/swap.js': 'cccccccccc', '/rec.js': 'dddddddddd' };
const REC = 'https://convertlyft.example/rec.js?v=dddddddddd';
const lite = (cfg: string) => buildSync({
  entryPoints: [resolve(SRC, 'boot-lite.ts')], bundle: true, minify: true, format: 'iife', target: 'es2017',
  write: false, define: { __CVL_V__: JSON.stringify(V) },
}).outputFiles[0]!.text.replace(/["']__CVL_CONFIG__["']/, JSON.stringify(cfg));

const w = window as unknown as Record<string, unknown>;
const preloads = (): string[] => Array.from(document.head.querySelectorAll('link[rel="preload"]')).map((l) => l.getAttribute('href') || '');
function run(cfg: string, attrs = ''): void {
  document.head.insertAdjacentHTML('beforeend', `<script src="https://convertlyft.example/k/${KEY}/tracker.js" data-workspace-key="${KEY}"${attrs}></script>`);
  (0, eval)(lite(cfg));
}

beforeEach(() => {
  (window as unknown as { happyDOM: { setURL: (u: string) => void } }).happyDOM.setURL('https://shop.example/');
  (window as unknown as { happyDOM: { settings: { disableJavaScriptFileLoading: boolean } } }).happyDOM.settings.disableJavaScriptFileLoading = true;
  document.head.innerHTML = '';
  localStorage.clear();
});
afterEach(() => {
  const b = w.__cvlB as { h?: Array<[string, EventListener]> } | undefined;
  for (const [t, fn] of b?.h ?? []) removeEventListener(t, fn, true);
  delete w.__cvlB;
});

describe('the boot preloads the recorder for a recording site', () => {
  it('when the keyed tag says the site records', () => {
    run(JSON.stringify({ rec: true }));
    expect(preloads()).toEqual([REC]);
  });
  it('when this visitor’s cached answer says it records, and not when that answer is paused', () => {
    localStorage.setItem(`cvl_cfg_${KEY}`, JSON.stringify({ at: 1, v: { replayOn: true, recorder: 'rec', replayState: 'on' } }));
    run('__CVL_CONFIG__');
    expect(preloads()).toEqual([REC]);
    document.head.innerHTML = '';
    delete w.__cvlB;
    localStorage.setItem(`cvl_cfg_${KEY}`, JSON.stringify({ at: 1, v: { replayOn: true, recorder: 'rec', replayState: 'paused' } }));
    run('__CVL_CONFIG__');
    expect(preloads()).toEqual([]);
  });
  it('never for a site that does not record, or one whose snippet says data-cvl-replay="false"', () => {
    run(JSON.stringify({ ecommerce: true }));
    expect(preloads()).toEqual([]);
    document.head.innerHTML = '';
    delete w.__cvlB;
    run(JSON.stringify({ rec: true }), ' data-cvl-replay="false"');
    expect(preloads()).toEqual([]);
  });
  it('the lite boot stays inside its 1.5 KB gzip budget', () => {
    expect(gzipSync(lite('__CVL_CONFIG__')).byteLength).toBeLessThanOrEqual(1536);
  });
});
