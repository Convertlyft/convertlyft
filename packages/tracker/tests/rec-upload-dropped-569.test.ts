// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-569: the recorder reports an upload it gives up, once per reason a page, to its own endpoint as a beacon with no
 * body (upload.ts dropped()): `drop=<reason>` and its numbers, with the endpoint's k and s only. Measured on the real
 * /rec.js. Retries, sizes and the 4xx stop are unchanged (rec-upload-backoff.test.ts).
 */
const w = window as unknown as Record<string, unknown>;
afterEach(async () => {
  (w.__cvlRec as ((m: string) => void) | undefined)?.('stop');
  await vi.advanceTimersByTimeAsync(1_000);
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('/rec.js reports an upload it gives up', () => {
  it('a 5xx after the last retry, then a 4xx: one report each, never the visitor\'s v', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    let status = 503;
    const sends: string[] = [];
    const reports: string[] = [];
    vi.stubGlobal('fetch', vi.fn((u: string, init: RequestInit) => {
      if (u.includes('&drop=')) {
        reports.push(u);
        expect(init).toMatchObject({ method: 'POST', keepalive: true, credentials: 'omit' });
        expect(init.body).toBeUndefined();
        return Promise.resolve(new Response('', { status: 204 }));
      }
      sends.push(u);
      return Promise.resolve(new Response('', { status }));
    }));
    const p = document.createElement('p');
    p.textContent = 'gold rings';
    document.body.appendChild(p);
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1&m=all&v=visitor-9', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => sends.length > 0);
    await vi.advanceTimersByTimeAsync(300_000); // the first upload's three retries, and later uploads failing too
    p.textContent = 'gold rings, and more';
    await until(() => reports.length > 0);
    expect(reports).toHaveLength(1); // every upload failed; one report for the reason
    const retries = new URL(reports[0]!);
    expect(retries.origin + retries.pathname).toBe('https://convertlyft.test/api/replay/rec');
    expect(Object.fromEntries(retries.searchParams)).toMatchObject({ k: 'pk_x', s: 's-1', drop: 'retries', status: '503', attempts: '4' });
    expect(Number(retries.searchParams.get('bytes'))).toBeGreaterThan(0);
    expect(Number(retries.searchParams.get('ms'))).toBeGreaterThanOrEqual(42_000); // 2 s + 8 s + 32 s

    status = 400;
    p.textContent = 'a new line';
    await until(() => reports.length > 1, 120_000);
    expect(reports).toHaveLength(2);
    // The 400 may land on a retry of an upload already failing, so its attempt is not always the first.
    expect(Object.fromEntries(new URL(reports[1]!).searchParams)).toMatchObject({ drop: 'refused', status: '400' });
    for (const r of reports) expect(r).not.toMatch(/[?&](v|m)=|visitor-9/);
  }, 60_000);
});
