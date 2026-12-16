import { beforeEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { vaultCredentials } from '../lib/vault.ts';
import { resetInstallationTokenCacheForTesting } from '../lib/connect-native.ts';
import type { ConnectionRow, PgDriver } from '../lib/connections-store.ts';

// The five-outcome classifier, end to end through the native path: row state
// decides what it can, the mint decides the rest, and nothing else exists.

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const ENV = {
  CONVERTLYFT_GITHUB_APP_ID: '12345',
  CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64: Buffer.from(
    privateKey.export({ type: 'pkcs8', format: 'pem' }),
  ).toString('base64'),
};
const NOW_SEC = 1_800_000_000;

function row(over: Partial<ConnectionRow>): ConnectionRow {
  return {
    id: 'r1',
    provider: 'github',
    pipedream_account_id: null,
    custody: 'native',
    account_ref: 'inst-1',
    environment: 'production',
    asset_ref: 'owner/repo',
    asset_label: 'owner/repo',
    status: 'connected',
    connected_at: null,
    last_ok_at: null,
    pending_delete_account_id: null,
    revoke_requested_at: null,
    ...over,
  };
}

function fakeDb(rows: ConnectionRow[]): PgDriver & { execs: string[] } {
  const execs: string[] = [];
  return {
    execs,
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      if (sql.includes('FROM connections')) {
        return rows.filter((r) => r.environment === params[1]) as T[];
      }
      return [] as T[];
    },
    async exec(sql: string): Promise<void> {
      execs.push(sql);
    },
    async transaction<T>(fn: (tx: PgDriver) => Promise<T>): Promise<T> {
      return fn(this);
    },
  };
}

function mintWith(status: number): typeof fetch {
  return (async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ token: 'tok', expires_at: new Date((NOW_SEC + 3600) * 1000).toISOString() }),
    text: async () => `status ${status}`,
  })) as unknown as typeof fetch;
}

beforeEach(() => resetInstallationTokenCacheForTesting());

describe('vaultCredentials — the closed five-outcome mapping', () => {
  it('no row at all is disconnected', async () => {
    expect(await vaultCredentials(fakeDb([]), 'ws-1', 'production')).toEqual({ status: 'disconnected' });
  });

  it('a disconnected row is disconnected', async () => {
    const db = fakeDb([row({ status: 'disconnected' })]);
    expect(await vaultCredentials(db, 'ws-1', 'production')).toEqual({ status: 'disconnected' });
  });

  it('a row in another environment is invisible', async () => {
    const db = fakeDb([row({ environment: 'development' })]);
    expect(await vaultCredentials(db, 'ws-1', 'production')).toEqual({ status: 'disconnected' });
  });

  it('a needs_reauth row answers needs_reauth without a mint', async () => {
    const db = fakeDb([row({ status: 'needs_reauth' })]);
    expect(await vaultCredentials(db, 'ws-1', 'production')).toEqual({ status: 'needs_reauth' });
  });

  it('connected with no repository picked is needs_selection — never credentials', async () => {
    for (const asset_ref of [null, '']) {
      const db = fakeDb([row({ asset_ref })]);
      expect(await vaultCredentials(db, 'ws-1', 'production')).toEqual({ status: 'needs_selection' });
    }
  });

  it('a connected row with no installation bound is corrupt state: unavailable', async () => {
    const db = fakeDb([row({ account_ref: null })]);
    expect(await vaultCredentials(db, 'ws-1', 'production')).toEqual({ status: 'unavailable' });
  });

  it('a brokered-custody row is none of this service\'s business: unavailable', async () => {
    const db = fakeDb([row({ custody: 'pipedream' })]);
    expect(await vaultCredentials(db, 'ws-1', 'production')).toEqual({ status: 'unavailable' });
  });

  it('a 404 mint flips the row and answers needs_reauth', async () => {
    const db = fakeDb([row({})]);
    const result = await vaultCredentials(db, 'ws-1', 'production', {
      env: ENV,
      fetchImpl: mintWith(404),
      now: () => NOW_SEC,
    });
    expect(result).toEqual({ status: 'needs_reauth' });
    expect(db.execs.some((sql) => sql.includes("status = 'needs_reauth'"))).toBe(true);
  });

  it('a 401 mint is unavailable, and the row is NOT flipped', async () => {
    const db = fakeDb([row({})]);
    const result = await vaultCredentials(db, 'ws-1', 'production', {
      env: ENV,
      fetchImpl: mintWith(401),
      now: () => NOW_SEC,
    });
    expect(result).toEqual({ status: 'unavailable' });
    expect(db.execs.some((sql) => sql.includes('needs_reauth'))).toBe(false);
  });

  it('a healthy mint is credentials: token, asset, retrieval metering', async () => {
    const db = fakeDb([row({})]);
    const result = await vaultCredentials(db, 'ws-1', 'production', {
      env: ENV,
      fetchImpl: mintWith(201),
      now: () => NOW_SEC,
    });
    expect(result.status).toBe('credentials');
    if (result.status !== 'credentials') return;
    expect(result.credentials.installation_token).toBe('tok');
    expect(result.asset_ref).toBe('owner/repo');
    expect(result.retrieval_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(db.execs.some((sql) => sql.includes('last_ok_at'))).toBe(true);
    expect(db.execs.some((sql) => sql.includes('connection_usage'))).toBe(true);
  });
});
