import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHmac, generateKeyPairSync, sign as signWith } from 'node:crypto';
import type http from 'node:http';
import {
  readAccount,
  readAccountToken,
  readCookie,
  resetProjectKeysForTesting,
  verifyAccountToken,
} from '../lib/account.ts';
import { JWT_SECRET } from './authz-fixtures.ts';

/**
 * THE IDENTITY PORT — `lib/account.ts` against `staging/api/_lib/account.mjs:87-138`.
 *
 * This service had no user identity at all until Phase 2, so every membership
 * check now rests on this one function. It is a deliberate port rather than a
 * rewrite, and what a port needs proving about it is not that the happy path
 * works — `board-authz.test.ts` shows that forty times over — but that **every
 * refusal in the original still refuses here**. A verifier that accepts one
 * token it should not is a verifier that authorises anybody.
 *
 * ES256 IS THE ONE THAT MATTERS MOST. It is what Supabase actually issues, and
 * an HS256-only verifier is what took production down on 2026-08-13
 * (`account.mjs:14-19`). It is exercised here against a real generated key
 * served through a stubbed JWKS endpoint, including the ieee-p1363 encoding a
 * JWT uses and `node:crypto` does not assume.
 */

const b64 = (obj: unknown): string => Buffer.from(JSON.stringify(obj)).toString('base64url');
const now = (): number => Math.floor(Date.now() / 1000);

const ENV = { SUPABASE_JWT_SECRET: JWT_SECRET };

/** A token with an arbitrary header — the point is the header, so it is a param. */
function token(header: Record<string, unknown>, claims: Record<string, unknown>, secret = JWT_SECRET) {
  const h = b64(header);
  const p = b64(claims);
  const sig = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${sig}`;
}

const goodClaims = (over: Record<string, unknown> = {}) => ({
  aud: 'authenticated',
  sub: 'user-1',
  email: 'someone@example.com',
  exp: now() + 3600,
  ...over,
});

afterEach(() => {
  resetProjectKeysForTesting();
  vi.unstubAllGlobals();
});

describe('what it accepts', () => {
  it('an HS256 token signed with the configured secret', async () => {
    const t = token({ alg: 'HS256', typ: 'JWT' }, goodClaims());
    expect(await verifyAccountToken(t, ENV)).toEqual({
      userId: 'user-1',
      email: 'someone@example.com',
      name: null,
      provider: null,
      aal: null, // H7: no assurance claim on this token
    });
  });

  it('carries the display claims through — full_name, then name, then null', async () => {
    const full = token(
      { alg: 'HS256' },
      goodClaims({ user_metadata: { full_name: 'A Person', name: 'ignored' }, app_metadata: { provider: 'google' } }),
    );
    expect(await verifyAccountToken(full, ENV)).toMatchObject({ name: 'A Person', provider: 'google' });

    const fallback = token({ alg: 'HS256' }, goodClaims({ user_metadata: { name: 'Second Choice' } }));
    expect(await verifyAccountToken(fallback, ENV)).toMatchObject({ name: 'Second Choice' });
  });
});

describe('what it refuses — the closed algorithm set', () => {
  it('refuses alg "none", however well-formed the rest is', async () => {
    const h = b64({ alg: 'none' });
    const p = b64(goodClaims());
    expect(await verifyAccountToken(`${h}.${p}.`, ENV)).toBeNull();
  });

  it('refuses an algorithm it has no verifier for', async () => {
    for (const alg of ['HS512', 'HS384', 'PS256', 'EdDSA', '']) {
      expect(await verifyAccountToken(token({ alg }, goodClaims()), ENV)).toBeNull();
    }
  });

  it('refuses ES256 and RS256 with no kid — there is nothing to look the key up by', async () => {
    for (const alg of ['ES256', 'RS256']) {
      expect(await verifyAccountToken(token({ alg }, goodClaims()), ENV)).toBeNull();
    }
  });
});

describe('what it refuses — signature and claims', () => {
  it('refuses a token signed with a different secret', async () => {
    expect(await verifyAccountToken(token({ alg: 'HS256' }, goodClaims(), 'not-the-secret'), ENV)).toBeNull();
  });

  it('refuses a tampered payload', async () => {
    const t = token({ alg: 'HS256' }, goodClaims());
    const [h, , s] = t.split('.');
    const forged = `${h}.${b64(goodClaims({ sub: 'somebody-else' }))}.${s}`;
    expect(await verifyAccountToken(forged, ENV)).toBeNull();
  });

  it('FAILS CLOSED when SUPABASE_JWT_SECRET is unset — no per-boot fallback', async () => {
    expect(await verifyAccountToken(token({ alg: 'HS256' }, goodClaims()), {})).toBeNull();
    expect(await verifyAccountToken(token({ alg: 'HS256' }, goodClaims()), { SUPABASE_JWT_SECRET: '' })).toBeNull();
  });

  it('refuses an expired token, and one with no exp at all', async () => {
    expect(await verifyAccountToken(token({ alg: 'HS256' }, goodClaims({ exp: now() - 1 })), ENV)).toBeNull();
    const { exp: _drop, ...noExp } = goodClaims();
    expect(await verifyAccountToken(token({ alg: 'HS256' }, noExp), ENV)).toBeNull();
  });

  it('requires both sub and email', async () => {
    const { sub: _s, ...noSub } = goodClaims();
    const { email: _e, ...noEmail } = goodClaims();
    expect(await verifyAccountToken(token({ alg: 'HS256' }, noSub), ENV)).toBeNull();
    expect(await verifyAccountToken(token({ alg: 'HS256' }, noEmail), ENV)).toBeNull();
  });

  it('refuses anything that is not three dot-separated parts', async () => {
    for (const t of ['', 'a', 'a.b', 'a.b.c.d', '...']) {
      expect(await verifyAccountToken(t, ENV)).toBeNull();
    }
  });

  it('refuses a header or payload that is not JSON', async () => {
    const notJson = Buffer.from('nonsense', 'utf8').toString('base64url');
    expect(await verifyAccountToken(`${notJson}.${b64(goodClaims())}.x`, ENV)).toBeNull();
    const h = b64({ alg: 'HS256' });
    const sig = createHmac('sha256', JWT_SECRET).update(`${h}.${notJson}`).digest('base64url');
    expect(await verifyAccountToken(`${h}.${notJson}.${sig}`, ENV)).toBeNull();
  });
});

/**
 * The scheme production actually uses. A JWT carries an ES signature as raw
 * r‖s; `node:crypto` verifies DER by default, so getting this wrong looks like
 * "every real cookie is invalid" — which is what the 2026-08-13 outage was.
 */
describe('ES256 against the project JWKS', () => {
  const ES_ENV = { ...ENV, SUPABASE_URL: 'https://project.supabase.co' };

  function es256Setup(kid = 'key-1') {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256', use: 'sig' };
    const mint = (claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'ES256', kid }) => {
      const h = b64(header);
      const p = b64(claims);
      const sig = signWith('sha256', Buffer.from(`${h}.${p}`), {
        key: privateKey,
        dsaEncoding: 'ieee-p1363',
      });
      return `${h}.${p}.${sig.toString('base64url')}`;
    };
    return { jwk, mint };
  }

  const serveJwks = (keys: unknown[]) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ keys }) })),
    );

  it('accepts a token signed by a key the project publishes', async () => {
    const { jwk, mint } = es256Setup();
    serveJwks([jwk]);
    expect(await verifyAccountToken(mint(goodClaims()), ES_ENV)).toMatchObject({ userId: 'user-1' });
  });

  it('refuses a kid the project does not publish', async () => {
    const { jwk, mint } = es256Setup('key-1');
    serveJwks([jwk]);
    expect(await verifyAccountToken(mint(goodClaims(), { alg: 'ES256', kid: 'key-2' }), ES_ENV)).toBeNull();
  });

  it('refuses a token signed by a key that is NOT the published one', async () => {
    const published = es256Setup('key-1');
    const attacker = es256Setup('key-1');
    serveJwks([published.jwk]);
    expect(await verifyAccountToken(attacker.mint(goodClaims()), ES_ENV)).toBeNull();
  });

  it('refuses everything when SUPABASE_URL is unset — there is nowhere to fetch a key from', async () => {
    const { jwk, mint } = es256Setup();
    serveJwks([jwk]);
    expect(await verifyAccountToken(mint(goodClaims()), ENV)).toBeNull();
  });

  it('does not buy an outbound fetch per request — a forged kid is cheap to refuse', async () => {
    const { jwk, mint } = es256Setup();
    const fetchSpy = vi.fn(async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }));
    vi.stubGlobal('fetch', fetchSpy);
    await verifyAccountToken(mint(goodClaims()), ES_ENV);
    for (let i = 0; i < 5; i++) {
      await verifyAccountToken(mint(goodClaims(), { alg: 'ES256', kid: 'forged' }), ES_ENV);
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe('reading the cookie off a request', () => {
  const req = (cookie?: string) => ({ headers: cookie ? { cookie } : {} }) as unknown as http.IncomingMessage;

  it('picks __Host-cvl_account out of a header that holds several cookies', () => {
    expect(readAccountToken(req('other=1; __Host-cvl_account=abc.def.ghi; another=2'))).toBe('abc.def.ghi');
  });

  it('keeps the base64url padding — a value is split on the FIRST = only', () => {
    expect(readCookie(req('__Host-cvl_account=a=b=c'), '__Host-cvl_account')).toBe('a=b=c');
  });

  it('answers null for an absent header, an absent cookie and an empty value', () => {
    expect(readAccountToken(req())).toBeNull();
    expect(readAccountToken(req('other=1'))).toBeNull();
    expect(readAccountToken(req('__Host-cvl_account='))).toBeNull();
  });
});

/**
 * H12 (SPEED-SCALE-BUILD): connect-server's readAccount asks auth.sessions for
 * the session the token names, like the app and MCP doors, so a signed-out
 * cookie is refused on every surface. A database error refuses too.
 */
describe('readAccount — revocation (H12)', () => {
  const sid = '178eec25-9ac1-45e6-894a-7331dde76ec3';
  const cookieReq = (t: string) => ({ headers: { cookie: `__Host-cvl_account=${t}` } }) as unknown as http.IncomingMessage;
  const db = (answer: 'open' | 'gone' | 'throws') => ({
    query: async <T,>(): Promise<T[]> => {
      if (answer === 'throws') throw new Error('pooler down');
      return (answer === 'open' ? [{ x: 1 }] : []) as T[];
    },
  });

  it('refuses a token whose session is gone, accepts it while open, refuses on a DB error', async () => {
    const forget = (globalThis as Record<string, unknown>).__cvlAccountSessionsOpen__ as Map<string, number> | undefined;
    const t = token({ alg: 'HS256', typ: 'JWT' }, goodClaims({ session_id: sid }));
    forget?.clear();
    expect(await readAccount(cookieReq(t), ENV, db('gone'))).toBeNull();
    (globalThis as Record<string, unknown>).__cvlAccountSessionsOpen__ = new Map();
    expect(await readAccount(cookieReq(t), ENV, db('throws'))).toBeNull();
    expect((await readAccount(cookieReq(t), ENV, db('open')))?.userId).toBe('user-1');
  });

  it('a token with no session claim is checked by signature only', async () => {
    const t = token({ alg: 'HS256', typ: 'JWT' }, goodClaims());
    expect((await readAccount(cookieReq(t), ENV, db('gone')))?.userId).toBe('user-1');
  });
});
