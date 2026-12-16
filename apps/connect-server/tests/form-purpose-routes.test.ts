import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { purposeForms } from '../../../packages/db/src/page-types/form-store.ts';
import type { AskFormPurpose, FormRow } from '../../../packages/db/src/page-types/forms.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PT25 — THE PAGE TYPES ROOM'S FORMS.
 *
 *   GET  /connect/page-types/forms         ?ws                   every distinct form, under the pages that hold it
 *   POST /connect/page-types/form-purpose  {ws, id, purpose}     the one-click correction (purpose null: back
 *                                                                to the estimate, the toast's Undo)
 *
 * Reading is any member's (the room shows forms to every seat); the correction is the `tasks` right, as
 * every page type write. Refused seats change nothing.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let tasker: Principal;
let stranger: Principal;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const page = (path: string, forms: unknown[]): FormRow & Record<string, unknown> => ({
  url: `https://a.example${path}`, statusCode: 200, bodyAudited: true, title: path,
  pageFacts: { v: 1, schemaTypes: [], ogType: null, platform: 'other', product: null, forms, ctas: [], ctasChrome: [] } as never,
});
const NEWS = { actionHost: 'a.example', method: 'post', inputs: ['email'], cartAdd: false };
const ask: AskFormPurpose = async (_q, _s, _a, _c, onCall) => { onCall({ vendor: 'typesafe', status: 'ok' }); return 'newsletter'; };

const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });
const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('forms', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'pt25-owner@example.com');
  member = await seedPrincipal(db, 'pt25-member@example.com');
  stranger = await seedPrincipal(db, 'pt25-stranger@example.com');
  tasker = await seedPrincipal(db, 'pt25-tasker@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await grant(db, ws, tasker, 'member');
  await driver.exec(`update workspace_members set rights = $2 where user_id = $1`, [tasker.userId, ['tasks']]);
  await purposeForms(driver as never, ws, 'run-1', [page('/', [NEWS]), page('/about', [NEWS]), page('/blog', [NEWS])], { ask });
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('GET /connect/page-types/forms', () => {
  it('any member reads the forms; anonymous 401, a stranger 403', async () => {
    expect((await get(`/connect/page-types/forms?ws=${ws}`, anonymous)).status).toBe(401);
    expect((await get(`/connect/page-types/forms?ws=${ws}`, as(stranger))).status).toBe(403);
    const res = await get(`/connect/page-types/forms?ws=${ws}`, as(member));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.forms).toHaveLength(1);
    expect(body.forms[0]).toMatchObject({ purpose: 'newsletter', status: 'estimated', pages: ['/', '/about', '/blog'], pageCount: 3, fields: ['email'] });
    expect(JSON.stringify(body)).not.toMatch(/asked_purpose|rules_purpose|set_by_user|set_by_token/);
  });
});

describe('POST /connect/page-types/form-purpose', () => {
  it('needs the tasks right; the owner corrects in one click, and Undo puts the estimate back', async () => {
    const id = ((await (await get(`/connect/page-types/forms?ws=${ws}`, as(owner))).json()) as Json).forms[0].id;
    for (const who of [member, stranger]) {
      expect((await post('/connect/page-types/form-purpose', { ws, id, purpose: 'lead' }, as(who))).status, who.email).toBe(403);
    }
    expect((await post('/connect/page-types/form-purpose', { ws, id, purpose: 'nope' }, as(owner))).status).toBe(400);
    const set = await post('/connect/page-types/form-purpose', { ws, id, purpose: 'lead' }, as(owner));
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ changed: [id], was: [{ id, status: 'estimated', purpose: 'newsletter' }] });
    let forms = ((await (await get(`/connect/page-types/forms?ws=${ws}`, as(member))).json()) as Json).forms;
    expect(forms[0]).toMatchObject({ status: 'confirmed', purpose: 'lead', setBy: 'you' });
    expect((await post('/connect/page-types/form-purpose', { ws, id, purpose: null }, as(owner))).status).toBe(200);
    forms = ((await (await get(`/connect/page-types/forms?ws=${ws}`, as(member))).json()) as Json).forms;
    expect(forms[0]).toMatchObject({ status: 'estimated', purpose: 'newsletter', setBy: 'system' });
  });

  it('Undo restores the form exactly as it was — set by the teammate stays set by the teammate', async () => {
    const id = ((await (await get(`/connect/page-types/forms?ws=${ws}`, as(owner))).json()) as Json).forms[0].id;
    expect((await post('/connect/page-types/form-purpose', { ws, id, purpose: 'lead' }, as(tasker))).status).toBe(200);
    expect((await post('/connect/page-types/form-purpose', { ws, id, purpose: 'other' }, as(owner))).status).toBe(200);
    expect((await post('/connect/page-types/form-purpose', { ws, id, undo: true, expect: { status: 'confirmed', purpose: 'lead' } }, as(owner))).status).toBe(409);
    expect((await post('/connect/page-types/form-purpose', { ws, id, undo: true, expect: { status: 'confirmed', purpose: 'other' } }, as(owner))).status).toBe(200);
    const forms = ((await (await get(`/connect/page-types/forms?ws=${ws}`, as(member))).json()) as Json).forms;
    expect(forms[0]).toMatchObject({ status: 'confirmed', purpose: 'lead', setBy: 'teammate' });
  });
});
