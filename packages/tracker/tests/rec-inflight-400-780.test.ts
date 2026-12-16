// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inflight, keepaliveBudget, withInflightProbe } from './keepalive-budget';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-780 (R4), the 4xx path: an upload answered 400 stops the recorder (limit.trigger), and its bytes leave the
 * recorder's own in-flight count as they leave the page's keepalive budget. The other paths:
 * rec-inflight-780.test.ts. One recorder per page: own file.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('/rec.js counts its own keepalive bytes in flight: a 400', () => {
  it('is back to 0 after a 400, and after the stop\'s last upload', async () => {
    vi.useFakeTimers();
    const { s } = keepaliveBudget((n) => (n === 0 ? 400 : 200));
    (0, eval)(withInflightProbe(recBundle(8_388_608)));
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => s.sent.length >= 2); // the 400, then the stop's last upload
    expect(s.sent.map((x) => x.answer)).toEqual([400, 200]);
    const refused = s.reports.find((r) => r.url.searchParams.get('drop') === 'refused')!;
    expect(refused.url.searchParams.get('inflight')).toBe('0'); // nothing of its own was in flight beside it
    await vi.advanceTimersByTimeAsync(10);
    expect(inflight()).toBe(0);
    expect(s.held).toBe(0);
  }, 60_000);
});
