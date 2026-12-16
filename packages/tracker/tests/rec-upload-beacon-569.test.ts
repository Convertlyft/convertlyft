// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-569: a last upload past the keepalive budget (51 KB) goes by sendBeacon, whose answer is never seen; the
 * recorder reports that it did (`drop=beacon`, a warning on the server), once a page. One recorder per page: own file.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

/** The real bundle with the keepalive budget (`51 * 1024`) cut to 10 bytes: a page's text is masked and compresses,
 *  so a test page never fills 51 KB. */
function smallKeepalive(): string {
  const text = recBundle(8_388_608);
  expect(text.match(/51 \* 1024/g)).toHaveLength(1);
  return text.replace(/51 \* 1024/, '10');
}

describe('/rec.js reports a last upload handed to sendBeacon', () => {
  it('the big last upload goes by beacon as before, then one report says so', async () => {
    vi.useFakeTimers();
    const reports: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      if (url.includes('&drop=')) reports.push({ url, init });
      return Promise.resolve(new Response('', { status: 200 }));
    }));
    const beacons: Array<{ url: string; body: unknown }> = [];
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: vi.fn((url: string, body?: unknown) => { beacons.push({ url, body }); return true; }) });
    (0, eval)(smallKeepalive());
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => (fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length > 0);
    const p = document.createElement('p');
    p.textContent = 'the last change';
    document.body.appendChild(p);
    await vi.advanceTimersByTimeAsync(50);
    (w.__cvlRec as (m: string) => void)('stop');
    await until(() => reports.length > 0);
    expect(beacons).toHaveLength(1); // the last upload, by beacon as before
    expect(beacons[0]!.url).toBe('https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1');
    expect(beacons[0]!.body).toBeInstanceOf(Blob);
    expect(reports).toHaveLength(1);
    const report = new URL(reports[0]!.url);
    expect(reports[0]!.init.body).toBeUndefined();
    expect(Object.fromEntries(report.searchParams)).toMatchObject({ k: 'pk_x', s: 's-1', drop: 'beacon', status: '0', attempts: '1' });
    expect(Number(report.searchParams.get('bytes'))).toBe((beacons[0]!.body as Blob).size);
  }, 60_000);
});
