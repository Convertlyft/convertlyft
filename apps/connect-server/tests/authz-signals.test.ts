import type http from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { resetSignalThrottleForTesting, setCaptureSinkForTesting, type CapturedError } from '../../../packages/db/src/server-errors.ts';
import { createRequireRole } from '../lib/authz.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Spine PR4: a request for a workspace the caller is not in is a security signal
 * (authz.cross_workspace_refused, a warning; 20 in 15 min pages). A member refused a
 * right is not: that is the product working, not someone probing.
 */

let db: ConvertlyftDb;
let ws: string;
let stranger: Principal;
let member: Principal;
const captured: CapturedError[] = [];

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  stranger = await seedPrincipal(db, 'stranger@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  await grant(db, ws, member, 'member');
});
afterAll(() => db.close());
beforeEach(() => {
  captured.length = 0;
  resetSignalThrottleForTesting();
  setCaptureSinkForTesting((r) => captured.push(r));
});
afterEach(() => {
  setCaptureSinkForTesting(null);
  resetSignalThrottleForTesting();
});

const ask = (who: Principal, required: 'member' | 'owner') =>
  createRequireRole({ store: db.rawDriver() as never, env: AUTHZ_ENV as never })(
    { method: 'GET', headers: as(who) } as unknown as http.IncomingMessage, ws, required);

describe('a cross-workspace refusal is a signal', () => {
  it('a non-member is refused and counted, with no id in the record', async () => {
    expect((await ask(stranger, 'member')).ok).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(captured.map((c) => [c.type, c.context?.level])).toEqual([['authz.cross_workspace_refused', 'warning']]);
    expect(JSON.stringify(captured[0])).not.toMatch(new RegExp(`${ws}|${stranger.userId}|example\\.com`));
  });

  it('THE CONTROL: a member refused a right is not counted', async () => {
    expect((await ask(member, 'owner')).ok).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(captured).toEqual([]);
  });
});
