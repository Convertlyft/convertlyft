// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-513 (review of #1666): an upload answered 200 is stored. If its reply then fails to read, the old code fell into
 * the send's catch and retried it: the same upload stored twice. Answered is answered.
 */
const w = window as unknown as Record<string, unknown>;
// Stop the recorder, and let its last upload out, while fetch is still stubbed: else it reaches the real network.
afterEach(async () => {
  (w.__cvlRec as ((m: string) => void) | undefined)?.('stop');
  await vi.advanceTimersByTimeAsync(1_000); // its last upload, compressed, goes out
  vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('/rec.js: a 200 whose reply cannot be read', () => {
  it('is not sent again', async () => {
    vi.useFakeTimers();
    const bodies: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => {
      bodies.push(init.body);
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.reject(new TypeError('network error')) } as unknown as Response);
    }));
    const p = document.createElement('p');
    p.textContent = 'gold rings';
    document.body.appendChild(p);
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => bodies.length > 0);
    expect(bodies.length).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(bodies.filter((b) => b === bodies[0])).toHaveLength(1);
  }, 30_000);
});
