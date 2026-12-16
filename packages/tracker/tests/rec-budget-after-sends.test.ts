// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-513 (review of #1669: its "nothing sent after the stop" check was vacuous — nothing had been sent before it
 * either). Here the page records and uploads first, under the budget; then grows past it; and after the stop, more
 * changes to the page send nothing.
 */
const w = window as unknown as Record<string, unknown>;
// Stop the recorder, and let its last upload out, while fetch is still stubbed: else it reaches the real network.
afterEach(async () => {
  (w.__cvlRec as ((m: string) => void) | undefined)?.('stop');
  await vi.advanceTimersByTimeAsync(1_000); // its last upload, compressed, goes out
  vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('/rec.js: uploads under the budget, stops once past it, sends nothing after', () => {
  it('sends, stops at the budget, and stays stopped while the page keeps changing', async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => { sent.push((init.body as Uint8Array).length ?? 0); return new Response('', { status: 200 }); }));
    const p = document.createElement('p');
    p.textContent = 'gold';
    document.body.appendChild(p);
    (0, eval)(recBundle(20_000));
    (w.__cvlRecStart as (c: unknown) => void)({ upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1' });
    await until(() => sent.length > 0);
    expect(sent.length).toBeGreaterThan(0); // recording, under the budget
    expect(w.__cvlTriggers ?? 0).toBe(0);
    expect(w.__cvlStops ?? 0).toBe(0);
    // The page grows past the budget: the next upload stops the recorder, once.
    const big = document.createElement('div');
    big.textContent = 'gold rings '.repeat(4_000);
    document.body.appendChild(big);
    await until(() => w.__cvlTriggers === 1, 30_000);
    expect(w.__cvlTriggers).toBe(1);
    expect(w.__cvlStops).toBe(1); // the recorder really stopped, not just went quiet
    const n = sent.length;
    for (let i = 0; i < 5; i++) {
      const more = document.createElement('span');
      more.textContent = `more ${i}`;
      document.body.appendChild(more);
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(sent.length).toBe(n);
  }, 30_000);
});
