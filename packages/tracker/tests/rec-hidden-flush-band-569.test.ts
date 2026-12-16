// @vitest-environment happy-dom
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-569 (review of #2061): a hidden tab's flush between the keepalive budget (51 KB) and the beacon cap (64 KB) went
 * by sendBeacon too, and on that same visibilitychange the heatmap's beacon draws on the page's one 64 KB quota first
 * (heatmap.ts), so it could be refused all the same. Past the keepalive budget the flush is compressed now and sent by
 * fetch. The beacon answers false here, as it does with the quota already taken. One recorder per page: own file.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('/rec.js: a hidden tab flush between 51 KB and 64 KB', () => {
  it('is compressed and sent by fetch, not handed to a beacon', async () => {
    vi.useFakeTimers();
    const uploads: Uint8Array[] = []; const reports: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      if (url.includes('&drop=')) reports.push(url);
      else uploads.push(init.body as Uint8Array);
      return Promise.resolve(new Response('', { status: 200 }));
    }));
    const beacons: number[] = [];
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: vi.fn((_u: string, b: Blob) => { beacons.push(b.size); return false; }) });
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => uploads.length > 0);
    const first = uploads.length;
    const box = document.createElement('div');
    for (let i = 0; i < 690; i++) {
      const d = document.createElement('div');
      d.className = `cvl-band-${i} a-long-enough-class-name-recorded-as-it-is`;
      box.appendChild(d);
    }
    document.body.appendChild(box);
    await vi.advanceTimersByTimeAsync(20);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    await until(() => uploads.length > first || reports.length > 0);
    expect(reports.filter((r) => r.includes('drop=beacon'))).toEqual([]);
    expect(beacons).toEqual([]);
    expect(uploads.length).toBe(first + 1);
    const body = uploads.at(-1)!;
    expect(body[10]! & 0x06).not.toBe(0); // compressed, not stored
    const raw = gunzipSync(body).length; // what the stored body would have carried
    expect(raw).toBeGreaterThan(51 * 1024);
    expect(raw).toBeLessThan(64 * 1024);
  }, 60_000);
});
