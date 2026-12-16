import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { setCaptureSinkForTesting, type CapturedError } from '../../../packages/db/src/server-errors';
import { SERVICE, reportShopifyError } from '../app/errors.server';

/**
 * Alerting spine PR5: the Shopify app's server errors reach the platform capture as 'shopify',
 * with the method and path only — never the query string (shop, host) and never an email.
 */

const captured: CapturedError[] = [];
afterEach(() => {
  captured.length = 0;
  setCaptureSinkForTesting(null);
});
const sink = () => setCaptureSinkForTesting((r) => captured.push(r));
const req = (url: string, init?: RequestInit) => new Request(url, init);

describe('reportShopifyError', () => {
  it("captures a loader or action error under the service 'shopify', with method and path only", async () => {
    sink();
    const posts: string[] = [];
    const record = await reportShopifyError(
      new Error('install failed for shop owner owner@dev.example'),
      req('https://shopify.convertlyft.example/app?shop=dev.myshopify.com&host=abc', { method: 'POST' }),
      { env: { SENTRY_DSN: 'https://k@o1.ingest.sentry.io/42' }, fetchImpl: (async (u: string) => { posts.push(String(u)); return new Response(null); }) as typeof fetch },
    );
    expect(SERVICE).toBe('shopify');
    expect(captured).toHaveLength(1);
    expect(record).toMatchObject({ service: 'shopify', kind: 'handled', context: { method: 'POST', path: '/app' } });
    expect(JSON.stringify(captured[0])).not.toMatch(/myshopify|host=|owner@dev\.example/);
    expect(captured[0]!.value).toContain('[email]');
    expect(posts.some((u) => u.includes('sentry.io/api/42/envelope'))).toBe(true);
  });

  it('ignores a thrown Response (auth redirects are control flow) and an aborted request', async () => {
    sink();
    expect(await reportShopifyError(new Response(null, { status: 302 }), req('https://x.test/auth/login'))).toBeNull();
    const ac = new AbortController();
    ac.abort();
    expect(await reportShopifyError(new Error('gone'), req('https://x.test/app', { signal: ac.signal }))).toBeNull();
    expect(captured).toEqual([]);
  });

  it('entry.server.tsx reports through it from handleError and the render stream', () => {
    const entry = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'app', 'entry.server.tsx'), 'utf8');
    expect(entry).toMatch(/export function handleError\(/);
    expect(entry.match(/reportShopifyError\(/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
