// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-569 (owner, 7 Nov: chase the 504s): visitors' browsers report 504s from /api/replay/rec that neither the function
 * nor Vercel's request log ever answered, and a Vercel-made error carries no CORS header a page could read. So the retry
 * of an upload that got a 5xx names that answer, `prev=<status>.<type>.<sw>.<ms>`: the Response's type (`cors` is a real
 * cross-origin answer; `default` is one a service worker or a page script made), whether a service worker controls the
 * page, and how long that attempt took. It rides the retry: no request of its own, and retries, sizes and the 4xx stop
 * are unchanged (rec-upload-backoff.test.ts). Measured on the real /rec.js.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(async () => {
  (w.__cvlRec as ((m: string) => void) | undefined)?.('stop');
  await vi.advanceTimersByTimeAsync(1_000);
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('/rec.js names a 5xx answer on the retry', () => {
  it('each retry carries the answer before it, once; the first send and a later upload carry none', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const answers = [504, 503];
    const sends: string[] = [];
    vi.stubGlobal('fetch', vi.fn((u: string) => {
      if (u.includes('&drop=')) return Promise.resolve(new Response('', { status: 204 }));
      sends.push(u);
      return Promise.resolve(new Response('', { status: answers.shift() ?? 200 }));
    }));
    const p = document.createElement('p');
    p.textContent = 'gold rings';
    document.body.appendChild(p);
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1&m=all&v=visitor-9', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => sends.length >= 3, 60_000); // the 504, its retry (503), and that one's retry (200)
    const prev = (u: string) => new URL(u).searchParams.getAll('prev');
    expect(prev(sends[0]!)).toEqual([]);
    expect(prev(sends[1]!)).toHaveLength(1);
    expect(prev(sends[1]!)[0]).toMatch(/^504\.(basic|cors|default)\.0\.\d+$/);
    expect(prev(sends[2]!)).toHaveLength(1); // the newer answer replaces the older one
    expect(prev(sends[2]!)[0]).toMatch(/^503\.(basic|cors|default)\.0\.\d+$/);
    // The retry is the same upload to the same address, with only `prev` added.
    const strip = (u: string) => { const x = new URL(u); x.searchParams.delete('prev'); return x.href; };
    expect(strip(sends[1]!)).toBe(sends[0]);
    expect(strip(sends[2]!)).toBe(sends[0]);

    p.textContent = 'gold rings, and more';
    await until(() => sends.length >= 4, 60_000);
    expect(prev(sends[3]!)).toEqual([]); // answered 200 before: a new upload names nothing
  }, 60_000);
});
