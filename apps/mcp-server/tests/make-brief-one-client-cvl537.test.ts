import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createAuthUser } from '../../../packages/db/src/members';
import { attachBillingAccount, setWorkspacePlan } from '../../../packages/db/src/workspace-plan';
import { poolOf } from '../lib/tools/seo-research';
import { createRoomActions } from '../../web/seo-room-actions.mjs';

/**
 * CVL-537 (review of #1856, BLOCKING 1): cvl_seo_make_brief runs make-brief on the MCP door's pool (poolOf). It had only
 * `query`, so the allowance transaction (BEGIN, the account's lock, the gate, the brief saved as queued, COMMIT) went out
 * as separate calls on the door's shared pg.Pool: two presses could both pass, and a connection could be left idle in a
 * transaction holding the account's lock. poolOf now runs a transaction on ONE client (the driver's own), and
 * inTransaction uses it. Here the door's driver tells apart what it ran on its shared pool and what in that transaction.
 */
const OWNER = '00000000-0000-4000-8000-000000000540';
const ON = { CVL_PRICING_V2: '1' };
let cdb: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

beforeAll(async () => {
  cdb = await ConvertlyftDb.openInMemory();
  driver = cdb.rawDriver();
  await createAuthUser(driver, OWNER, 'owner@mcp537.example', null);
  ws = (await cdb.createWorkspace('mcp537.example', 'https://mcp537.example')).workspace_id;
  await attachBillingAccount(driver, ws, OWNER);
  await setWorkspacePlan(driver, ws, 'pro', 'month', 25_000);
});
afterAll(async () => { await cdb.close(); });

describe('make-brief over MCP', () => {
  it('runs the allowance lock, the gate and the brief\'s place in one transaction on one client', async () => {
    const log: Array<['pool' | 'tx', string]> = [];
    const db = {
      query: (sql: string, p?: unknown[]) => { log.push(['pool', sql.trim().toLowerCase()]); return driver.query(sql, p as any[]); },
      exec: (sql: string, p?: unknown[]) => { log.push(['pool', sql.trim().toLowerCase()]); return driver.exec(sql, p as any[]); },
      transaction: <T,>(fn: (tx: PgDriver) => Promise<T>) => driver.transaction((tx) => fn({
        ...tx,
        query: (sql: string, p?: unknown[]) => { log.push(['tx', sql.trim().toLowerCase()]); return tx.query(sql, p as any[]); },
        exec: (sql: string, p?: unknown[]) => { log.push(['tx', sql.trim().toLowerCase()]); return tx.exec(sql, p as any[]); },
      } as PgDriver)),
    };
    const pool = poolOf({ db } as never);
    const actions: any = createRoomActions({ pool, bust: () => {}, chain: { briefs: { advance: async () => 'queued' } }, env: ON });
    const out = await actions['make-brief'](ws, { keyword: 'one client', market: '2840' });
    expect(out?._status).toBeUndefined();

    const where = (re: RegExp) => [...new Set(log.filter(([, s]) => re.test(s)).map(([w]) => w))];
    expect(where(/pg_advisory_xact_lock\(/)).toEqual(['tx']);
    expect(where(/cvl_account_allowances/)).toEqual(['tx']);
    expect(where(/insert into seo_briefs/)).toEqual(['tx']);
    // Never a transaction spelled out on the door's shared pool.
    expect(log.filter(([w, s]) => w === 'pool' && /^(begin|commit|rollback)\b/.test(s))).toEqual([]);
    expect((await driver.query(`select status from seo_briefs where workspace_id = $1 and keyword = 'one client'`, [ws]))[0]).toEqual({ status: 'queued' });
  });
});
