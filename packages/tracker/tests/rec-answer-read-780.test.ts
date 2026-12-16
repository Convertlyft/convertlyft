// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUDGET, keepaliveBudget } from './keepalive-budget';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-780 (R3): the recorder read only a 200's answer. It now reads every answer, before the retry wait and before the
 * 4xx stop, so an answered upload's bytes leave the page's 64 KiB keepalive budget at once. Chromium 151, measured:
 * read, they are freed at once; unread, ~25-125 ms after the answer. The gain is that window, not the retry wait.
 * Pinned as behaviour on the budget stub, which holds an unread answer's bytes until read: right after the answer, the
 * rest of the budget fits a request.
 * One recorder per page: own file.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('/rec.js reads every answer, so its bytes leave the keepalive budget', () => {
  it('after a 503 (before the retry) and after a 400 (before the stop), the whole budget is the page\'s again', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // retries at their middle: 2 s
    const { s, page } = keepaliveBudget((n) => [503, 200, 400][n] ?? 200);
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => s.sent.length >= 1); // the first upload, answered 503
    expect(s.sent[0]!).toMatchObject({ keepalive: true, answer: 503 });
    // A request of the page for exactly what the 503'd upload took from the budget, plus one byte: it fits only if the
    // answer was read. (Before: refused, as the leave beacons were.)
    const fits503 = await page(BUDGET - s.sent[0]!.body.byteLength + 1).then(async (r) => (await r.text(), true), () => false);
    expect(fits503).toBe(true);
    expect(s.sent).toHaveLength(1); // still before the retry
    await until(() => s.sent.length >= 2); // the retry, 2 s later, answered 200
    expect(s.held).toBe(0);

    const p = document.createElement('p');
    p.textContent = 'a second stretch';
    document.body.appendChild(p);
    await until(() => s.reports.length > 0); // the next upload, answered 400: reported refused, then the stop
    expect(s.sent[2]!).toMatchObject({ keepalive: true, answer: 400 });
    const refused = s.reports.find((r) => r.url.searchParams.get('drop') === 'refused')!;
    expect(refused.heldAtSend).toBe(0); // read before the report and before limit.trigger stops the recorder
    await until(() => s.sent.length >= 4); // the stop's last upload
    expect(s.held).toBe(0);
    const fits400 = await page(BUDGET).then(async (r) => (await r.text(), true), () => false);
    expect(fits400).toBe(true);
  }, 60_000);
});
