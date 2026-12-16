import { beforeEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import {
  listInstallationRepositories,
  mintInstallationToken,
  resetInstallationTokenCacheForTesting,
} from '../lib/connect-native.ts';

// Ported/adapted from the old app's 216-native-custody.test.ts: the in-memory
// token cache and the status classification it lives or dies by.

// A real RSA key: signAppJwt signs for real, so the JWT path is exercised
// end-to-end and only the HTTP exchange is faked.
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ENV = {
  CONVERTLYFT_GITHUB_APP_ID: '12345',
  CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64: Buffer.from(
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
  ).toString('base64'),
};

const NOW_SEC = 1_800_000_000;
const EXPIRES = new Date((NOW_SEC + 3600) * 1000).toISOString();

function mintResponse(status: number, token = 'tok'): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ token, expires_at: EXPIRES }),
    text: async () => `status ${status}`,
  } as unknown as Response;
}

beforeEach(() => resetInstallationTokenCacheForTesting());

describe('mintInstallationToken', () => {
  it('mints once and serves the cache while the token is comfortably alive', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return mintResponse(201, 'tok-1');
    }) as typeof fetch;
    const opts = { env: ENV, fetchImpl, now: () => NOW_SEC };

    const first = await mintInstallationToken('inst-1', opts);
    const second = await mintInstallationToken('inst-1', opts);
    expect(first).toEqual({ ok: true, token: 'tok-1' });
    expect(second).toEqual({ ok: true, token: 'tok-1' });
    expect(calls).toBe(1);
  });

  it('re-mints inside the one-minute skew rather than ride a dying token', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return mintResponse(201, `tok-${calls}`);
    }) as typeof fetch;
    const opts = { env: ENV, fetchImpl };
    await mintInstallationToken('inst-1', { ...opts, now: () => NOW_SEC });
    // 30s before GitHub's expiry: within the 60s skew, so a fresh mint.
    const late = await mintInstallationToken('inst-1', { ...opts, now: () => NOW_SEC + 3600 - 30 });
    expect(late).toEqual({ ok: true, token: 'tok-2' });
    expect(calls).toBe(2);
  });

  it('404 is the owner\'s own action: revoked', async () => {
    const fetchImpl = (async () => mintResponse(404)) as typeof fetch;
    expect(await mintInstallationToken('inst-1', { env: ENV, fetchImpl, now: () => NOW_SEC })).toEqual({
      ok: false,
      reason: 'revoked',
    });
  });

  it('403 (suspended installation) is revoked too', async () => {
    const fetchImpl = (async () => mintResponse(403)) as typeof fetch;
    expect(await mintInstallationToken('inst-1', { env: ENV, fetchImpl, now: () => NOW_SEC })).toEqual({
      ok: false,
      reason: 'revoked',
    });
  });

  it('401 is OUR key problem, never a revocation: unavailable', async () => {
    const fetchImpl = (async () => mintResponse(401)) as typeof fetch;
    expect(await mintInstallationToken('inst-1', { env: ENV, fetchImpl, now: () => NOW_SEC })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it('429 and 5xx are GitHub having a bad afternoon: unavailable', async () => {
    for (const status of [429, 502]) {
      resetInstallationTokenCacheForTesting();
      const fetchImpl = (async () => mintResponse(status)) as typeof fetch;
      expect(await mintInstallationToken('inst-1', { env: ENV, fetchImpl, now: () => NOW_SEC })).toEqual({
        ok: false,
        reason: 'unavailable',
      });
    }
  });

  it('no App configured is unavailable, and nothing is cached', async () => {
    expect(await mintInstallationToken('inst-1', { env: {}, now: () => NOW_SEC })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    const fetchImpl = (async () => mintResponse(201, 'tok-later')) as typeof fetch;
    expect(await mintInstallationToken('inst-1', { env: ENV, fetchImpl, now: () => NOW_SEC })).toEqual({
      ok: true,
      token: 'tok-later',
    });
  });
});

describe('listInstallationRepositories', () => {
  it('paginates until a short page, id and label both owner/name', async () => {
    const pages: string[] = [];
    const fetchImpl = (async (url: string) => {
      const u = String(url);
      if (u.includes('access_tokens')) return mintResponse(201);
      pages.push(u);
      const page = Number(new URL(u).searchParams.get('page'));
      const full = Array.from({ length: page === 1 ? 100 : 1 }, (_, i) => `o/r${page}-${i}`);
      return {
        ok: true,
        status: 200,
        json: async () => ({ repositories: full.map((full_name) => ({ full_name })) }),
      } as unknown as Response;
    }) as typeof fetch;

    const repos = await listInstallationRepositories('inst-1', { env: ENV, fetchImpl, now: () => NOW_SEC });
    expect(repos.length).toBe(101);
    expect(repos[0]).toEqual({ id: 'o/r1-0', label: 'o/r1-0' });
    expect(pages.length).toBe(2);
  });

  it('throws a typed unavailability when the mint is refused', async () => {
    const fetchImpl = (async () => mintResponse(404)) as typeof fetch;
    await expect(
      listInstallationRepositories('inst-1', { env: ENV, fetchImpl, now: () => NOW_SEC }),
    ).rejects.toThrow('revoked');
  });
});
