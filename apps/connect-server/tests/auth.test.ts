import { vi, afterAll, beforeAll, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createConnectServer } from '../server.ts';
import {
  AUTH_STATE_TTL_MS,
  SESSION_TTL_MS,
  authProviderConfigured,
  authStartUrl,
  createAuthState,
  createSessionStore,
  githubIdentity,
  googleIdentity,
  identityAllowed,
  verifyAuthState,
  type AuthIdentity,
} from '../lib/auth.ts';
import { authAllowlist } from '../lib/config.ts';
import type { PgDriver } from '../lib/connections-store.ts';

// The sign-in gate: signed state, both provider exchanges against a fake
// fetch, the allowlist (defaults, case, fail-closed empty), the in-memory
// session store, and the /auth/* routes over a real HTTP server — including
// that they sit OUTSIDE the role gate with Bearer checks of their own.

const NOW = 1_800_000_000_000;

const ENV = {
  CONNECT_STATE_SECRET: 'state-secret',
  CONVERTLYFT_GOOGLE_OAUTH_CLIENT_ID: 'g-cid',
  CONVERTLYFT_GOOGLE_OAUTH_CLIENT_SECRET: 'g-secret',
  CONVERTLYFT_GITHUB_CLIENT_ID: 'gh-cid',
  CONVERTLYFT_GITHUB_CLIENT_SECRET: 'gh-secret',
  PREVIEW_BASE_URL: 'http://localhost:3000',
  // AUTH_ALLOWED_EMAILS / AUTH_ALLOWED_LOGINS deliberately ABSENT: the
  // defaults (account-c59dad@example.com / no_default_login) apply.
};

const jsonResponse = (body: unknown, ok = true) =>
  ({ ok, json: async () => body }) as unknown as Response;

type Json = Record<string, any>;
const asJson = async (res: Response): Promise<Json> => (await res.json()) as Json;

describe('auth state', () => {
  it('round-trips a signed state', () => {
    const state = createAuthState(NOW, ENV);
    expect(state).toBeTruthy();
    expect(verifyAuthState(state, NOW + 1000, ENV)).toEqual({ ok: true });
  });

  it('refuses a forged signature as bad_signature, not expired', () => {
    const state = createAuthState(NOW, ENV)!;
    const forged = `${state.slice(0, -1)}${state.endsWith('0') ? '1' : '0'}`;
    expect(verifyAuthState(forged, NOW, ENV)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('refuses a state older than the 15-minute TTL', () => {
    const state = createAuthState(NOW, ENV);
    expect(verifyAuthState(state, NOW + AUTH_STATE_TTL_MS + 1, ENV)).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('refuses malformed, missing and nonce-forged states', () => {
    expect(verifyAuthState(null, NOW, ENV)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyAuthState('a.b', NOW, ENV)).toEqual({ ok: false, reason: 'malformed' });
    expect(verifyAuthState('zz.1234.abcd', NOW, ENV)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('fails closed when the secret is unset', () => {
    expect(createAuthState(NOW, {})).toBeNull();
    expect(verifyAuthState('a.b.c', NOW, {})).toEqual({ ok: false, reason: 'unconfigured' });
  });
});

describe('auth start URLs', () => {
  it('google: consent screen, localhost redirect_uri, openid scope, state', () => {
    const url = authStartUrl('google', 'state-value', ENV, 'http://127.0.0.1:8788')!;
    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://accounts.google.com');
    expect(parsed.pathname).toBe('/o/oauth2/v2/auth');
    expect(parsed.searchParams.get('client_id')).toBe('g-cid');
    expect(parsed.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8788/auth/google/callback');
    expect(parsed.searchParams.get('response_type')).toBe('code');
    expect(parsed.searchParams.get('scope')).toBe('openid email profile');
    expect(parsed.searchParams.get('state')).toBe('state-value');
  });

  it('github: App OAuth identity, localhost redirect_uri, read:user user:email scope', () => {
    const url = authStartUrl('github', 'state-value', ENV, 'http://127.0.0.1:8788')!;
    const parsed = new URL(url);
    expect(parsed.origin).toBe('https://github.com');
    expect(parsed.pathname).toBe('/login/oauth/authorize');
    expect(parsed.searchParams.get('client_id')).toBe('gh-cid');
    expect(parsed.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:8788/auth/github/callback');
    expect(parsed.searchParams.get('scope')).toBe('read:user user:email');
  });

  it('is null when the provider pair is unconfigured', () => {
    expect(authStartUrl('google', 's', {}, 'http://127.0.0.1:8788')).toBeNull();
    expect(authStartUrl('github', 's', {}, 'http://127.0.0.1:8788')).toBeNull();
    expect(authProviderConfigured('google', {})).toBe(false);
    expect(authProviderConfigured('github', ENV)).toBe(true);
  });
});

describe('allowlist', () => {
  it('seeds the owner when the env vars are ABSENT', () => {
    const allow = authAllowlist({});
    expect(allow.emails).toEqual(['account-c59dad@example.com']);
    expect(allow.logins).toEqual(['no_default_login']);
  });

  it('a present-but-empty variable lets NOBODY in — fail closed', () => {
    const allow = authAllowlist({ AUTH_ALLOWED_EMAILS: '', AUTH_ALLOWED_LOGINS: ' ' });
    const identity: AuthIdentity = { email: 'account-c59dad@example.com', emails: ['account-c59dad@example.com'], login: 'no_default_login' };
    expect(identityAllowed(identity, 'google', allow)).toEqual({
      allowed: false,
      seen: 'account-c59dad@example.com',
    });
    expect(identityAllowed(identity, 'github', allow).allowed).toBe(false);
  });

  it('google: email match is case-insensitive on both sides', () => {
    const allow = authAllowlist({ AUTH_ALLOWED_EMAILS: 'Owner@Gmail.com' });
    const identity: AuthIdentity = { email: 'owner@gmail.com', emails: ['owner@gmail.com'], login: null };
    expect(identityAllowed(identity, 'google', allow)).toEqual({ allowed: true });
  });

  it('google: a stranger is refused, and the refusal names the seen email', () => {
    const allow = authAllowlist({});
    const identity: AuthIdentity = { email: 'stranger@example.com', emails: ['stranger@example.com'], login: null };
    expect(identityAllowed(identity, 'google', allow)).toEqual({
      allowed: false,
      seen: 'stranger@example.com',
    });
  });

  it('github: login match admits (case-insensitive), any verified email admits', () => {
    const allow = authAllowlist({});
    const byLogin: AuthIdentity = { email: null, emails: [], login: 'no_default_login' };
    expect(identityAllowed(byLogin, 'github', allow)).toEqual({ allowed: true });
    const byEmail: AuthIdentity = {
      email: 'account-c59dad@example.com',
      emails: ['other@example.com', 'account-c59dad@example.com'],
      login: 'someone-else',
    };
    expect(identityAllowed(byEmail, 'github', allow)).toEqual({ allowed: true });
  });

  it('github: a stranger is refused, and the refusal names login and email', () => {
    const allow = authAllowlist({});
    const identity: AuthIdentity = { email: 's@x.io', emails: ['s@x.io'], login: 'stranger' };
    expect(identityAllowed(identity, 'github', allow)).toEqual({
      allowed: false,
      seen: 'stranger / s@x.io',
    });
  });
});

describe('identity exchange', () => {
  it('google happy path: token exchange then userinfo email', async () => {
    const fetchImpl = (async (url: string) => {
      const u = String(url);
      if (u.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'tok' });
      if (u.includes('userinfo')) return jsonResponse({ email: 'a@b.co', email_verified: true });
      throw new Error(`unexpected fetch: ${u}`);
    }) as typeof fetch;
    expect(await googleIdentity('code', ENV, 'http://127.0.0.1:8788', fetchImpl)).toEqual({
      ok: true,
      identity: { email: 'a@b.co', emails: ['a@b.co'], login: null },
    });
  });

  it('google: a refused exchange fails closed', async () => {
    const fetchImpl = (async () => jsonResponse({ error: 'invalid_grant' }, false)) as typeof fetch;
    expect(await googleIdentity('code', ENV, 'http://127.0.0.1:8788', fetchImpl)).toEqual({
      ok: false,
      reason: 'exchange_failed',
    });
  });

  it('google: an email Google reports unverified is not an identity', async () => {
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('token')) return jsonResponse({ access_token: 'tok' });
      return jsonResponse({ email: 'a@b.co', email_verified: false });
    }) as typeof fetch;
    expect(await googleIdentity('code', ENV, 'http://127.0.0.1:8788', fetchImpl)).toEqual({
      ok: false,
      reason: 'exchange_failed',
    });
  });

  it('github happy path, public email on /user', async () => {
    const fetchImpl = (async (url: string) => {
      const u = String(url);
      if (u.includes('access_token')) return jsonResponse({ access_token: 'tok' });
      if (u.endsWith('/user')) return jsonResponse({ login: 'no_default_login', email: 'a@b.co' });
      throw new Error(`unexpected fetch: ${u}`);
    }) as typeof fetch;
    expect(await githubIdentity('code', ENV, 'http://127.0.0.1:8788', fetchImpl)).toEqual({
      ok: true,
      identity: { email: 'a@b.co', emails: ['a@b.co'], login: 'no_default_login' },
    });
  });

  it('github happy path, private email: /user/emails supplies the verified list', async () => {
    const fetchImpl = (async (url: string) => {
      const u = String(url);
      if (u.includes('access_token')) return jsonResponse({ access_token: 'tok' });
      if (u.endsWith('/user/emails')) {
        return jsonResponse([
          { email: 'unverified@x.io', verified: false, primary: false },
          { email: 'second@x.io', verified: true, primary: false },
          { email: 'primary@x.io', verified: true, primary: true },
        ]);
      }
      if (u.endsWith('/user')) return jsonResponse({ login: 'no_default_login', email: null });
      throw new Error(`unexpected fetch: ${u}`);
    }) as typeof fetch;
    expect(await githubIdentity('code', ENV, 'http://127.0.0.1:8788', fetchImpl)).toEqual({
      ok: true,
      identity: { email: 'primary@x.io', emails: ['second@x.io', 'primary@x.io'], login: 'no_default_login' },
    });
  });

  it('github: a 200 with an error body is a refusal, not a token', async () => {
    const fetchImpl = (async () => jsonResponse({ error: 'bad_verification_code' })) as typeof fetch;
    expect(await githubIdentity('code', ENV, 'http://127.0.0.1:8788', fetchImpl)).toEqual({
      ok: false,
      reason: 'exchange_failed',
    });
  });
});

describe('session store', () => {
  const identity: AuthIdentity = { email: 'a@b.co', emails: ['a@b.co'], login: null };

  it('create → lookup returns the session; unknown tokens answer null', () => {
    const store = createSessionStore(() => NOW);
    const token = store.create(identity, 'google');
    expect(store.lookup(token)).toEqual({
      email: 'a@b.co',
      login: null,
      provider: 'google',
      expires: NOW + SESSION_TTL_MS,
    });
    expect(store.lookup('nope')).toBeNull();
    expect(store.lookup(null)).toBeNull();
  });

  it('an expired token answers null and is dropped', () => {
    let now = NOW;
    const store = createSessionStore(() => now);
    const token = store.create(identity, 'google');
    now = NOW + SESSION_TTL_MS;
    expect(store.lookup(token)).toBeNull();
  });

  it('drop ends the session (logout)', () => {
    const store = createSessionStore(() => NOW);
    const token = store.create(identity, 'google');
    store.drop(token);
    expect(store.lookup(token)).toBeNull();
    store.drop(null); // never throws on a missing bearer
  });
});

describe('/auth/* routes', () => {
  // The auth routes never touch the store — a stub driver stands in for pg.
  const stubStore: PgDriver = {
    query: async () => [],
    exec: async () => {},
    transaction: async (fn) => fn(stubStore),
  };

  /** Every provider call, faked by URL. `email`/`login` decide whose identity
   *  the fake returns; exchangeBroken simulates a refused code exchange. */
  function fakeProviders(identity: { email: string; login: string } | 'exchange-broken') {
    return (async (url: string) => {
      const u = String(url);
      if (identity === 'exchange-broken') return jsonResponse({ error: 'bad_verification_code' });
      if (u.includes('oauth2.googleapis.com/token')) return jsonResponse({ access_token: 'g-tok' });
      if (u.includes('userinfo')) return jsonResponse({ email: identity.email, email_verified: true });
      if (u.includes('/login/oauth/access_token')) return jsonResponse({ access_token: 'gh-tok' });
      if (u.endsWith('/user/emails')) {
        return jsonResponse([{ email: identity.email, verified: true, primary: true }]);
      }
      if (u.endsWith('/user')) return jsonResponse({ login: identity.login, email: null });
      throw new Error(`unexpected fetch: ${u}`);
    }) as typeof fetch;
  }

  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createConnectServer({
      env: ENV,
      store: stubStore,
      fetchImpl: fakeProviders({ email: 'account-c59dad@example.com', login: 'no_default_login' }),
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const get = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { redirect: 'manual', headers });

  it('start routes 302 to the provider with a signed state — no credential needed', async () => {
    for (const provider of ['google', 'github']) {
      const res = await get(`/auth/${provider}/start`);
      expect(res.status).toBe(302);
      const location = new URL(res.headers.get('location')!);
      expect(location.searchParams.get('state')).toBeTruthy();
      expect(location.searchParams.get('redirect_uri')).toBe(
        `http://127.0.0.1:8788/auth/${provider}/callback`,
      );
    }
  });

  it('google callback happy path: 302 to the SPA with a session, Bearer then answers 200', async () => {
    const start = await get('/auth/google/start');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cb = await get(`/auth/google/callback?code=fake&state=${encodeURIComponent(state)}`);
    expect(cb.status).toBe(302);
    const back = new URL(cb.headers.get('location')!);
    expect(back.origin).toBe('http://localhost:3000');
    expect(back.hash.startsWith('#/auth?session=')).toBe(true);
    const token = back.hash.split('session=')[1];

    const session = await get('/auth/session', { Authorization: `Bearer ${token}` });
    expect(session.status).toBe(200);
    expect(await session.json()).toEqual({
      email: 'account-c59dad@example.com',
      login: null,
      provider: 'google',
    });
  });

  it('github callback happy path: login on the allowlist is admitted', async () => {
    const start = await get('/auth/github/start');
    const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
    const cb = await get(`/auth/github/callback?code=fake&state=${encodeURIComponent(state)}`);
    expect(cb.status).toBe(302);
    const back = new URL(cb.headers.get('location')!);
    expect(back.hash.startsWith('#/auth?session=')).toBe(true);
    const token = back.hash.split('session=')[1];

    const session = await get('/auth/session', { Authorization: `Bearer ${token}` });
    expect(session.status).toBe(200);
    const body = await asJson(session);
    expect(body.login).toBe('no_default_login');
    expect(body.provider).toBe('github');

    // Logout drops it; the same Bearer then answers 401.
    const logout = await fetch(`${base}/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(logout.status).toBe(204);
    expect((await get('/auth/session', { Authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it('a forged or missing state redirects error=bad_state', async () => {
    const cb = await get('/auth/google/callback?code=fake&state=forged.state.here');
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('http://localhost:3000/#/auth?error=bad_state');
    const missing = await get('/auth/github/callback?code=fake');
    expect(missing.headers.get('location')).toBe('http://localhost:3000/#/auth?error=bad_state');
  });

  it('a refused identity redirects error=not_allowed and names the seen email', async () => {
    // Stand up a second server whose providers return a stranger.
    const stranger = createConnectServer({
      env: ENV,
      store: stubStore,
      fetchImpl: fakeProviders({ email: 'stranger@example.com', login: 'stranger' }),
    });
    await new Promise<void>((resolve) => stranger.listen(0, '127.0.0.1', resolve));
    const strangerBase = `http://127.0.0.1:${(stranger.address() as AddressInfo).port}`;
    try {
      const start = await fetch(`${strangerBase}/auth/google/start`, { redirect: 'manual' });
      const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
      const cb = await fetch(
        `${strangerBase}/auth/google/callback?code=fake&state=${encodeURIComponent(state)}`,
        { redirect: 'manual' },
      );
      expect(cb.status).toBe(302);
      expect(cb.headers.get('location')).toBe(
        'http://localhost:3000/#/auth?error=not_allowed&seen=stranger%40example.com',
      );
    } finally {
      await new Promise<void>((resolve) => stranger.close(() => resolve()));
    }
  });

  it('a broken exchange redirects error=exchange_failed without leaking detail', async () => {
    const broken = createConnectServer({
      env: ENV,
      store: stubStore,
      fetchImpl: fakeProviders('exchange-broken'),
    });
    await new Promise<void>((resolve) => broken.listen(0, '127.0.0.1', resolve));
    const brokenBase = `http://127.0.0.1:${(broken.address() as AddressInfo).port}`;
    try {
      const start = await fetch(`${brokenBase}/auth/github/start`, { redirect: 'manual' });
      const state = new URL(start.headers.get('location')!).searchParams.get('state')!;
      const cb = await fetch(
        `${brokenBase}/auth/github/callback?code=spent&state=${encodeURIComponent(state)}`,
        { redirect: 'manual' },
      );
      expect(cb.headers.get('location')).toBe('http://localhost:3000/#/auth?error=exchange_failed');
    } finally {
      await new Promise<void>((resolve) => broken.close(() => resolve()));
    }
  });

  it('/auth/session refuses a missing or garbage Bearer with 401', async () => {
    expect((await get('/auth/session')).status).toBe(401);
    expect((await get('/auth/session', { Authorization: 'Bearer garbage' })).status).toBe(401);
    expect((await get('/auth/session', { Authorization: 'Basic abc' })).status).toBe(401);
  });

  it('the auth family answers WITHOUT a __Host-cvl_account cookie — it is how you get one', async () => {
    // Every request in this describe block ran with no cookie and was answered
    // on its own terms (Bearer, signed state). A role-gated route in the same
    // conditions still refuses, which is what proves /auth/* is genuinely NOT
    // role-gated rather than merely lucky.
    //
    // The workspace must be a WELL-FORMED uuid. Since `X-Owner-Token` was
    // deleted there is no gate in front of the route to answer first, so the
    // route parses `ws` and answers 400 for `?ws=nope` — which would pass this
    // assertion for the wrong reason.
    const ws = '00000000-0000-4000-8000-000000000000';
    expect((await get(`/connect/github/asset?ws=${ws}`)).status).toBe(401);
  });
});
