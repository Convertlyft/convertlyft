import { beforeEach, describe, expect, it } from 'vitest';
import {
  createPipedreamClient,
  pipedreamConfigured,
  pipedreamProxyTransport,
  resetPipedreamTokenCacheForTesting,
} from '../lib/pipedream.ts';
import { ProxyUpstreamError, buildProxyPath } from '../lib/google-transport.ts';

// The broker client and the proxy transport, over a fake fetch: token mint
// and cache, the PRODUCTION environment pin (the whole reason this service
// reads the right account pool), the accounts contract, and the proxy's
// URL/header discipline. No network, no secrets — fake ids throughout.

const ENV = {
  PIPEDREAM_CLIENT_ID: 'pd-client-test',
  PIPEDREAM_CLIENT_SECRET: 'pd-secret-test',
  PIPEDREAM_PROJECT_ID: 'proj-test',
};

interface SeenCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

function fakePipedream(handler: (call: SeenCall) => { status?: number; body?: unknown }) {
  const calls: SeenCall[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const call: SeenCall = {
      url: String(url),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: (init?.body as string) ?? null,
    };
    calls.push(call);
    const answer = handler(call);
    const status = answer.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => answer.body,
      text: async () => (typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body ?? {})),
    } as Response;
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

const tokenAnswer = { body: { access_token: 'plat-tok', expires_in: 3600 } };

beforeEach(() => resetPipedreamTokenCacheForTesting());

describe('createPipedreamClient', () => {
  it('null when unconfigured — and pipedreamConfigured says so', () => {
    expect(createPipedreamClient({ env: {}, environment: 'production' })).toBeNull();
    expect(pipedreamConfigured({})).toBe(false);
    expect(pipedreamConfigured(ENV)).toBe(true);
  });

  it('mints the platform token once and reuses it across calls', async () => {
    const { calls, fetchImpl } = fakePipedream((call) => {
      if (call.url.includes('/oauth/token')) return tokenAnswer;
      return { body: { data: [] } };
    });
    const client = createPipedreamClient({ env: ENV, environment: 'production', fetchImpl })!;
    await client.listAccounts('ws-1');
    await client.listAccounts('ws-1');
    expect(calls.filter((c) => c.url.includes('/oauth/token'))).toHaveLength(1);
  });

  it('pins x-pd-environment to the configured pool on every call', async () => {
    const { calls, fetchImpl } = fakePipedream((call) => {
      if (call.url.includes('/oauth/token')) return tokenAnswer;
      return { body: { data: [] } };
    });
    const client = createPipedreamClient({ env: ENV, environment: 'production', fetchImpl })!;
    await client.listAccounts('ws-1');
    const list = calls.find((c) => c.url.includes('/accounts'));
    expect(list?.headers['x-pd-environment']).toBe('production');
    expect(list?.headers.authorization).toBe('Bearer plat-tok');
  });

  it('listAccounts answers newest first and maps the app slug', async () => {
    const { fetchImpl } = fakePipedream((call) => {
      if (call.url.includes('/oauth/token')) return tokenAnswer;
      return {
        body: {
          data: [
            { id: 'old', created_at: '2026-01-01T00:00:00Z', healthy: true, app: { name_slug: 'google_search_console' } },
            { id: 'new', created_at: '2026-02-01T00:00:00Z', healthy: false, app: { name_slug: 'google_search_console' } },
          ],
        },
      };
    });
    const client = createPipedreamClient({ env: ENV, environment: 'production', fetchImpl })!;
    const accounts = await client.listAccounts('ws-1');
    expect(accounts.map((a) => a.id)).toEqual(['new', 'old']);
    expect(accounts[0]).toEqual({ id: 'new', app_slug: 'google_search_console', healthy: false });
  });

  it('deleteAccount treats 404 as confirmed gone', async () => {
    const { fetchImpl } = fakePipedream((call) => {
      if (call.url.includes('/oauth/token')) return tokenAnswer;
      return { status: 404, body: {} };
    });
    const client = createPipedreamClient({ env: ENV, environment: 'production', fetchImpl })!;
    expect(await client.deleteAccount('apn_gone')).toBe(true);
  });

  it('a failed accounts list throws the status, never a secret', async () => {
    const { fetchImpl } = fakePipedream((call) => {
      if (call.url.includes('/oauth/token')) return tokenAnswer;
      return { status: 503, body: { error: 'upstream broken with token plat-tok inside' } };
    });
    const client = createPipedreamClient({ env: ENV, environment: 'production', fetchImpl })!;
    await expect(client.listAccounts('ws-1')).rejects.toThrow('503');
    await expect(client.listAccounts('ws-1')).rejects.not.toThrow('plat-tok');
  });
});

describe('pipedreamProxyTransport', () => {
  const proxyUrl = (call: SeenCall) => call.url.includes('/proxy/');

  it('base64url-encodes the upstream into the path and rides the identity in the query', async () => {
    const { calls, fetchImpl } = fakePipedream((call) => {
      if (call.url.includes('/oauth/token')) return tokenAnswer;
      return { body: { rows: [] } };
    });
    const transport = pipedreamProxyTransport(
      { env: ENV, environment: 'production', fetchImpl },
      'ws-1',
      'apn_123',
    );
    await transport.send({
      method: 'POST',
      url: 'https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fsite.example%2F/searchAnalytics/query',
      data: { startDate: '2026-08-01' },
    });
    const proxied = calls.find(proxyUrl)!;
    expect(proxied.url).toContain(`/connect/${ENV.PIPEDREAM_PROJECT_ID}/proxy/`);
    const encoded = /\/proxy\/([^?]+)/.exec(proxied.url)![1]!;
    expect(Buffer.from(encoded, 'base64url').toString('utf8')).toContain('searchAnalytics/query');
    expect(proxied.url).toContain('external_user_id=ws-1');
    expect(proxied.url).toContain('account_id=apn_123');
    expect(proxied.headers['x-pd-environment']).toBe('production');
    expect(proxied.headers.authorization).toBe('Bearer plat-tok');
    expect(proxied.body).toBe(JSON.stringify({ startDate: '2026-08-01' }));
  });

  it('refuses a non-Google upstream host before any network call', async () => {
    const { calls, fetchImpl } = fakePipedream(() => tokenAnswer);
    const transport = pipedreamProxyTransport(
      { env: ENV, environment: 'production', fetchImpl },
      'ws-1',
      'apn_123',
    );
    await expect(
      transport.send({ method: 'GET', url: 'https://evil.example/steal' }),
    ).rejects.toThrow('not allowed');
    expect(calls).toHaveLength(0);
  });

  it('a non-2xx upstream throws ProxyUpstreamError with status and the vendor token', async () => {
    const { fetchImpl } = fakePipedream((call) => {
      if (call.url.includes('/oauth/token')) return tokenAnswer;
      return { status: 403, body: { error: { status: 'PERMISSION_DENIED', message: 'secret-ish detail' } } };
    });
    const transport = pipedreamProxyTransport(
      { env: ENV, environment: 'production', fetchImpl },
      'ws-1',
      'apn_123',
    );
    const error: any = await transport
      .send({ method: 'GET', url: 'https://mybusinessaccountmanagement.googleapis.com/v1/accounts' })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProxyUpstreamError);
    expect(error.status).toBe(403);
    expect(error.token).toBe('PERMISSION_DENIED');
    expect(error.message).not.toContain('secret-ish detail');
  });

  it('buildProxyPath guards the one choke point', () => {
    expect(() => buildProxyPath('p', 'not a url')).toThrow('not a valid URL');
    expect(() => buildProxyPath('p', 'https://www.googleapis.com.evil.com/x')).toThrow('not allowed');
  });

  // S14. The proxy injects the TENANT'S credentials for whichever app the
  // account belongs to, so each lane names its own upstream and is held to it.
  it('admits api.github.com for the github lane ONLY — one named host, never a wildcard', async () => {
    expect(() => buildProxyPath('p', 'https://api.github.com/user/repos', 'github')).not.toThrow();
    // The lanes do not leak into each other.
    expect(() => buildProxyPath('p', 'https://api.github.com/user/repos')).toThrow('not allowed');
    expect(() => buildProxyPath('p', 'https://www.googleapis.com/webmasters/v3/sites', 'github')).toThrow('not allowed');
    // One host: not its siblings, not a lookalike, not the Copilot host
    // Pipedream's catalogue also lists for the app.
    for (const url of [
      'https://github.com/x',
      'https://uploads.github.com/x',
      'https://api.github.com.evil.com/x',
      'https://evilapi.github.com/x',
      'https://api.githubcopilot.com/x',
    ]) {
      expect(() => buildProxyPath('p', url, 'github'), url).toThrow('not allowed');
    }

    const { calls, fetchImpl } = fakePipedream(() => tokenAnswer);
    const transport = pipedreamProxyTransport(
      { env: ENV, environment: 'production', fetchImpl },
      'ws-1',
      'apn_123',
      'github',
    );
    await expect(transport.send({ method: 'GET', url: 'https://github.com/steal' })).rejects.toThrow('not allowed');
    expect(calls).toHaveLength(0);
  });
});
