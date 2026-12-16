// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-569 (prod 1 Nov, 15:10–17:17Z: 89 pages in ~2,900 recordings): a hidden tab's flush built its body as stored
 * gzip (uncompressed) and, past the keepalive budget, handed it to sendBeacon, which refuses anything over 64 KB. That
 * stretch of the recording was gone. Now a flush that would not fit a beacon is compressed and sent on the ordinary
 * path: a hidden page is usually still alive (a tab switch). The page's last upload, when it unloads, keeps the sync
 * path (rec-upload-beacon-569.test.ts). Real budgets here: the burst below is well past 64 KB. One recorder per page.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('/rec.js: a hidden tab flush too big for a beacon', () => {
  it('is compressed and sent by fetch, not handed to a beacon that refuses it', async () => {
    vi.useFakeTimers();
    const uploads: Uint8Array[] = []; const reports: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      if (url.includes('&drop=')) reports.push(url);
      else uploads.push(init.body as Uint8Array);
      return Promise.resolve(new Response('', { status: 200 }));
    }));
    const beacons: number[] = [];
    // Over 64 KB a browser refuses the beacon: answer false, as Chrome does.
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: vi.fn((_u: string, b: Blob) => { beacons.push(b.size); return false; }) });
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => uploads.length > 0); // the first upload, on the ordinary path
    const first = uploads.length;
    // A burst far past 64 KB (class names are kept: they are not page text), then the tab is hidden before the timer.
    const box = document.createElement('div');
    for (let i = 0; i < 3000; i++) {
      const d = document.createElement('div');
      d.className = `cvl-burst-${i} a-long-enough-class-name-that-is-recorded-as-it-is`;
      box.appendChild(d);
    }
    document.body.appendChild(box);
    await vi.advanceTimersByTimeAsync(20);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => uploads.length > first || reports.length > 0);
    expect(reports.filter((r) => r.includes('drop=beacon_refused'))).toEqual([]);
    expect(beacons).toEqual([]);
    expect(uploads.length).toBe(first + 1);
    const body = uploads.at(-1)!;
    expect(body[0]).toBe(0x1f); // gzip
    expect(body[10]! & 0x06).not.toBe(0); // a compressed deflate block, not a stored one
    expect(body.length).toBeLessThan(64 * 1024);
  }, 60_000);
});
