// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepaliveBudget, type Answer } from './keepalive-budget';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-780 Step 2: the next page of the same tab sends what the last one parked (sessionStorage `cvl_rp`), after the
 * page's own load and an idle moment (review R4: never in the customer's page start), each body to ITS OWN upload URL
 * with `&late=1` (R3: the server stores it at the path its envelope names, so it overwrites, never adds). Removed on a
 * 2xx, a 4xx or END; kept on a 5xx or a network failure, for the next page; past 30 minutes, removed unsent. A restart
 * (a bfcache pageshow restarts the recorder) drains too. One drain at a time; a stopped recorder never drains.
 */
const w = window as unknown as Record<string, unknown>;
const UPLOAD = 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1';
const OLD = 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-0';
const parked = (): Array<{ i: string; u: string; b: string; t: number }> => JSON.parse(sessionStorage.getItem('cvl_rp') ?? '[]');
const seed = (entries: Array<{ i: string; u: string; b: string; t: number }>) => sessionStorage.setItem('cvl_rp', JSON.stringify(entries));
const body = (text: string) => Buffer.from(text).toString('base64');
const start = () => (w.__cvlRecStart as (c: unknown) => void)({ upload: UPLOAD, sample: true, session: 's-1', decision: new Promise<string>(() => {}) });
const stop = () => (w.__cvlRec as (m: string) => void)('stop');
const late = (s: ReturnType<typeof keepaliveBudget>['s']) => s.sent.filter((x) => x.url.endsWith('&late=1'));
afterEach(() => { try { stop(); } catch { /* none started */ } sessionStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function page(answerLate: Answer, entries: Array<{ i: string; u: string; b: string; t: number }>) {
  vi.useFakeTimers();
  seed(entries);
  const { s } = keepaliveBudget((_n, _b, url) => (url.endsWith('&late=1') ? answerLate : 200));
  (0, eval)(recBundle(8_388_608));
  start();
  return s;
}

describe('/rec.js sends what the last page parked', () => {
  it('after load and an idle moment, each body goes to its own URL with &late=1; a 200 removes it', async () => {
    const s = await page(200, [{ i: 'a', u: OLD, b: body('page zero, its last upload'), t: Date.now() }]);
    expect(late(s)).toEqual([]); // not in the page's own start
    await vi.advanceTimersByTimeAsync(6_000);
    await until(() => late(s).length >= 1);
    expect(late(s).map((x) => x.url)).toEqual([`${OLD}&late=1`]);
    expect(Buffer.from(late(s)[0]!.body).toString()).toBe('page zero, its last upload');
    expect(late(s)[0]!.keepalive).toBe(false); // the page is alive: an ordinary fetch
    await vi.advanceTimersByTimeAsync(10);
    expect(parked()).toEqual([]);
  }, 60_000);

  it('a 503 or a network failure keeps it for the next page; a 400 removes it', async () => {
    for (const [answer, kept] of [[503, true], ['reject', true], [400, false]] as const) {
      const s = await page(answer, [{ i: 'a', u: OLD, b: body('x'), t: Date.now() }]);
      await vi.advanceTimersByTimeAsync(6_000);
      await until(() => late(s).length >= 1);
      await vi.advanceTimersByTimeAsync(10);
      expect(parked().length, String(answer)).toBe(kept ? 1 : 0);
      stop();
      sessionStorage.clear();
      vi.unstubAllGlobals();
    }
  }, 60_000);

  it('past 30 minutes it is removed unsent; a fresh one beside it still goes', async () => {
    const s = await page(200, [
      { i: 'old', u: OLD, b: body('stale'), t: Date.now() - 31 * 60_000 },
      { i: 'new', u: OLD, b: body('fresh'), t: Date.now() },
    ]);
    await vi.advanceTimersByTimeAsync(6_000);
    await until(() => late(s).length >= 1);
    await vi.advanceTimersByTimeAsync(10);
    expect(late(s).map((x) => Buffer.from(x.body).toString())).toEqual(['fresh']);
    expect(parked()).toEqual([]);
  }, 60_000);

  it('a restart (a bfcache pageshow) drains once; a second start sends nothing twice', async () => {
    const s = await page(200, [{ i: 'a', u: OLD, b: body('once'), t: Date.now() }]);
    await vi.advanceTimersByTimeAsync(6_000);
    await until(() => late(s).length >= 1);
    window.dispatchEvent(new Event('pageshow')); // the recorder restarts
    await vi.advanceTimersByTimeAsync(6_000);
    expect(late(s)).toHaveLength(1);
  }, 60_000);

  it('a stopped recorder never drains', async () => {
    const s = await page(200, [{ i: 'a', u: OLD, b: body('kept'), t: Date.now() }]);
    stop();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(late(s)).toEqual([]);
    expect(parked()).toHaveLength(1);
  }, 60_000);

  // Review R1: the unit is a BODY on both sides, so `*_parked − late_delivered` holds. Two pages each park their last
  // upload: two `_parked` reports (not one a tab), and the third page sends both, two late sends.
  it('each parked body is reported once and sent once: two pages, two _parked, two late sends', async () => {
    vi.useFakeTimers();
    let refuseLast = false;
    const { s } = keepaliveBudget((_n, _b, url) => (url.endsWith('&late=1') ? 200 : refuseLast ? 'reject' : 200));
    for (const text of ['page one', 'page two']) {
      refuseLast = false;
      (0, eval)(recBundle(8_388_608));
      start();
      await until(() => s.sent.length >= 1);
      const p = document.createElement('p');
      p.textContent = text;
      document.body.appendChild(p);
      await vi.advanceTimersByTimeAsync(20);
      refuseLast = true;
      stop();
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(s.reports.map((r) => r.url.searchParams.get('drop'))).toEqual(['network_parked', 'network_parked']);
    expect(parked()).toHaveLength(2);
    refuseLast = false;
    (0, eval)(recBundle(8_388_608));
    start();
    await vi.advanceTimersByTimeAsync(6_000);
    await until(() => late(s).length >= 2);
    await vi.advanceTimersByTimeAsync(10);
    expect(late(s)).toHaveLength(2);
    expect(parked()).toEqual([]);
  }, 60_000);
});
