// @vitest-environment happy-dom
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-1075 (BL F1 on #2771): a page snapshot that comes AFTER the floor is set, on a page reached by an SPA route change
 * mid-visit, never waits on the 10 s floor. A new page's snapshot usually rides that page's first upload, which the
 * floor never holds. These are the two ways it misses that upload, one route change each:
 * 1. Recorded events over 1 MB (MaxFirstPayloadBytes): the page's first upload goes without them. The next upload must
 *    not wait on the floor: delay() keeps the floor off while a snapshot waits (discoverBytes > 0).
 * 2. A slow page walk: it yields, and the page's first upload goes meanwhile. An event the site sends while the walk
 *    waits books the next timer under the floor, just before the snapshot. queue() must bring that timer forward. The
 *    page is quiet after it: on a page that keeps changing, the next event over 200 ms after the booking also frees the
 *    snapshot (queue() resets a timer twice overdue for the 100 ms a snapshot waits), so only a quiet page pins it.
 */
const w = window as unknown as Record<string, unknown>;
const realTimeout = setTimeout; // taken before the timers are faked: the recorder compresses on real time
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); delete w.requestIdleCallback; });

/** The page keeps changing (a tick every 250 ms) for `ms`, or until `done`. */
async function changeFor(ms: number, from: number, done = (): boolean => false): Promise<void> {
  for (let n = 0; Date.now() - from < ms && !done(); n++) {
    const i = document.createElement('i');
    i.textContent = `tick ${n}`;
    document.body.appendChild(i);
    await vi.advanceTimersByTimeAsync(250);
    await new Promise((r) => realTimeout(r, 5));
  }
}

describe('/rec.js with a 10 s upload gap, on pages reached by a route change', () => {
  it('sends a new page snapshot without waiting on the floor: past 1 MB, and after a slow page walk', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    // The page's clock, which the recorder's walk reads to decide when to yield: a slow node puts it ahead.
    const pageNow = performance.now.bind(performance);
    let ahead = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => pageNow() + ahead);
    // A busy page: the idle moment a yielding walk waits for comes 150 ms later.
    w.requestIdleCallback = (cb: (d: { didTimeout: boolean; timeRemaining: () => number }) => void) =>
      setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 30 }), 150);
    const at: number[] = [];
    const bodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init?: { body?: unknown }) => {
      if (!url.includes('&drop=')) {
        at.push(Date.now());
        bodies.push(init?.body ? gunzipSync(init.body as Uint8Array).toString('utf8') : '');
      }
      return Promise.resolve(new Response(url.includes('&drop=') ? '' : 'gap:10000', { status: 200 })); // the server's trial line
    }));
    const envelope = (i: number): unknown[] => JSON.parse(bodies[i]!).e;
    // A page's first upload is sequence 1. The previous page's last upload already carries the new address.
    const firstOf = (path: string): number => bodies.findIndex((_, i) => String(envelope(i)[11]).endsWith(path) && envelope(i)[1] === 1);
    const carries = (text: string): number => bodies.findIndex((b) => b.includes(text));
    // When an upload was built, on its page's clock (ms from the page's start): its envelope's start + duration. Taken
    // before the gzip, which runs on real time, so a busy machine does not move it.
    const builtAt = (i: number): number => Number(envelope(i)[2]) + Number(envelope(i)[3]);
    document.body.innerHTML = '<p>the first page</p>';
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({ upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1' });
    await until(() => at.length > 0);
    await changeFor(12_000, at[0]!); // answered gap:10000 from the first upload on: the floor is set

    // 1. A next page whose recorded snapshot is over 1 MB.
    history.pushState({}, '', '/catalogue');
    document.body.innerHTML = '<h1>the big page</h1>' + Array.from({ length: 12_000 }, (_, i) =>
      `<div class="cvl-item-${i} a-long-enough-class-name-recorded-as-it-is-on-the-big-page"></div>`).join('');
    await changeFor(60_000, Date.now(), () => carries('the big page') >= 0);
    const big = carries('the big page');
    expect(firstOf('/catalogue')).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(firstOf('/catalogue')); // the page's first upload went without it
    // Under the floor it would wait for the early upload (5 s after the first) or the 10 s mark.
    expect(builtAt(big)).toBeLessThan(3_000);

    // 2. A next page whose walk yields at a slow node, and that is quiet after it.
    await changeFor(12_000, at.at(-1)!);
    history.pushState({}, '', '/account');
    document.body.innerHTML = '<h2>the slow page</h2><section id="widget"></section>';
    let walked = false;
    Object.defineProperty(document.getElementById('widget')!, 'firstChild', {
      configurable: true,
      get: () => {
        if (!walked) {
          walked = true;
          ahead += 100; // walking past it takes 100 ms: the walk yields
          // While the walk waits, the site sends an event (the first upload has gone at 100 ms; the walk resumes at 150).
          setTimeout(() => (w.__cvlRec as (...a: string[]) => void)('event', 'cvl_test_ready', '1'), 140);
        }
        return null;
      },
    });
    await until(() => carries('the slow page') >= 0, 30_000);
    const snap = carries('the slow page');
    expect(walked).toBe(true);
    expect(firstOf('/account')).toBeGreaterThan(big);
    expect(snap).toBeGreaterThan(firstOf('/account')); // the page's first upload went while the walk waited
    expect(carries('cvl_test_ready')).toBeGreaterThan(firstOf('/account'));
    // The event booked a 10 s timer just before the snapshot: without the bring-forward the snapshot waits for it.
    expect(builtAt(snap)).toBeLessThan(2_000);
  }, 120_000);
});
