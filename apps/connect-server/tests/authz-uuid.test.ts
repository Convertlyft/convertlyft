import { describe, expect, it } from 'vitest';
import type http from 'node:http';
import { createRequireRole } from '../lib/authz.ts';
import { AUTHZ_ENV } from './authz-fixtures.ts';

/** 2026-10-15 audit: a malformed workspace id is refused at the gate, never sent to Postgres as a uuid. */
describe('requireRole — workspace id boundary', () => {
  it('answers 400 for a non-uuid without touching the store', async () => {
    const store = { query: async () => { throw new Error('store touched'); } } as never;
    const requireRole = createRequireRole({ store, env: AUTHZ_ENV });
    const req = { headers: {}, method: 'GET' } as http.IncomingMessage;
    expect(await requireRole(req, "x' or 1=1", 'member')).toEqual({ ok: false, status: 400, error: 'invalid workspace id' });
  });
});
