// @vitest-environment happy-dom
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-1075 (owner 4 Dec, Vercel cost fix 2): the server's `gap:10000` answer line (a site in the trial, a visit in
 * its arm) puts a FLOOR under the recorder's schedule from its second upload on: the first upload still goes at once (the server starts or ENDs the recording on it), then at
 * most one timed upload every 10 s. Leaving the tab still sends what waits at once (E4 flush), so a closing tab loses
 * no more than today. Only when the recorder sends changes, never what it records.
 */
const w = window as unknown as Record<string, unknown>;
const realTimeout = setTimeout; // taken before the timers are faked: the recorder compresses on real time
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

async function changeFor(ms: number, from: number): Promise<void> {
  for (let n = 0; Date.now() - from < ms; n++) {
    const i = document.createElement('i');
    i.textContent = `tick ${n}`;
    document.body.appendChild(i);
    await vi.advanceTimersByTimeAsync(250);
    await new Promise((r) => realTimeout(r, 5));
  }
}

describe('/rec.js with a 10 s upload gap', () => {
  it('sends the first upload at once, then at most one every 10 s; a hidden tab still flushes at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const at: number[] = [];
    const bodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init?: { body?: unknown }) => {
      if (!url.includes('&drop=')) {
        at.push(Date.now());
        bodies.push(init?.body ? gunzipSync(init.body as Uint8Array).toString('utf8') : '');
      }
      return Promise.resolve(new Response(url.includes('&drop=') ? '' : 'gap:10000', { status: 200 })); // the server's trial line
    }));
    document.body.innerHTML = '<p>gold rings under the floor</p>';
    (0, eval)(recBundle(8_388_608));
    const start = Date.now();
    (w.__cvlRecStart as (c: unknown) => void)({ upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1' });
    await until(() => bodies.some((b) => b.includes('gold rings under the floor')), 5_000);
    expect(at[0]! - start).toBeLessThan(2_000); // the first upload is not held back
    // Nor is the page's snapshot, whichever upload carries it: a visit that leaves in its first seconds is recorded as today.
    const snap = bodies.findIndex((b) => b.includes('gold rings under the floor'));
    expect(snap).toBeGreaterThanOrEqual(0);
    expect(at[snap]! - start).toBeLessThan(2_000);
    const t0 = at[0]!;
    await changeFor(31_000, t0);
    // Today's schedule sends ~8 uploads in these 31 s; the floor allows the first, the snapshot's (when it is its own
    // upload) and the timer at 10, 20 and 30 s.
    expect(at.length).toBeGreaterThanOrEqual(3);
    expect(at.length).toBeLessThanOrEqual(5);
    // Leaving: the tab goes hidden 4 s after an upload; what waits goes now, not at the next 10 s mark.
    await changeFor(4_000, at.at(-1)!);
    const before = at.length;
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => at.length > before, 2_000);
    expect(at.length).toBe(before + 1);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  }, 120_000);
});
