import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { meaningPass } from '../../../packages/db/src/event-meaning-job.ts';
import type { AskEventMeaning } from '../../../packages/db/src/event-meaning.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PT26 — WHAT THE SITE'S OWN EVENTS MEAN, IN THE ANALYTICS ROOM.
 *
 *   GET  /connect/events/meanings  ?ws                  every custom event key, its meaning, status and why line
 *   POST /connect/events/meaning   {ws, key, meaning}   the one-click correction (meaning null: back to the
 *                                                       estimate, the toast's Undo)
 *
 * Reading is any member's; the correction is the `tasks` right, as every page type write. Refused seats
 * change nothing.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let stranger: Principal;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const ask: AskEventMeaning = async (_q, _s, _a, _c, onCall) => { onCall({ vendor: 'typesafe', status: 'ok' }); return 'intent_step'; };
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });
const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('meanings', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'pt26-owner@example.com');
  member = await seedPrincipal(db, 'pt26-member@example.com');
  stranger = await seedPrincipal(db, 'pt26-stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  for (let s = 1; s <= 3; s += 1) {
    await driver.exec(
      `insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, occurred_at, received_at, properties)
       values ($1, gen_random_uuid(), 'quote_requested', gen_random_uuid(), $2, now() - interval '1 day', now() - interval '1 day', '{"plan":"x"}')`,
      [ws, `s-${s}`],
    );
  }
  await meaningPass(driver, ws, { ask });
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('GET /connect/events/meanings', () => {
  it('any member reads them; anonymous 401, a stranger 403', async () => {
    expect((await get(`/connect/events/meanings?ws=${ws}`, anonymous)).status).toBe(401);
    expect((await get(`/connect/events/meanings?ws=${ws}`, as(stranger))).status).toBe(403);
    const res = await get(`/connect/events/meanings?ws=${ws}`, as(member));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    // 3 visits that sent only quote_requested: the site's visits count them too (same population).
    expect(body).toMatchObject({ windowDays: 30, siteVisits: 3, sitePages: 0 });
    expect(body.windowFrom).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.windowTo).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.readAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(body.events).toHaveLength(1);
    expect(body.events[0]).toMatchObject({ key: 'quote_requested', meaning: 'intent_step', status: 'estimated', visits: 3, events: 3, why: 'Its name has “requested”' });
    expect(JSON.stringify(body)).not.toMatch(/asked_meaning|facts_meaning|props_sig|set_by_token/);
  });
});

describe('POST /connect/events/meaning', () => {
  it('needs the tasks right; the owner corrects in one click, and Undo puts the estimate back', async () => {
    for (const who of [member, stranger]) {
      expect((await post('/connect/events/meaning', { ws, key: 'quote_requested', meaning: 'conversion' }, as(who))).status, who.email).toBe(403);
    }
    expect((await post('/connect/events/meaning', { ws, key: 'quote_requested', meaning: 'nope' }, as(owner))).status).toBe(400);
    expect((await post('/connect/events/meaning', { ws, key: 'never_sent', meaning: 'noise' }, as(owner))).status).toBe(404);
    const set = await post('/connect/events/meaning', { ws, key: 'quote_requested', meaning: 'conversion' }, as(owner));
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ changed: ['quote_requested'], was: [{ key: 'quote_requested', status: 'estimated', meaning: 'intent_step' }] });
    let events = ((await (await get(`/connect/events/meanings?ws=${ws}`, as(member))).json()) as Json).events;
    expect(events[0]).toMatchObject({ status: 'confirmed', meaning: 'conversion', setBy: 'you' });
    expect((await post('/connect/events/meaning', { ws, key: 'quote_requested', meaning: null }, as(owner))).status).toBe(200);
    events = ((await (await get(`/connect/events/meanings?ws=${ws}`, as(member))).json()) as Json).events;
    expect(events[0]).toMatchObject({ status: 'estimated', meaning: 'intent_step', setBy: 'system' });
  });
});
