import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * SEC-03 — every outbound request to an address a customer typed defaults to
 * pinnedFetch. A source check, because the default is exactly what a test
 * that injects its own fetch can never see.
 */
const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');

describe('pinnedFetch is the default for customer-typed addresses', () => {
  it.each([
    ['apps/connect-server/lib/destination-webhook.ts', /fetchImpl: typeof fetch = pinnedFetch/],
    ['packages/db/src/crawl-jobs.ts', /opts\.fetchImpl \?\? \(pinnedFetch as typeof fetch\)/],
  ])('%s', (file, pattern) => {
    expect(read(file)).toMatch(pattern);
  });
});

describe('the read-side fetches of customer-typed addresses use it too', () => {
  it.each([
    ['apps/connect-server/lib/install-verify.ts', /fetchImpl: typeof fetch = pinnedFetch/],
    // CVL-400 row 3: the default is siteFetch, which is pinnedFetch unless a test installs its seam.
    ['.archive/web/lib/csp-install-check.ts', /^(?=[\s\S]*fetchImpl: typeof fetch = siteFetch\b)(?=[\s\S]*\(fetchForTesting \?\? \(pinnedFetch as typeof fetch\)\)\(input, init\))/],
    ['packages/db/src/source-map-fetch.ts', /deps\.fetchImpl \?\? \(pinnedFetch as typeof fetch\)/],
    ['packages/operator/src/site-crawl.ts', /await pinnedFetch\(url,/],
  ])('%s', (file, pattern) => {
    expect(read(file)).toMatch(pattern);
    expect(read(file)).not.toMatch(/fetchImpl: typeof fetch = fetch,/);
  });
});
