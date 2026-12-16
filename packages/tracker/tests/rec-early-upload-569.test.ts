// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-569: a page that changes a lot uploads early, once 32 KB of playback waits and 5 s have passed since the last
 * upload, so what is left when the page goes away fits a beacon and the page's shared keepalive budget (the tracker's
 * and the heatmap's own pagehide sends draw on it too: prod 1 Nov, 95 pages lost their last upload that way). Never
 * more often than every 5 s: the server allows 120 uploads a minute a session (rec-early-upload-pins-569.test.ts).
 * The timer's gap is stretched to its 30 s cap here, so only the early upload can send in between. One recorder per page.
 */
const w = window as unknown as Record<string, unknown>;
const realTimeout = setTimeout; // taken before the timers are faked: the recorder compresses on real time
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function bundle(): string {
  const text = recBundle(8_388_608);
  expect(text.match(/delay: 1 \* 1e3 \/\* Second \*\//g)).toHaveLength(1);
  return text.replace(/delay: 1 \* 1e3 \/\* Second \*\//, 'delay: 6e5'); // timed uploads at the 30 s cap
}

/** About 8 KB of new playback: 100 nodes whose class names are recorded as they are. */
function burst(n: number): HTMLElement {
  const box = document.createElement('div');
  for (let i = 0; i < 100; i++) {
    const d = document.createElement('div');
    d.className = `cvl-burst-${n}-${i} a-long-enough-class-name-recorded-as-it-is`;
    box.appendChild(d);
  }
  document.body.appendChild(box);
  return box;
}

describe('/rec.js uploads early when a lot is waiting', () => {
  it('sends past 32 KB once 5 s have passed, before the timer; never more than every 5 s', async () => {
    // performance too: the recorder's clock (core/time.ts) reads performance.now().
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const at: number[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (!url.includes('&drop=')) at.push(Date.now());
      return Promise.resolve(new Response('', { status: 200 }));
    }));
    (0, eval)(bundle());
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => at.length > 0);
    const t0 = at[0]!;
    await vi.advanceTimersByTimeAsync(6_000);
    expect(at).toHaveLength(1); // nothing new to send yet
    // Review of #2061: under the 32 KB line nothing goes early (a ticking element would otherwise send every 5 s).
    burst(999); // ~8 KB
    for (let i = 0; i < 20; i++) { await vi.advanceTimersByTimeAsync(500); await new Promise((r) => realTimeout(r, 5)); }
    expect(at).toHaveLength(1); // still waiting for the timer, 16 s in
    for (let n = 0; n < 6; n++) burst(n); // ~48 KB of playback (each burst records ~8 KB)
    await until(() => at.length > 1, 20_000);
    expect(at).toHaveLength(2); // early: the timer would wait until 30 s
    expect(at[1]! - t0).toBeLessThan(25_000); // well before the 30 s timer
    // A page that never stops changing: a burst every 250 ms (~32 KB a second) for 60 s. Early uploads start 5 s apart
    // at most, so the minute carries at most 12 of them plus the timer's 2 (the fetch times move with the real-time
    // compression, so the count is what is pinned, not each gap).
    const before = at.length;
    let prev: HTMLElement | null = null;
    for (let n = 6; n < 246; n++) {
      prev?.remove();
      prev = burst(n);
      await vi.advanceTimersByTimeAsync(250);
      await new Promise((r) => realTimeout(r, 5));
    }
    const inMinute = at.length - before;
    expect(inMinute).toBeGreaterThanOrEqual(8); // it does send early all along
    expect(inMinute).toBeLessThanOrEqual(60_000 / 5_000 + 2); // ≤ 14, far under the server's 120 a minute
  }, 120_000);
});
