// @vitest-environment happy-dom
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUDGET, keepaliveBudget } from './keepalive-budget';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-780 (R1, R2): the last upload's cap (upload.ts, MaxBeaconPayloadBytes, 64 KiB) counted the payload's UTF-16
 * code units, but a beacon and the keepalive budget count the body's bytes. Text outside ASCII is 2-3 bytes a unit,
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * upload goes without its playback, and the page reports that once (`drop=trimmed`), so the trim is counted, not
 * silent. Arabic class names (kept by the recorder: they are not page text) make the units-vs-bytes gap.
 * One recorder per page: own file.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(async () => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('/rec.js caps its last upload in bytes', () => {
  it('a last upload under 64 Ki units but over 64 KiB of bytes goes without playback, and says so once', async () => {
    vi.useFakeTimers();
    const { s } = keepaliveBudget(() => 200);
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({
      upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1', decision: new Promise<string>(() => {}),
    });
    await until(() => s.sent.length >= 1);
    const first = s.sent.length;
    const box = document.createElement('div');
    let units = 0;
    for (let i = 0; i < 300; i++) {
      const d = document.createElement('div');
      d.className = `ع${i} ${'مرحبا'.repeat(20)}`;
      units += d.className.length;
      box.appendChild(d);
    }
    expect(units).toBeLessThan(40_000); // the class names: 2 bytes a unit in UTF-8
    document.body.appendChild(box);
    await vi.advanceTimersByTimeAsync(20);
    (w.__cvlRec as (m: string) => void)('stop');
    await until(() => s.reports.length > 0 && s.sent.length > first);
    expect(s.beacons).toEqual([]); // never handed to a beacon that refuses it
    // guard: restated for CVL-780 Step 2: storage works here, so the full body is also parked and the report is
    // `trimmed_parked`; the plain `trimmed` (storage refused) is pinned in rec-park-780.test.ts.
    expect(s.reports.map((r) => r.url.searchParams.get('drop'))).toEqual(['trimmed_parked']);
    const trimmed = s.reports[0]!.url;
    expect(Number(trimmed.searchParams.get('bytes'))).toBeGreaterThan(BUDGET); // the body it would have been
    const last = s.sent.at(-1)!;
    expect(last.answer).toBe(200);
    expect(last.body.byteLength).toBeLessThanOrEqual(BUDGET);
    const upload = JSON.parse(gunzipSync(last.body).toString('utf8')) as { e: unknown[]; a: unknown[]; p?: unknown[] };
    expect(upload.p).toBeUndefined(); // the playback is what went
    expect(upload.e[9]).toBe(1); // still the page's last upload, with its events
    expect(upload.a.length).toBeGreaterThan(0);
  }, 60_000);
});
