import { createHmac, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { accountReader } from '../lib/oauth/session';

/** Admin decisions §3 / R4 (slice A9): the consent screen's signed-in reader
 *  reads `__Host-cvl_account` and ignores the old `cvl_account` name. */
const SECRET = 'mcp-host-cookie-secret';
const env = { SUPABASE_JWT_SECRET: SECRET };
function token(): string {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ aud: 'authenticated', sub: randomUUID(), email: 'a@b.example', exp: now + 3600 })).toString('base64url');
  return `${head}.${body}.${createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url')}`;
}
const req = (cookie: string) => new Request('https://convertlyft.example/oauth/authorize', { headers: { cookie } });

describe('the mcp-server reader (oauth/session.ts)', () => {
  it('reads the new name', async () => {
    expect(await accountReader(env)(req(`__Host-cvl_account=${token()}`))).toMatchObject({ email: 'a@b.example' });
  });
  it('ignores the old name, even carrying a valid token', async () => {
    expect(await accountReader(env)(req(`cvl_account=${token()}`))).toBeNull();
  });
});
