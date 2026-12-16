// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INGEST_BODY_MAX_BYTES } from '../../db/src/ingest-caps';
import { BrokenGzip, recBundle, until } from './rec-bundle';


/**
 * CVL-932, one event alone past the server's 2 MiB cap: the first snapshot of a big page (~2.25 MB of UTF-8, sent as
 * stored gzip by a browser whose gzip is unusable). The recorder cannot cut one event, so it sends nothing too big:
 * [removed when published: a note that named a real site or a private business detail]
 * `too_large` drop report, and the page stops once, as past its byte budget. Splits: rec-upload-cap-932.test.ts.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('/rec.js with one event past the server\'s cap', () => {
  it('never sends it: one too_large report, one stop, no 413', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('CompressionStream', BrokenGzip);
    const bodies: number[] = [];
    const statuses: number[] = [];
    const reports: URL[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => {
      if (!init?.body) { reports.push(new URL(u)); return new Response('', { status: 204 }); }
      const n = (init.body as Uint8Array).length;
      bodies.push(n);
      const status = n > INGEST_BODY_MAX_BYTES ? 413 : 200;
      statuses.push(status);
      return new Response('', { status });
    }));
    for (let i = 0; i < 400; i++) {
      const p = document.createElement('p');
      p.textContent = `P${i}Q ` + 'ж'.repeat(2_800);
      document.body.appendChild(p);
    }
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({ upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1' });
    await until(() => statuses.includes(413) || reports.some((r) => r.searchParams.get('drop') === 'too_large'), 600_000);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(statuses.filter((s) => s === 413)).toEqual([]);
    for (const n of bodies) expect(n).toBeLessThanOrEqual(INGEST_BODY_MAX_BYTES);
    const tooLarge = reports.filter((r) => r.searchParams.get('drop') === 'too_large');
    expect(tooLarge).toHaveLength(1);
    expect(Number(tooLarge[0]!.searchParams.get('bytes'))).toBeGreaterThan(INGEST_BODY_MAX_BYTES);
    expect(w.__cvlTriggers).toBe(1);
  }, 120_000);
});
