// @vitest-environment happy-dom
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-499 S4 part b, on the real /rec.js: a sheet the server acked in this tab goes by name ("\u0001cvl-css:<sha256>",
 * #1889's marker), a 409 naming it is answered by resending that upload in full (the recorder keeps going), a `css:`
 * answer is remembered for the tab, and an upload the page may not live to see answered never names a sheet.
 */
const w = window as unknown as Record<string, unknown>;
const UPLOAD = 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1';
// ≥ 512 chars, nothing to trim at either end: the recorder sends a STYLE's text trimmed, and the server hashes what it got.
const sheet = (tag: string) => Array.from({ length: 30 }, () => `${tag} { color: rgb(1, 2, 3); margin: 0 auto; }`).join('\n');
const BIG = sheet('.gold-rings');
const LATER = sheet('.five-golden');
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const named = (h: string) => JSON.stringify(`\u0001cvl-css:${h}`);
const text = (b: unknown) => gunzipSync(b as Uint8Array).toString('utf8');

type Call = { url: string; body: string };
function server(answer: (n: number, body: string) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
    const body = init.body ? text(init.body) : '';
    calls.push({ url, body });
    return Promise.resolve(answer(calls.length, body));
  }));
  return calls;
}
function start(): void {
  (0, eval)(recBundle(8_388_608));
  (w.__cvlRecStart as (c: unknown) => void)({ upload: UPLOAD, sample: true, session: 's-1', decision: new Promise<string>(() => {}) });
}
function style(css: string): void {
  const s = document.createElement('style');
  s.textContent = css;
  document.head.appendChild(s);
}

beforeEach(() => { sessionStorage.clear(); document.head.innerHTML = ''; document.body.innerHTML = '<p>gold rings</p>'; });
afterEach(async () => {
  (w.__cvlRec as ((m: string) => void) | undefined)?.('stop');
  await vi.advanceTimersByTimeAsync(1_000);
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
  delete w.__cvlTriggers;
});

describe('/rec.js: stylesheets sent once a visit (CVL-499 S4 part b)', () => {
  it('a sheet this tab\'s server acked goes by its hash, not its text', async () => {
    vi.useFakeTimers();
    sessionStorage.setItem('cvl_css', JSON.stringify([sha(BIG)]));
    style(BIG);
    const calls = server(() => new Response('', { status: 200 }));
    start();
    await until(() => calls.some((c) => c.body.includes(named(sha(BIG)))) || calls.length > 2);
    const uploads = calls.filter((c) => !c.url.includes('&drop='));
    expect(uploads.some((c) => c.body.includes(named(sha(BIG)))), 'named').toBe(true);
    expect(uploads.some((c) => c.body.includes(JSON.stringify(BIG))), 'never in full').toBe(false);
  }, 60_000);

  it('a 409 naming it resends that upload in full, forgets the sheet, and the recorder keeps going', async () => {
    vi.useFakeTimers();
    sessionStorage.setItem('cvl_css', JSON.stringify([sha(BIG)]));
    style(BIG);
    const calls = server((_n, body) => (body.includes(named(sha(BIG))) ? new Response(sha(BIG), { status: 409 }) : new Response('', { status: 200 })));
    start();
    await until(() => calls.some((c) => c.body.includes(JSON.stringify(BIG))));
    const first = calls.findIndex((c) => c.body.includes(named(sha(BIG))));
    const resent = calls.findIndex((c) => c.body.includes(JSON.stringify(BIG)));
    expect(first, 'it named the sheet first').toBeGreaterThanOrEqual(0);
    expect(resent, 'then resent it in full').toBeGreaterThan(first);
    const seq = (b: string) => (JSON.parse(b) as { e: unknown[] }).e[1];
    expect(seq(calls[resent]!.body), 'the same upload (sequence)').toBe(seq(calls[first]!.body));
    expect(calls[resent]!.body.includes('\\u0001cvl-css:'), 'nothing named in the resend').toBe(false);
    expect(JSON.parse(sessionStorage.getItem('cvl_css')!)).toEqual([]);
    expect(calls.filter((c) => c.url.includes('&drop=')), 'no drop reported').toEqual([]);
    expect(w.__cvlTriggers ?? 0, 'the recorder was not stopped').toBe(0);
  }, 60_000);

  it('a css: answer is remembered for the tab', async () => {
    vi.useFakeTimers();
    style(BIG);
    const calls = server(() => new Response(`css:${sha(BIG)},${sha(LATER)}`, { status: 200 }));
    start();
    await until(() => calls.length > 0 && sessionStorage.getItem('cvl_css') !== null);
    expect(calls[0]!.body.includes(JSON.stringify(BIG)), 'the first time in full').toBe(true);
    expect(JSON.parse(sessionStorage.getItem('cvl_css')!)).toEqual([sha(BIG), sha(LATER)]);
  }, 60_000);

  it('a hidden tab\'s flush (the page may not live to read the answer) never names a sheet', async () => {
    vi.useFakeTimers();
    sessionStorage.setItem('cvl_css', JSON.stringify([sha(LATER)]));
    const calls = server(() => new Response('', { status: 200 }));
    start();
    await until(() => calls.length > 0);
    const before = calls.length;
    style(LATER);
    await vi.advanceTimersByTimeAsync(20);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => calls.length > before);
    const flush = calls.slice(before).filter((c) => !c.url.includes('&drop='));
    expect(flush.some((c) => c.body.includes(JSON.stringify(LATER))), 'the sheet went in full').toBe(true);
    expect(flush.some((c) => c.body.includes('\\u0001cvl-css:')), 'nothing named').toBe(false);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  }, 60_000);
});
