// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-1075: with no gap set (every site today, and any site after a rollback), the recorder keeps its own schedule: the
 * first upload at once, then a gap of the upload's sequence number × 1 s (1, 2, 3 … s, at most 30 s). A page that
 * changes a little all the time sends at least 5 uploads in its first 16 s. One recorder per page: one file per scenario.
 */
const w = window as unknown as Record<string, unknown>;
const realTimeout = setTimeout; // taken before the timers are faked: the recorder compresses on real time
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('/rec.js with no upload gap set', () => {
  it('keeps the sequence × 1 s schedule', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const at: number[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (!url.includes('&drop=')) at.push(Date.now());
      return Promise.resolve(new Response('', { status: 200 }));
    }));
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({ upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1' });
    await until(() => at.length > 0);
    const t0 = at[0]!;
    for (let n = 0; Date.now() - t0 < 16_000; n++) {
      const i = document.createElement('i');
      i.textContent = `tick ${n}`;
      document.body.appendChild(i);
      await vi.advanceTimersByTimeAsync(250);
      await new Promise((r) => realTimeout(r, 5));
    }
    expect(at.length).toBeGreaterThanOrEqual(5);
  }, 60_000);
});
