import { expect, vi } from 'vitest';

/**
 * CVL-780: the page's keepalive budget as Chromium 151 enforces it (headless Chromium against a local server; the
 * [removed when published: a note that named a real site or a private business detail]
 * - a keepalive fetch over it rejects at once, TypeError "Failed to fetch" (5-20 ms in Chromium);
 * - a beacon over it answers false;
 * - an answered keepalive fetch's bytes are freed when its answer's body is read (`res.text()`). Not Chromium exactly:
 *   left unread, Chromium 151 frees them by itself ~25-125 ms after the answer (readtiming.mjs, in #2296). This stub
 *   holds them until read only to pin that the recorder reads every answer.
 * NOT modelled: a beacon's bytes are freed at once here, but Chromium holds them while the beacon's request is in
 * flight (the repro: a 51 KiB keepalive refused beside a 16 KB beacon). No Step 1 test needs a beacon to hold the
 * budget; Step 2 (sending refused uploads later) must model it.
 *
 * `answer` decides each upload's answer: a status, `hold` (in flight until `release`), or `reject` (TypeError, as a
 * refused or failed fetch). A drop report (`&drop=`) is answered 204 and kept in `reports`, with the budget held when
 * it was sent.
 */
export type Answer = number | 'hold' | 'reject';
export const BUDGET = 65_536;

export function keepaliveBudget(answer: (n: number, body: Uint8Array, url: string) => Answer) {
  const s = {
    held: 0,
    sent: [] as Array<{ body: Uint8Array; keepalive: boolean; answer: Answer | 'refused'; url: string }>,
    reports: [] as Array<{ url: URL; heldAtSend: number }>,
    beacons: [] as Array<{ size: number; queued: boolean }>,
    release: [] as Array<() => void>,
  };
  /** A keepalive fetch of the page itself (the tracker's, the heatmap's, a site script's): `hold` keeps it in flight. */
  const page = (size: number, hold = false): Promise<Response> => fetch(`https://page.test/?hold=${hold}`, { method: 'POST', body: new Uint8Array(size), keepalive: true });
  const answered = (status: number, keepalive: boolean, size: number): Response => {
    const res = new Response(status === 204 ? null : 'x', { status });
    let freed = false;
    const read = res.text.bind(res);
    // Freed when the read FINISHES, not when it is asked for: a recorder that does not wait for it still holds them.
    res.text = () => read().then((t) => {
      if (!freed && keepalive) { freed = true; s.held -= size; }
      return t;
    });
    return res;
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const body = (init.body ?? new Uint8Array(0)) as Uint8Array;
    const size = body.byteLength;
    const keepalive = init.keepalive === true;
    if (keepalive && s.held + size > BUDGET) {
      if (!url.includes('&drop=') && !url.startsWith('https://page.test/')) s.sent.push({ body, keepalive, answer: 'refused', url });
      throw new TypeError('Failed to fetch');
    }
    if (url.includes('&drop=')) {
      s.reports.push({ url: new URL(url), heldAtSend: s.held });
      return answered(204, false, 0);
    }
    if (keepalive) s.held += size;
    if (url.startsWith('https://page.test/')) {
      if (url.endsWith('hold=true')) await new Promise<void>((r) => s.release.push(r));
      return answered(200, keepalive, size);
    }
    const a = answer(s.sent.length, body, url);
    s.sent.push({ body, keepalive, answer: a, url });
    if (a === 'reject') {
      if (keepalive) s.held -= size;
      throw new TypeError('Failed to fetch');
    }
    if (a === 'hold') {
      await new Promise<void>((r) => s.release.push(r));
      return answered(200, keepalive, size);
    }
    return answered(a, keepalive, size);
  }));
  Object.defineProperty(navigator, 'sendBeacon', {
    configurable: true,
    value: vi.fn((_u: string, b: Blob) => {
      const queued = s.held + b.size <= BUDGET;
      s.beacons.push({ size: b.size, queued });
      return queued;
    }),
  });
  return { s, page };
}

/** The recorder's own count of its keepalive bytes in flight (upload.ts keepaliveInFlight), read by the test. */
export function withInflightProbe(bundle: string): string {
  const decl = /var keepaliveInFlight = 0;\n/; // esbuild bundles a module's top-level `let` as `var`
  expect(bundle.match(new RegExp(decl.source, 'g'))).toHaveLength(1);
  return bundle.replace(decl, 'var keepaliveInFlight = 0;\nglobalThis.__cvlInflight = () => keepaliveInFlight;\n');
}

export function inflight(): number {
  return (globalThis as unknown as { __cvlInflight: () => number }).__cvlInflight();
}
