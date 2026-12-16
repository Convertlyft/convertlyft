import { describe, expect, it } from 'vitest';
import { askClosed, boundAskClosed } from '../lib/jev';
import type { VendorCallFacts } from '../../../packages/db/src/vendor-calls.ts';

/**
 * `askClosed` matches the WHOLE reply against the closed set first, so a
 * set member that contains an underscore (`blog_post`) is not cut at the `_`.
 */

const ENV = { TYPESAFE_API_KEY: 'test-key-not-a-real-one' };

const replies = (choice: string): typeof fetch =>
  (async () => new Response(
    JSON.stringify({ model: 'jev-1.13.0', answers: { q: { type: 'choice', choice, confidence: 1, probabilities: {} } } }),
    { status: 200 },
  )) as unknown as typeof fetch;

const ask = (choice: string, set: readonly string[]) =>
  askClosed('q', 's', set, { env: ENV, fetchImpl: replies(choice) });

const PAGE_TYPES = ['blog_post', 'blog_index', 'category_listing', 'product', 'other'] as const;

describe('askClosed with multi-word (underscore) answers', () => {
  it('returns a whole-reply member, case and trailing punctuation aside', async () => {
    expect(await ask('blog_post', PAGE_TYPES)).toBe('blog_post');
    expect(await ask('Blog_Post.', PAGE_TYPES)).toBe('blog_post');
    expect(await ask('  category_listing  ', PAGE_TYPES)).toBe('category_listing');
    expect(await ask('"blog_index"', PAGE_TYPES)).toBe('blog_index');
  });

  it('keeps the first-token fallback for a member followed by prose', async () => {
    expect(await ask('blog_index — the news page', PAGE_TYPES)).toBe('blog_index');
  });

  it('returns null when the first token is not in the set', async () => {
    expect(await ask('landing_page', PAGE_TYPES)).toBeNull();
    expect(await ask('blog', PAGE_TYPES)).toBeNull();
  });

  it('a negated or prose reply returns null', async () => {
    expect(await ask('not a product', ['product', 'other'])).toBeNull();
    expect(await ask('none', ['product', 'other'])).toBeNull();
    expect(await ask('I think product', ['product', 'other'])).toBeNull();
  });
});

describe('askClosed with a single-word set (error-owner style) is unchanged', () => {
  const OWNERS = ['vendor', 'platform', 'apps'];
  it('accepts the bare word, a trailing period, and a word followed by prose', async () => {
    expect(await ask('vendor', OWNERS)).toBe('vendor');
    expect(await ask('Vendor.', OWNERS)).toBe('vendor');
    expect(await ask('vendor because it is a third-party script', OWNERS)).toBe('vendor');
  });
  it('still rejects a word outside the set', async () => {
    expect(await ask('site', OWNERS)).toBeNull();
    expect(await ask('unknown', OWNERS)).toBeNull();
  });
});

describe('boundAskClosed: deps bound once, each call metered by its own onCall', () => {
  it('passes the bound deps and the criteria through, and reports each call to its own hook', async () => {
    const bodies: unknown[] = [];
    const fetchImpl = (async (_url: unknown, init: { body: string }) => {
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ answers: { q: { choice: 'blog_post' } }, usage: { input_tokens: 100, output_tokens: 1 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const ask = boundAskClosed({ env: ENV, fetchImpl, timeoutMs: 2000 });
    const a: VendorCallFacts[] = [];
    const b: VendorCallFacts[] = [];
    const [x, y] = await Promise.all([
      ask('q', 's1', PAGE_TYPES, { blog_post: 'One article.' }, (c) => a.push(c)),
      ask('q', 's2', PAGE_TYPES, undefined, (c) => b.push(c)),
    ]);
    expect([x, y]).toEqual(['blog_post', 'blog_post']);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0]).toMatchObject({ vendor: 'typesafe', status: 'ok', inputTokens: 100 });
    expect((bodies[0] as { questions: { q: { criteria: Record<string, string> } } }).questions.q.criteria.blog_post).toBe('One article.');
  });

  it('without a key: null and no call', async () => {
    const calls: VendorCallFacts[] = [];
    expect(await boundAskClosed({ env: {} })('q', 's', PAGE_TYPES, undefined, (c) => calls.push(c))).toBeNull();
    expect(calls).toEqual([]);
  });
});
