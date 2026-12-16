import { describe, expect, it } from 'vitest';
import { brokeredCredentials, isProxyAuthError } from '../lib/vault.ts';
import { ProxyUpstreamError } from '../lib/google-transport.ts';
import type { ConnectionRow, PgDriver } from '../lib/connections-store.ts';

// The brokered vault branch: the same closed five-outcome mapping as the
// native side, but "credentials" is the account BINDING the proxy acts for —
// never an OAuth token, and include_credentials is never called.

function row(over: Partial<ConnectionRow>): ConnectionRow {
  return {
    id: 'r1',
    provider: 'google_search_console',
    pipedream_account_id: 'apn_1',
    custody: 'pipedream',
    account_ref: 'apn_1',
    environment: 'production',
    asset_ref: 'https://site.example/',
    asset_label: 'https://site.example/',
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

describe('brokeredCredentials — the closed five-outcome mapping, Pipedream custody', () => {
  it('no row at all is disconnected', async () => {
    expect(await brokeredCredentials(fakeDb([]), 'ws-1', 'google_search_console', 'production')).toEqual({
      status: 'disconnected',
    });
  });

  it('a disconnected row is disconnected', async () => {
    const db = fakeDb([row({ status: 'disconnected' })]);
    expect(await brokeredCredentials(db, 'ws-1', 'google_search_console', 'production')).toEqual({
      status: 'disconnected',
    });
  });

  it('a row in another environment is invisible', async () => {
    const db = fakeDb([row({ environment: 'development' })]);
    expect(await brokeredCredentials(db, 'ws-1', 'google_search_console', 'production')).toEqual({
      status: 'disconnected',
    });
  });

  it('a needs_reauth row answers needs_reauth without touching the broker', async () => {
    const db = fakeDb([row({ status: 'needs_reauth' })]);
    expect(await brokeredCredentials(db, 'ws-1', 'google_search_console', 'production')).toEqual({
      status: 'needs_reauth',
    });
  });

  it('connected with no asset picked is needs_selection — never credentials', async () => {
    for (const asset_ref of [null, '']) {
      const db = fakeDb([row({ asset_ref })]);
      expect(await brokeredCredentials(db, 'ws-1', 'google_search_console', 'production')).toEqual({
        status: 'needs_selection',
      });
    }
  });

  it('a native-custody row is none of this branch\'s business: unavailable', async () => {
    const db = fakeDb([row({ custody: 'native' })]);
    expect(await brokeredCredentials(db, 'ws-1', 'google_search_console', 'production')).toEqual({
      status: 'unavailable',
    });
  });

  it('a connected row with no account bound is corrupt state: unavailable', async () => {
    const db = fakeDb([row({ account_ref: null })]);
    expect(await brokeredCredentials(db, 'ws-1', 'google_search_console', 'production')).toEqual({
      status: 'unavailable',
    });
  });

  it('a healthy row is credentials: the account BINDING, plus retrieval metering', async () => {
    const db = fakeDb([row({})]);
    const result = await brokeredCredentials(db, 'ws-1', 'google_search_console', 'production');
    expect(result.status).toBe('credentials');
    if (result.status !== 'credentials') return;
    // account_ref IS the Pipedream account id — and no token exists anywhere
    // in this object for a caller to leak.
    expect(result.credentials).toEqual({ account_id: 'apn_1' });
    expect(result.asset_ref).toBe('https://site.example/');
    expect(result.retrieval_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(db.execs.some((sql) => sql.includes('last_ok_at'))).toBe(true);
    expect(db.execs.some((sql) => sql.includes('connection_usage'))).toBe(true);
  });
});

describe('isProxyAuthError — status-gated positive identification', () => {
  it('auth names on auth statuses count', () => {
    expect(isProxyAuthError(new ProxyUpstreamError(401, 'UNAUTHENTICATED'))).toBe(true);
    expect(isProxyAuthError(new ProxyUpstreamError(400, 'INVALID_GRANT'))).toBe(true);
    expect(isProxyAuthError(new ProxyUpstreamError(403, 'TOKEN_EXPIRED'))).toBe(true);
  });

  it('429 and 5xx are NEVER auth-class, whatever the text says', () => {
    expect(isProxyAuthError(new ProxyUpstreamError(429, 'UNAUTHENTICATED'))).toBe(false);
    expect(isProxyAuthError(new ProxyUpstreamError(503, 'INVALID_GRANT'))).toBe(false);
  });

  it('PERMISSION_DENIED is not auth-class (grant/asset problems, not revocation)', () => {
    expect(isProxyAuthError(new ProxyUpstreamError(403, 'PERMISSION_DENIED'))).toBe(false);
  });

  it('an unnamed error or a non-proxy error is not auth-class', () => {
    expect(isProxyAuthError(new ProxyUpstreamError(401, ''))).toBe(false);
    expect(isProxyAuthError(new Error('401 UNAUTHENTICATED'))).toBe(false);
  });
});
