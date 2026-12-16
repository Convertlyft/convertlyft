import { createHmac, randomUUID } from 'node:crypto';
import type http from 'node:http';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_COOKIE_NAME, readAccount, readAccountToken } from '../lib/account';

/** Admin decisions §3 / R4 (slice A9): the connect service reads
 *  `__Host-cvl_account` and ignores the old `cvl_account` name. */
const SECRET = 'connect-host-cookie-secret';
const env = { SUPABASE_JWT_SECRET: SECRET };
function token(): string {
  const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = Buffer.from(JSON.stringify({ aud: 'authenticated', sub: randomUUID(), email: 'a@b.example', exp: now + 3600 })).toString('base64url');
  return `${head}.${body}.${createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url')}`;
}
const req = (cookie: string) => ({ headers: { cookie } }) as unknown as http.IncomingMessage;

describe('the connect-server reader (account.ts)', () => {
  it('is named __Host-cvl_account', () => {
    expect(ACCOUNT_COOKIE_NAME).toBe('__Host-cvl_account');
  });
  it('reads the new name', async () => {
    const t = token();
    expect(readAccountToken(req(`a=1; __Host-cvl_account=${t}`))).toBe(t);
    expect(await readAccount(req(`__Host-cvl_account=${t}`), env)).not.toBeNull();
  });
  it('ignores the old name, even carrying a valid token', async () => {
    const t = token();
    expect(readAccountToken(req(`cvl_account=${t}`))).toBeNull();
    expect(await readAccount(req(`cvl_account=${t}`), env)).toBeNull();
  });
});
