// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-1075: the trial's rollback (pct 0) reaches a visit on its very next upload: the server answers `gap:0` and the
 * recorder drops the floor, back on its own sequence × 1 s schedule (capped at 30 s) for the rest of the page.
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

describe('/rec.js when the trial is rolled back mid-visit', () => {
  it('holds to the 10 s floor while answered gap:10000, and leaves it on the first gap:0', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    const at: number[] = [];
    let line = 'gap:10000';
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (!url.includes('&drop=')) at.push(Date.now());
      return Promise.resolve(new Response(url.includes('&drop=') ? '' : line, { status: 200 }));
    }));
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({ upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1' });
    await until(() => at.length > 0);
    await changeFor(21_000, at[0]!);
    const held = at.length;
    expect(held).toBeLessThanOrEqual(4); // the first, maybe one before the answer landed, then 10 s and 20 s
    line = 'gap:0'; // the rollback: the next answer carries it
    await until(() => at.length > held, 15_000);
    const back = at.at(-1)!;
    await changeFor(12_000, back);
    // Off the floor: the schedule's own gap (sequence × 1 s, the sequence is still small) sends at least twice in 12 s.
    expect(at.length - held).toBeGreaterThanOrEqual(3);
  }, 120_000);
});
