import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * WHAT COUNTS AS YOUR RESULT — the panel's read (owner rulings 15 Nov, Q-S10).
 *
 *   GET /connect/results/counting ?ws   what the site sent in the last 30 days that can be a result, with its count,
 *                                       what counts now, what is suggested, and whether this seat may change it
 *
 * Any member reads it (a member sees the panel read-only); `may_edit` is the owner's or an admin's, the rule the write
 * (PATCH /api/workspaces/[id] results) enforces. No write here.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let admin: Principal;
let member: Principal;
let stranger: Principal;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const PATH = '/connect/results/counting';
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('counting', 'https://plumber.example')).workspace_id;
  owner = await seedPrincipal(db, 'wc-owner@example.com');
  admin = await seedPrincipal(db, 'wc-admin@example.com');
  member = await seedPrincipal(db, 'wc-member@example.com');
  stranger = await seedPrincipal(db, 'wc-stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, admin, 'admin');
  await grant(db, ws, member, 'member');
  await driver.exec(`insert into site_types (workspace_id, type, status) values ($1, 'service', 'estimated')`, [ws]);
  for (const [key, events] of [['form_submit', 18], ['contact_click', 7], ['pageview', 900], ['quote_requested', 3]] as const) {
    await driver.exec(
      `insert into rollup_daily_events (workspace_id, day, event_key, events, visitors, sessions)
       values ($1, (now() at time zone 'UTC')::date - 2, $2, $3, $3, $3)`,
      [ws, key, events],
    );
  }
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('GET /connect/results/counting', () => {
  it('anonymous 401, a stranger 403, no workspace 400', async () => {
    expect((await get(`${PATH}?ws=${ws}`, anonymous)).status).toBe(401);
    expect((await get(`${PATH}?ws=${ws}`, as(stranger))).status).toBe(403);
    expect((await get(PATH, as(owner))).status).toBe(400);
  });

  it('a member reads the list read-only: counts, what counts now, the suggestions (not ticked)', async () => {
    const res = await get(`${PATH}?ws=${ws}`, as(member));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const body = (await res.json()) as Json;
    expect(body).toMatchObject({ windowDays: 30, siteType: 'service', hasStep: true, counting: ['purchase'], may_edit: false });
    expect(body.choices).toEqual([
      { key: 'purchase', events: 0, counts: true, suggested: false, own: false },
      { key: 'form_submit', events: 18, counts: false, suggested: true, own: false },
      { key: 'contact_click', events: 7, counts: false, suggested: true, own: false },
      { key: 'quote_requested', events: 3, counts: false, suggested: false, own: true },
    ]);
  });

  it('the owner and an admin may change it', async () => {
    for (const who of [owner, admin]) {
      const body = (await (await get(`${PATH}?ws=${ws}`, as(who))).json()) as Json;
      expect(body.may_edit, who.email).toBe(true);
    }
  });

  it('a POST is not this route', async () => {
    const res = await fetch(`${base}${PATH}`, { method: 'POST', headers: as(owner), body: JSON.stringify({ ws }) });
    expect(res.status).toBe(404);
  });
});
