import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import {
  createInstallState,
  INSTALL_STATE_TTL_MS,
  installUrl,
  verifyInstallationOwnership,
  verifyInstallState,
  verifyWebhookSignature,
} from '../lib/github-install.ts';

// Ported/adapted from the old app's 218-github-install.test.ts: the two
// signatures that make the install handshake safe, plus the ownership proof.

const ENV = {
  CONNECT_STATE_SECRET: 'test-state-secret',
  CONVERTLYFT_GITHUB_APP_SLUG: 'convertlyft-test',
  CONVERTLYFT_GITHUB_CLIENT_ID: 'cid',
  CONVERTLYFT_GITHUB_CLIENT_SECRET: 'csecret',
  CONVERTLYFT_GITHUB_WEBHOOK_SECRET: 'whsec',
};

const NOW = 1_800_000_000_000;

describe('install state', () => {
  it('round-trips a signed state carrying the workspace AND the initiating account', () => {
    const state = createInstallState('ws-1', 'user-1', NOW, ENV);
    expect(state).toBeTruthy();
    expect(verifyInstallState(state, NOW + 1000, ENV)).toEqual({ ok: true, workspaceId: 'ws-1', userId: 'user-1' });
  });

  it('stamps a random nonce, so two states minted in the same millisecond differ', () => {
    expect(createInstallState('ws-1', 'user-1', NOW, ENV)).not.toBe(createInstallState('ws-1', 'user-1', NOW, ENV));
  });

  it('refuses a state whose account was swapped as bad_signature', () => {
    const state = createInstallState('ws-1', 'user-1', NOW, ENV)!;
    const swapped = state.replace('.user-1.', '.user-2.');
    expect(swapped).not.toBe(state);
    expect(verifyInstallState(swapped, NOW, ENV)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('refuses a forged signature as bad_signature, not expired', () => {
    const state = createInstallState('ws-1', 'user-1', NOW, ENV)!;
    const forged = `${state.slice(0, -1)}${state.endsWith('0') ? '1' : '0'}`;
    expect(verifyInstallState(forged, NOW, ENV)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('refuses a multibyte digest of the same character length as bad_signature, not a throw', () => {
    const state = createInstallState('ws-1', 'user-1', NOW, ENV)!;
    const parts = state.split('.');
    parts[4] = 'é'.repeat(parts[4]!.length);
    expect(verifyInstallState(parts.join('.'), NOW, ENV)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('refuses a state older than the 10-minute TTL', () => {
    expect(INSTALL_STATE_TTL_MS).toBe(10 * 60_000);
    const state = createInstallState('ws-1', 'user-1', NOW, ENV);
    expect(verifyInstallState(state, NOW + INSTALL_STATE_TTL_MS + 1, ENV)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('refuses the old three-part state shape that named no account', () => {
    const digest = createHmac('sha256', ENV.CONNECT_STATE_SECRET).update(`cvl.ghinstall.v1|ws-1.${NOW}`).digest('hex');
    const legacy = `ws-1.${NOW}.${digest}`;
    expect(verifyInstallState(legacy, NOW, ENV)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('refuses malformed and missing states', () => {
    expect(verifyInstallState(null, NOW, ENV)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyInstallState('a.b', NOW, ENV)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyInstallState('.u.0123456789abcdef.1234.abcd', NOW, ENV)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyInstallState('w..0123456789abcdef.1234.abcd', NOW, ENV)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('fails closed when the secret is unset', () => {
    expect(createInstallState('ws-1', 'user-1', NOW, {})).toBeNull();
    expect(verifyInstallState('a.b.c.d.e', NOW, {})).toEqual({ ok: false, reason: 'unconfigured' });
  });
});

describe('install URL', () => {
  it('builds the GitHub install page for the app slug, carrying state', () => {
    const url = installUrl('state-value', ENV);
    expect(url).toBe('https://github.com/apps/convertlyft-test/installations/new?state=state-value');
  });

  it('is null without a slug — the route answers 503, not a broken link', () => {
    expect(installUrl('state-value', {})).toBeNull();
  });
});

describe('webhook signature', () => {
  const sign = (body: string) =>
    `sha256=${createHmac('sha256', ENV.CONVERTLYFT_GITHUB_WEBHOOK_SECRET).update(body, 'utf8').digest('hex')}`;

  it('accepts a correctly signed raw body', () => {
    expect(verifyWebhookSignature('{"a":1}', sign('{"a":1}'), ENV)).toBe(true);
  });

  it('rejects a signature over different bytes — re-serialization is a different body', () => {
    expect(verifyWebhookSignature('{ "a": 1 }', sign('{"a":1}'), ENV)).toBe(false);
  });

  it('rejects a missing header', () => {
    expect(verifyWebhookSignature('{"a":1}', null, ENV)).toBe(false);
  });

  it('rejects everything when the secret is unconfigured — an open door that looks shut', () => {
    expect(verifyWebhookSignature('{"a":1}', sign('{"a":1}'), {})).toBe(false);
  });
});

describe('installation ownership (code exchange)', () => {
  const exchangeOk = {
    ok: true,
    json: async () => ({ access_token: 'u2s-token' }),
  } as unknown as Response;
  const listWith = (ids: number[]) =>
    ({ ok: true, json: async () => ({ installations: ids.map((id) => ({ id })) }) }) as unknown as Response;

  it('fails closed with no code', async () => {
    expect(await verifyInstallationOwnership(null, '42', { env: ENV })).toEqual({ ok: false, reason: 'no_code' });
  });

  it('fails closed when the OAuth client is unconfigured', async () => {
    expect(await verifyInstallationOwnership('code', '42', { env: {} })).toEqual({
      ok: false,
      reason: 'unconfigured',
    });
  });

  it('accepts when the user-to-server list contains the installation', async () => {
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('access_token')) return exchangeOk;
      return listWith([41, 42]);
    }) as typeof fetch;
    expect(await verifyInstallationOwnership('code', '42', { env: ENV, fetchImpl })).toEqual({ ok: true });
  });

  it('refuses an installation the person does not hold — the found-integer attack', async () => {
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('access_token')) return exchangeOk;
      return listWith([41]);
    }) as typeof fetch;
    expect(await verifyInstallationOwnership('code', '42', { env: ENV, fetchImpl })).toEqual({
      ok: false,
      reason: 'not_yours',
    });
  });

  it('refuses a spent or forged code (200 with an error body, no token)', async () => {
    const fetchImpl = (async () => ({
      ok: true,
      json: async () => ({ error: 'bad_verification_code' }),
    })) as unknown as typeof fetch;
    expect(await verifyInstallationOwnership('code', '42', { env: ENV, fetchImpl })).toEqual({
      ok: false,
      reason: 'exchange_failed',
    });
  });
});
