// @vitest-environment happy-dom
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUDGET, keepaliveBudget } from './keepalive-budget';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-780 Step 2 (owner, 7 Nov): a page's LAST upload that the browser refused or could not send is parked in this
 * tab's sessionStorage (`cvl_rp`) and sent on the next page, instead of being lost. Parked, it is reported as
 * `<reason>_parked`, once per body: the plain reason then means "not parked, lost on the spot" (the owner's three
 * figures), and `*_parked − late_delivered` is what was parked and never delivered. A trimmed last upload still goes
 * now without its playback; its FULL body is parked too (the later send overwrites the same object).
 */
const w = window as unknown as Record<string, unknown>;
const UPLOAD = 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1';
const parked = (): Array<{ i: string; u: string; b: string; t: number }> => JSON.parse(sessionStorage.getItem('cvl_rp') ?? '[]');
const drops = (s: ReturnType<typeof keepaliveBudget>['s']) => s.reports.map((r) => r.url.searchParams.get('drop'));
const start = () => (w.__cvlRecStart as (c: unknown) => void)({ upload: UPLOAD, sample: true, session: 's-1', decision: new Promise<string>(() => {}) });
const stop = () => (w.__cvlRec as (m: string) => void)('stop');
const change = (text: string) => { const p = document.createElement('p'); p.textContent = text; document.body.appendChild(p); };
afterEach(() => { sessionStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('/rec.js parks a last upload it could not send', () => {
  it('a last upload whose fetch is refused is parked whole, with its own upload URL, and reported network_parked', async () => {
    vi.useFakeTimers();
    let refuseLast = false;
    const { s } = keepaliveBudget(() => (refuseLast ? 'reject' : 200));
    (0, eval)(recBundle(8_388_608));
    start();
    await until(() => s.sent.length >= 1);
    change('the page\'s last stretch');
    await vi.advanceTimersByTimeAsync(20);
    refuseLast = true;
    stop();
    await until(() => s.reports.length > 0);
    expect(drops(s)).toEqual(['network_parked']);
    const last = s.sent.at(-1)!;
    expect(last.answer).toBe('reject');
    const p = parked();
    expect(p).toHaveLength(1);
    expect(p[0]!.u).toBe(last.url);
    expect(Buffer.from(p[0]!.b, 'base64')).toEqual(Buffer.from(last.body));
  }, 60_000);

  it('storage that refuses the write parks nothing, and the plain reason is reported, as before', async () => {
    vi.useFakeTimers();
    // A full or blocked sessionStorage: every write throws (happy-dom's own Storage is not reached through its prototype).
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => { throw new DOMException('quota', 'QuotaExceededError'); }, removeItem: () => {}, clear: () => {} });
    let refuseLast = false;
    const { s } = keepaliveBudget(() => (refuseLast ? 'reject' : 200));
    (0, eval)(recBundle(8_388_608));
    start();
    await until(() => s.sent.length >= 1);
    change('the page\'s last stretch');
    await vi.advanceTimersByTimeAsync(20);
    refuseLast = true;
    stop();
    await until(() => s.reports.length > 0);
    expect(drops(s)).toEqual(['network']);
    expect(parked()).toEqual([]);
  }, 60_000);

  it('a last upload over 51 KiB whose beacon is refused (the page\'s budget is full) is parked: beacon_refused_parked', async () => {
    vi.useFakeTimers();
    const { s, page } = keepaliveBudget(() => 200);
    (0, eval)(recBundle(8_388_608));
    start();
    await until(() => s.sent.length >= 1);
    const box = document.createElement('div');
    for (let i = 0; i < 140; i++) { const d = document.createElement('div'); d.className = `c${i} ${'x'.repeat(400)}`; box.appendChild(d); }
    document.body.appendChild(box);
    await vi.advanceTimersByTimeAsync(20);
    void page(BUDGET - 1_000, true).catch(() => {}); // the page holds nearly all of its 64 KiB
    stop();
    await until(() => s.reports.length > 0);
    expect(s.beacons.at(-1)!.queued).toBe(false);
    expect(drops(s)).toEqual(['beacon_refused_parked']);
    const p = parked();
    expect(p).toHaveLength(1);
    expect(p[0]!.u).toBe(UPLOAD);
    expect(Buffer.from(p[0]!.b, 'base64').byteLength).toBe(s.beacons.at(-1)!.size);
  }, 60_000);

  it('a trimmed last upload goes now without its playback, and its full body is parked: trimmed_parked', async () => {
    vi.useFakeTimers();
    const { s } = keepaliveBudget(() => 200);
    (0, eval)(recBundle(8_388_608));
    start();
    await until(() => s.sent.length >= 1);
    const first = s.sent.length;
    const box = document.createElement('div');
    for (let i = 0; i < 300; i++) { const d = document.createElement('div'); d.className = `ع${i} ${'مرحبا'.repeat(20)}`; box.appendChild(d); }
    document.body.appendChild(box);
    await vi.advanceTimersByTimeAsync(20);
    stop();
    await until(() => s.reports.length > 0 && s.sent.length > first);
    expect(drops(s)).toEqual(['trimmed_parked']);
    const sent = JSON.parse(gunzipSync(s.sent.at(-1)!.body).toString('utf8')) as { e: unknown[]; p?: unknown };
    expect(sent.p).toBeUndefined(); // the trimmed one went now
    const p = parked();
    expect(p).toHaveLength(1);
    const full = JSON.parse(gunzipSync(Buffer.from(p[0]!.b, 'base64')).toString('utf8')) as { e: unknown[]; p?: unknown[] };
    expect(full.p!.length).toBeGreaterThan(0); // the parked one has its playback
    expect(full.e).toEqual(sent.e); // same envelope: same page and sequence, so the same object on the server
    expect(Buffer.from(p[0]!.b, 'base64').byteLength).toBeGreaterThan(BUDGET);
  }, 60_000);

  // Review of #2332 (Ask Lead, MEDIUM): only the LAST upload parks. With no CompressionStream (older Safari) a hidden tab's
  // flush over 51 KiB is not recompressed and goes by beacon; refused, it is lost as before (beacon_refused), never parked,
  // so a page parks at most one body (one last upload a start).
  it('a leaving (not last) flush whose beacon is refused is not parked: beacon_refused, cvl_rp empty', async () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, 'CompressionStream');
    delete (globalThis as Record<string, unknown>).CompressionStream;
    try {
      expect('CompressionStream' in window).toBe(false);
      vi.useFakeTimers();
      const { s, page } = keepaliveBudget(() => 200);
      (0, eval)(recBundle(8_388_608));
      start();
      const box = document.createElement('div');
      for (let i = 0; i < 140; i++) { const d = document.createElement('div'); d.className = `h${i} ${'y'.repeat(400)}`; box.appendChild(d); }
      document.body.appendChild(box);
      await vi.advanceTimersByTimeAsync(20);
      void page(BUDGET - 1_000, true).catch(() => {}); // the page holds nearly all of its 64 KiB
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      await until(() => s.reports.length > 0);
      expect(s.beacons.at(-1)!.queued).toBe(false);
      expect(drops(s)).toEqual(['beacon_refused']);
      expect(parked()).toEqual([]);
    } finally {
      if (saved) Object.defineProperty(globalThis, 'CompressionStream', saved);
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    }
  }, 60_000);
});
