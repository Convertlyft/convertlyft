// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Answer, BUDGET, inflight, keepaliveBudget, withInflightProbe } from './keepalive-budget';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-780 (R4): the drop report says how many bytes of the recorder's OWN keepalive uploads were in flight when a send
 * was refused (`inflight`), so each refusal shows whose bytes filled the page's 64 KiB budget: the recorder's, or the
 * rest of the page's (the tracker's and heatmap's beacons, the site's own requests). It is exact: counted from the
 * fetch until its answer's body is read or the fetch fails, so after a 200, a 503 and its retry, and a failed fetch
 * and its retry, it is back to 0. One recorder per page: own file (the 400 path: rec-inflight-400-780.test.ts).
 */
const w = window as unknown as Record<string, unknown>;
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('/rec.js counts its own keepalive bytes in flight, exactly', () => {
  it('back to 0 after a 200, a 503 and its retry, a failed fetch and its retry; the refused last upload reports it', async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const plan: Answer[] = [200, 'hold', 503, 200, 'reject', 200, 'hold'];
    const { s, page } = keepaliveBudget((n) => plan[n] ?? 200);
    (0, eval)(withInflightProbe(recBundle(8_388_608)));
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    const change = (text: string): void => {
      const p = document.createElement('p');
      p.textContent = text;
      document.body.appendChild(p);
    };
    await until(() => s.sent.length >= 1);
    expect(s.sent[0]!.answer).toBe(200);
    expect(inflight()).toBe(0); // after a 200

    change('held');
    await until(() => s.sent.length >= 2);
    expect(s.sent[1]!.answer).toBe('hold');
    expect(inflight()).toBe(s.sent[1]!.body.byteLength); // while in flight: its own bytes, exactly
    s.release.shift()!();
    await vi.advanceTimersByTimeAsync(10);
    expect(inflight()).toBe(0);

    change('a 503');
    await until(() => s.sent.length >= 3);
    expect(s.sent[2]!.answer).toBe(503);
    expect(inflight()).toBe(0); // after the 503, during the retry wait
    await until(() => s.sent.length >= 4);
    expect(s.sent[3]!.answer).toBe(200);
    expect(inflight()).toBe(0);

    change('a failed fetch');
    await until(() => s.sent.length >= 5);
    expect(s.sent[4]!.answer).toBe('reject');
    expect(inflight()).toBe(0); // after a fetch that failed
    await until(() => s.sent.length >= 6);
    expect(inflight()).toBe(0);

    change('held at the leave');
    await until(() => s.sent.length >= 7);
    const held = s.sent[6]!.body.byteLength;
    expect(inflight()).toBe(held);
    // The rest of the page takes what is left of the budget (the leave beacons), so the last upload is refused.
    void page(BUDGET - s.held, true);
    (w.__cvlRec as (m: string) => void)('stop');
    await until(() => s.reports.length > 0);
    // guard: restated for CVL-780 Step 2: the refused last upload is parked (storage works here), so it reports
    // `network_parked`, with the same numbers; the plain `network` (storage refused) is pinned in rec-park-780.test.ts.
    const report = s.reports.find((r) => r.url.searchParams.get('drop') === 'network_parked')!;
    expect(Object.fromEntries(report.url.searchParams)).toMatchObject({ drop: 'network_parked', status: '0', attempts: '1', inflight: String(held) });
    expect(Number(report.url.searchParams.get('bytes'))).toBe(s.sent.at(-1)!.body.byteLength); // the refused last upload
    expect(s.sent.at(-1)!.answer).toBe('refused');
    s.release.forEach((r) => r());
  }, 120_000);
});
