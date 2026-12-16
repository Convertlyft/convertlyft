import { createHmac, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { forgetAccountSessionsForTesting } from '../../../packages/db/src/account-session';
import type { PgDriver } from '../../../packages/db/src/driver';
import { accountReader } from '../lib/oauth/session';

/**
 * The consent screen's "who is signed in" is the account cookie. A token copied
 * before its owner signed out could still press Allow for up to an hour (audit
 * 2026-10-10); with a database, the reader asks auth.sessions too.
 */
const SECRET = 'mcp-logout-secret';
const env = { SUPABASE_JWT_SECRET: SECRET };
beforeEach(() => forgetAccountSessionsForTesting());

function token(sessionId: string): string {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ aud: 'authenticated', sub: randomUUID(), email: 'a@b.example', exp: now + 3600, session_id: sessionId })).toString('base64url');
  return `${head}.${body}.${createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url')}`;
}
const req = (t: string) => new Request('https://convertlyft.example/oauth/authorize', { headers: { cookie: `__Host-cvl_account=${t}` } });
const db = (open: boolean) => ({ query: async () => (open ? [{ one: 1 }] : []) }) as unknown as PgDriver;

describe('accountReader with a database', () => {
  it('nobody is signed in once the session is gone', async () => {
    expect(await accountReader(env, db(false))(req(token(randomUUID())))).toBeNull();
  });
  it('the account, while it is open', async () => {
    expect(await accountReader(env, db(true))(req(token(randomUUID())))).not.toBeNull();
  });
});
