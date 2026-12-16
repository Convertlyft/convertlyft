// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-1075: the 10 s floor holds back only the timer. A page that changes a lot still uploads early once 32 KB waits
 * and 5 s have passed (CVL-569), so no body grows toward the split line (1,792 KiB) and what is left when the page
 * goes away still fits the keepalive budget, as today.
 */
const w = window as unknown as Record<string, unknown>;
const realTimeout = setTimeout; // taken before the timers are faked: the recorder compresses on real time
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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

describe('/rec.js with a 10 s upload gap on a busy page', () => {
  it('still uploads early past 32 KB, every 5 s at most, and every body stays small', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const at: number[] = [];
    const sizes: number[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init?: { body?: Blob | ArrayBuffer | string }) => {
      if (!url.includes('&drop=')) {
        at.push(Date.now());
        const b = init?.body;
        sizes.push(typeof b === 'string' ? b.length : b instanceof Blob ? b.size : (b as ArrayBuffer | undefined)?.byteLength ?? 0);
      }
      return Promise.resolve(new Response(url.includes('&drop=') ? '' : 'gap:10000', { status: 200 })); // the server's trial line
    }));
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({ upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1' });
    await until(() => at.length > 0);
    const before = at.length;
    let prev: HTMLElement | null = null;
    for (let n = 0; n < 160; n++) { // 40 s, ~32 KB of playback a second
      prev?.remove();
      prev = burst(n);
      await vi.advanceTimersByTimeAsync(250);
      await new Promise((r) => realTimeout(r, 5));
    }
    const sent = at.length - before;
    expect(sent).toBeGreaterThan(4); // more than the floor alone (4 in 40 s): the early upload still runs
    expect(sent).toBeLessThanOrEqual(40_000 / 5_000 + 2);
    expect(Math.max(...sizes)).toBeLessThan(1792 * 1024);
  }, 120_000);
});
