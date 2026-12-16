import { describe, expect, it } from 'vitest';
import { connectPixel, ensurePixel, pixelConnected } from '../app/pixel.server';

/** Slice 4 (T5): install connects the app pixel with the workspace's public key. */

function admin(responses: unknown[]) {
  const calls: { query: string; variables?: Record<string, unknown> }[] = [];
  return {
    calls,
    graphql: async (query: string, opts?: { variables?: Record<string, unknown> }) => {
      calls.push({ query, variables: opts?.variables });
      return new Response(JSON.stringify(responses.shift()));
    },
  };
}

describe('connectPixel', () => {
  it('creates the pixel when the shop has none', async () => {
    const a = admin([
      { data: null, errors: [{ message: 'No web pixel was found for this app.' }] },
      { data: { webPixelCreate: { webPixel: { id: 'gid://shopify/WebPixel/1' }, userErrors: [] } } },
    ]);

    expect(await connectPixel(a, 'pk_abc')).toBe('gid://shopify/WebPixel/1');
    expect(a.calls[1]!.query).toContain('webPixelCreate');
    expect(a.calls[1]!.variables).toEqual({ webPixel: { settings: JSON.stringify({ accountKey: 'pk_abc' }) } });
  });

  it('updates the existing pixel on a reinstall', async () => {
    const a = admin([
      { data: { webPixel: { id: 'gid://shopify/WebPixel/9' } } },
      { data: { webPixelUpdate: { webPixel: { id: 'gid://shopify/WebPixel/9' }, userErrors: [] } } },
    ]);

    expect(await connectPixel(a, 'pk_abc')).toBe('gid://shopify/WebPixel/9');
    expect(a.calls[1]!.query).toContain('webPixelUpdate');
    expect(a.calls[1]!.variables).toEqual({ id: 'gid://shopify/WebPixel/9', webPixel: { settings: JSON.stringify({ accountKey: 'pk_abc' }) } });
  });

  it('throws on userErrors', async () => {
    const a = admin([
      { data: null, errors: [{ message: 'No web pixel was found for this app.' }] },
      { data: { webPixelCreate: { webPixel: null, userErrors: [{ message: 'invalid settings' }] } } },
    ]);
    await expect(connectPixel(a, 'pk_abc')).rejects.toThrow(/invalid settings/);
  });

  // In production @shopify/shopify-app-react-router raises GraphQL errors as exceptions (GraphqlQueryError),
  // it does not hand back an { errors } body. Seen live 2026-10-16: install 500'd on the first open.
  it('creates the pixel when the lookup THROWS "No web pixel was found"', async () => {
    const calls: string[] = [];
    const a = {
      graphql: async (query: string) => {
        calls.push(query);
        if (calls.length === 1) throw new Error('GraphQL Client: No web pixel was found for this app.');
        return new Response(JSON.stringify({ data: { webPixelCreate: { webPixel: { id: 'gid://shopify/WebPixel/2' }, userErrors: [] } } }));
      },
    };
    expect(await connectPixel(a, 'pk_abc')).toBe('gid://shopify/WebPixel/2');
    expect(calls[1]).toContain('webPixelCreate');
  });

  it('any other lookup error still throws', async () => {
    const a = { graphql: async () => { throw new Error('Access denied for webPixel field.'); } };
    await expect(connectPixel(a, 'pk_abc')).rejects.toThrow(/Access denied/);
  });
});

describe('pixelConnected', () => {
  it('false, not an error, when the shop has no pixel (the lookup throws)', async () => {
    const a = { graphql: async () => { throw new Error('GraphQL Client: No web pixel was found for this app.'); } };
    expect(await pixelConnected(a)).toBe(false);
  });

  it('true when the shop has one', async () => {
    const a = { graphql: async () => new Response(JSON.stringify({ data: { webPixel: { id: 'gid://shopify/WebPixel/9' } } })) };
    expect(await pixelConnected(a)).toBe(true);
  });
});

describe('ensurePixel (the app home heals a missing pixel)', () => {
  it('connects the pixel when the shop has none, and says so', async () => {
    const calls: string[] = [];
    const a = {
      graphql: async (query: string) => {
        calls.push(query);
        if (query.includes('webPixelCreate')) {
          return new Response(JSON.stringify({ data: { webPixelCreate: { webPixel: { id: 'gid://shopify/WebPixel/3' }, userErrors: [] } } }));
        }
        throw new Error('No web pixel was found for this app.');
      },
    };
    expect(await ensurePixel(a, 'pk_abc')).toBe(true);
    expect(calls.some((q) => q.includes('webPixelCreate'))).toBe(true);
  });

  it('true without writing when the pixel is there', async () => {
    const calls: string[] = [];
    const a = { graphql: async (q: string) => { calls.push(q); return new Response(JSON.stringify({ data: { webPixel: { id: 'gid://shopify/WebPixel/9' } } })); } };
    expect(await ensurePixel(a, 'pk_abc')).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('null (we could not check) when Shopify errors for another reason', async () => {
    const a = { graphql: async () => { throw new Error('Throttled'); } };
    expect(await ensurePixel(a, 'pk_abc')).toBeNull();
  });
});
