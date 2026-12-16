// @vitest-environment happy-dom
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INGEST_BODY_MAX_BYTES } from '../../db/src/ingest-caps';
import { BrokenGzip, recBundle, until } from './rec-bundle';

/**
 * [removed when published: a note that named a real site or a private business detail]
 * refused it (413, `replay.rec.too_large`): its raw-body cap is INGEST_BODY_MAX_BYTES, 2 MiB. Reproduced here: a
 * browser whose gzip comes back unusable (Safari 16's cut-short gzip, CVL-882) sends stored gzip, the text at full
 * size, and a 4xx stops the page's recording. This file: many changes in one upload past the
 * cap: a lean visit's held page, sent at once when the visit is kept. One event alone past it (a big first snapshot): rec-upload-cap-one-event-932.test.ts. One recorder per page.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('/rec.js keeps every upload under the server\'s 2 MiB cap', () => {
  it('splits a too-big upload: nothing refused, every paragraph arrives, sequences in order', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('CompressionStream', BrokenGzip);
    const bodies: Uint8Array[] = [];
    const statuses: number[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => {
      if (!init?.body) return new Response('', { status: 204 }); // a drop report
      const b = init.body as Uint8Array;
      bodies.push(b);
      const status = b.length > INGEST_BODY_MAX_BYTES ? 413 : 200;
      statuses.push(status);
      return new Response('', { status });
    }));
    const seen = () => bodies.map((b) => gunzipSync(b).toString('utf8'));
    // One container a batch: the recorder throttles a change repeated on the same parent past 10 (layout/mutation.ts).
    for (let batch = 0; batch < 20; batch++) document.body.appendChild(document.createElement('section'));
    (0, eval)(recBundle(8_388_608));
    // Started before the server's answer and not sampled: LEAN, the page held in memory, nothing sent (E3, CVL-388).
    let answer: (d: string) => void = () => undefined;
    (w.__cvlRecStart as (c: unknown) => void)({ upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', session: 's-1', decision: new Promise<string>((r) => { answer = r; }) });
    await vi.advanceTimersByTimeAsync(1_000);
    // 400 paragraphs × 2,800 two-byte letters, added in 20 batches while lean: ~2.24 MB of
    // UTF-8 held as 20 changes, under the recorder's own 2 M-character playback cap, over the server's 2 MiB.
    for (let batch = 0; batch < 20; batch++) {
      for (let i = batch * 20; i < batch * 20 + 20; i++) {
        const p = document.createElement('p');
        p.textContent = `P${i}Q ` + 'ж'.repeat(2_800);
        document.querySelectorAll('section')[batch]!.appendChild(p);
      }
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(bodies).toEqual([]); // held, not sent
    // The answer keeps the visit: everything held goes up at once (the lead-up), ~2.24 MB in one upload.
    answer('keep');
    const arrived = () => { const all = seen().join(''); return [...Array(400).keys()].every((i) => all.includes(`P${i}Q `)); };
    await until(() => arrived() || statuses.includes(413), 600_000);

    expect(statuses.filter((s) => s === 413)).toEqual([]);
    for (const b of bodies) expect(b.length).toBeLessThanOrEqual(INGEST_BODY_MAX_BYTES);
    const text = seen();
    const all = text.join('');
    for (let i = 0; i < 400; i++) expect(all).toContain(`P${i}Q `);
    expect(bodies.filter((b) => b.length > 512 * 1024).length).toBeGreaterThanOrEqual(2); // split, not trimmed
    // The envelope's sequence (e[1]) goes up by one per upload, as the server reads gaps.
    const parsed = text.map((t) => JSON.parse(t) as { e: number[]; a: unknown[] });
    const seqs = parsed.map((u) => u.e[1]!);
    expect(seqs).toEqual(seqs.map((_, i) => seqs[0]! + i));
    // In sequence order the halves keep the page's order: each upload's paragraphs come before the next one's (BL F3).
    const ranges = text.map((t, i) => ({ seq: seqs[i]!, ps: [...t.matchAll(/P(\d+)Q /g)].map((m) => Number(m[1])) }))
      .filter((r) => r.ps.length > 0).sort((x, y) => x.seq - y.seq);
    for (let k = 1; k < ranges.length; k++) expect(Math.max(...ranges[k - 1]!.ps)).toBeLessThan(Math.min(...ranges[k]!.ps));
    // The analysis goes up once, with the first half, never copied to the second (BL F4: clicks counted twice).
    const analysis = parsed.flatMap((u) => u.a.map((ev) => JSON.stringify(ev)));
    expect(analysis.length).toBeGreaterThan(0);
    expect(new Set(analysis).size).toBe(analysis.length);
    // The visit keeps recording after a split: a later change goes up under a later sequence (BL F4).
    const late = document.createElement('p');
    late.textContent = 'LATE1Q';
    document.body.appendChild(late);
    await until(() => seen().join('').includes('LATE1Q'), 600_000);
    const lateSeq = seen().map((t) => (JSON.parse(t) as { e: number[] }).e[1]!).at(-1)!;
    expect(seen().at(-1)).toContain('LATE1Q');
    expect(lateSeq).toBeGreaterThan(Math.max(...seqs));
  }, 120_000);
});
