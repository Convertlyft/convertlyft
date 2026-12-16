// @vitest-environment happy-dom
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { buildSync } from 'esbuild';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * CVL-499 S3 part 2: the heatmap lane gzips a batch it sends while the page is open (prod 2026-10-31: a 50-point
 * batch, what the lane sends, is ~16 KB plain and ~14 KB smaller gzipped, ≈89%). The body carries no header (the
 * server reads gzip by its first two bytes, #1871), so the send stays preflight-free. The page-exit beacon stays plain
 * and synchronous, and a batch still being compressed when the page closes goes out plain with it, once: nothing is
 * lost or sent twice. A browser that cannot gzip sends each batch plain at once. Like heatmap.test.ts, this evals the
 * built bundle and reads what leaves the page.
 */
type Body = { workspace_key: string; points: Array<Record<string, unknown>> };
let bundle: string;
let beacon: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;
let stop: (() => void) | null = null;

beforeAll(() => {
  const out = buildSync({
    entryPoints: [resolve(process.cwd(), 'packages/tracker/src/heatmap.ts')],
    bundle: true, minify: true, format: 'iife', target: 'es2017', write: false,
  });
  bundle = out.outputFiles[0]!.text;
});

function start(gzip: boolean): () => void {
  (0, eval)(bundle);
  const fn = (globalThis as unknown as { __cvlHeatmap: (c: Record<string, unknown>) => () => void }).__cvlHeatmap;
  return fn({ endpoint: 'https://cvl.test/api/heatmap/ingest', workspaceKey: 'pk_test', sessionId: () => 'sess-1', sampleRate: 1, visitorId: 'v-1', gzip });
}
function move(x: number, y: number): void {
  vi.advanceTimersByTime(250);
  const e = new Event('pointermove', { bubbles: true }) as Event & { clientX: number; clientY: number };
  Object.defineProperty(e, 'clientX', { value: x });
  Object.defineProperty(e, 'clientY', { value: y });
  Object.defineProperty(e, 'target', { value: document.body });
  window.dispatchEvent(e);
}
/** Each send: how it went, whether its body was gzip, and the batch it carried. */
async function sends(): Promise<Array<{ via: 'fetch' | 'beacon'; gzip: boolean; body: Body }>> {
  const out: Array<{ via: 'fetch' | 'beacon'; gzip: boolean; body: Body }> = [];
  for (const call of beacon.mock.calls) out.push({ via: 'beacon', gzip: false, body: JSON.parse(await (call[1] as Blob).text()) });
  for (const call of fetchMock.mock.calls) {
    const sent = (call[1] as RequestInit).body;
    if (typeof sent === 'string') { out.push({ via: 'fetch', gzip: false, body: JSON.parse(sent) }); continue; }
    const bytes = Buffer.from(await (sent as Blob).arrayBuffer());
    expect([bytes[0], bytes[1]]).toEqual([0x1f, 0x8b]);
    expect((sent as Blob).type).toBe(''); // no Content-Type: a CORS-simple request
    out.push({ via: 'fetch', gzip: true, body: JSON.parse(gunzipSync(bytes).toString('utf8')) });
  }
  return out;
}
const settle = () => vi.waitFor(() => { if (fetchMock.mock.calls.length === 0) throw new Error('not sent yet'); }, { timeout: 2000, interval: 10 });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  beacon = vi.fn(() => true);
  fetchMock = vi.fn(() => Promise.resolve({ ok: true } as Response));
  Object.defineProperty(navigator, 'sendBeacon', { value: beacon, configurable: true });
  Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0', configurable: true });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
});
afterEach(() => {
  if (stop) stop();
  stop = null;
  vi.useRealTimers();
  delete (globalThis as unknown as { __cvlHeatmap?: unknown }).__cvlHeatmap;
});

describe('CVL-499 S3: the heatmap lane gzips what it sends while the page is open', () => {
  it('a 50-point batch goes gzipped, with no header, and carries every point', async () => {
    stop = start(true);
    for (let i = 0; i < 50; i++) move(i * 10, i * 5);
    await settle();
    const all = await sends();
    expect(all.map((s) => [s.via, s.gzip])).toEqual([['fetch', true]]);
    expect(all[0]!.body.points).toHaveLength(50);
    expect(all[0]!.body.workspace_key).toBe('pk_test');
  });

  it('an idle flush goes gzipped too; without the option the lane sends plain, as before', async () => {
    stop = start(true);
    move(10, 20);
    vi.advanceTimersByTime(6_000);
    await settle();
    expect((await sends()).map((s) => [s.via, s.gzip, s.body.points.length])).toEqual([['fetch', true, 1]]);
    stop();
    fetchMock.mockClear();
    beacon.mockClear();
    stop = start(false);
    move(10, 20);
    vi.advanceTimersByTime(6_000);
    expect((await sends()).map((s) => [s.via, s.gzip])).toEqual([['fetch', false]]);
  });

  it('the page-exit beacon stays plain, and a batch still compressing when the page closes goes with it, once', async () => {
    stop = start(true);
    for (let i = 0; i < 50; i++) move(i * 10, i * 5); // a full batch: its compression has started
    move(700, 300); // one more point, still in the buffer
    window.dispatchEvent(new Event('pagehide'));
    expect(beacon.mock.calls.length).toBeGreaterThan(0);
    for (let i = 0; i < 100; i++) await new Promise((r) => setImmediate(r)); // the abandoned compression settles
    const all = await sends();
    expect(all.every((s) => s.via === 'beacon' && !s.gzip)).toBe(true);
    expect(all.flatMap((s) => s.body.points)).toHaveLength(51);
  });
});

describe('CVL-499 S3 (review #1873): a browser that cannot gzip still sends every batch at once, plain, once', () => {
  const full = async (): Promise<void> => {
    for (let i = 0; i < 50; i++) move(i * 10, i * 5);
    await settle();
    const all = await sends();
    expect(all.map((s) => [s.via, s.gzip, s.body.points.length])).toEqual([['fetch', false, 50]]);
    window.dispatchEvent(new Event('pagehide')); // nothing left in flight: closing the page sends no copy
    expect(beacon.mock.calls).toHaveLength(0);
    expect(fetchMock.mock.calls).toHaveLength(1);
  };
  let saved: unknown;
  beforeEach(() => { saved = (globalThis as Record<string, unknown>).CompressionStream; });
  afterEach(() => { (globalThis as Record<string, unknown>).CompressionStream = saved; });

  it('without CompressionStream (it throws where it is built), the batch goes plain right away', async () => {
    delete (globalThis as Record<string, unknown>).CompressionStream;
    stop = start(true);
    await full();
  });

  it('with a CompressionStream that fails, the batch goes plain once it fails', async () => {
    (globalThis as Record<string, unknown>).CompressionStream = class {
      readable: ReadableStream;
      writable: WritableStream;
      constructor() {
        const t = new TransformStream({ transform() { throw new Error('gzip failed'); } });
        this.readable = t.readable;
        this.writable = t.writable;
      }
    };
    stop = start(true);
    await full();
  });
});
