// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { recBundle, until } from './rec-bundle';

/**
 * CVL-932 (CVA-207): a 413 from /api/replay/rec is final. The refused bytes are never posted again (a retry would send
 * them three more times over 42 s on the visitor's connection), one `refused` drop report names the 413, and the page
 * stops recording: the stop's own last upload goes, then nothing. upload.ts treats every 4xx so; this pins the cap's 413.
 */
const w = window as unknown as Record<string, unknown>;
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

describe('/rec.js answered 413', () => {
  it('never re-posts the refused upload, reports refused 413 once, sends nothing after the stop', async () => {
    vi.useFakeTimers();
    const posts: string[] = [];
    const reports: URL[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => {
      if (!init?.body) { reports.push(new URL(u)); return new Response('', { status: 204 }); }
      posts.push(Buffer.from(init.body as Uint8Array).toString('base64'));
      return new Response('too_large', { status: 413 });
    }));
    document.body.innerHTML = '<main><h1>Hello</h1><p>One page.</p></main>';
    (0, eval)(recBundle(8_388_608));
    (w.__cvlRecStart as (c: unknown) => void)({ upload: 'https://convertlyft.test/api/replay/rec?k=pk_x&s=s-1', sample: true, session: 's-1' });
    await until(() => reports.length > 0, 600_000);
    await vi.advanceTimersByTimeAsync(120_000); // past every retry delay (2/8/32 s)

    const first = posts[0];
    expect(posts.filter((b) => b === first)).toHaveLength(1); // no retry of the refused bytes
    expect(posts.length).toBeLessThanOrEqual(2); // the refused upload, and the stop's last one at most
    const before = posts.length;
    document.body.appendChild(document.createElement('p')).textContent = 'after the stop';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(posts).toHaveLength(before); // stopped: nothing more goes up
    expect(reports.map((r) => [r.searchParams.get('drop'), r.searchParams.get('status')])).toEqual([['refused', '413']]);
  }, 120_000);
});
