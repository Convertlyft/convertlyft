import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { JWT_SECRET, grant, seedPrincipal, seedSentKeys, type Principal } from './authz-fixtures.ts';

/**
 * The Funnels routes over a REAL migrated schema (pglite): the role
 * gate, the workspace gate, the create/rename/steps/delete/accept actions, the
 * refusal that protects the workspace's stage model, and the suggestion read.
 *
 * Every test is written so reverting the behaviour turns it red.
 *
 * SINCE PHASE 2 these routes also resolve `(user, workspace) -> role` — writes
 * need `owner`, the two reads need `member` — so every request here carries the
 * workspace owner's `__Host-cvl_account` cookie as well as the shared secret. What
 * each refusal is worth on its own is `funnel-authz.test.ts`; this file is
 * about what the routes DO for somebody entitled to use them.
 */

const ENV = {
  PREVIEW_BASE_URL: 'http://localhost:3000',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;
let server: Server;
let base: string;

/** `cookie` is filled in by `beforeAll`, once the account it names exists. */
const authed: Record<string, string> = { 'content-type': 'application/json' };
/** Owner of BOTH workspaces — this file crosses between them deliberately. */
let owner: Principal;

const post = (body: unknown, headers: Record<string, string> = authed) =>
  fetch(`${base}/connect/funnels`, { method: 'POST', headers, body: JSON.stringify(body) });

type Json = Record<string, any>;
const asJson = async (res: Response): Promise<Json> => (await res.json()) as Json;

const list = async (workspace = ws) => {
  const res = await fetch(`${base}/connect/funnels?ws=${workspace}`, { headers: authed });
  return { status: res.status, body: await asJson(res) };
};

const steps = [
  { eventKey: 'pageview', pathContains: '/pricing' },
  { eventKey: 'contact_click', pathContains: null },
];

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = (db as unknown as { driver: PgDriver }).driver;
  ws = (await db.createWorkspace('funnel routes')).workspace_id;
  otherWs = (await db.createWorkspace('funnel routes neighbour')).workspace_id;
  await seedSentKeys(db, driver, ws);
  await seedSentKeys(db, driver, otherWs);
  owner = await seedPrincipal(db, 'owner@example.com');
  // OWNER OF BOTH, deliberately: the cross-tenant case below names `otherWs`
  // and expects the ROUTE's own workspace scoping to answer 404. Owning only
  // one would make that case a 403 from the role gate and stop testing the
  // scoping it was written for.
  await grant(db, ws, owner, 'owner');
  await grant(db, otherWs, owner, 'owner');
  authed.cookie = owner.cookie;
  server = createConnectServer({ env: ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('the gates', () => {
  it('refuses every funnel route to a caller with no __Host-cvl_account cookie', async () => {
    const noToken = { 'content-type': 'application/json' };
    expect((await fetch(`${base}/connect/funnels?ws=${ws}`)).status).toBe(401);
    expect((await fetch(`${base}/connect/funnels/suggest?ws=${ws}`)).status).toBe(401);
    expect((await post({ ws, action: 'create', name: 'x', steps }, noToken)).status).toBe(401);
  });

  it('refuses a missing or malformed workspace', async () => {
    expect((await fetch(`${base}/connect/funnels`, { headers: authed })).status).toBe(400);
    expect((await fetch(`${base}/connect/funnels?ws=not-a-uuid`, { headers: authed })).status).toBe(400);
    expect((await post({ action: 'create', name: 'x', steps })).status).toBe(400);
  });

  it('answers 404 for an action it does not have', async () => {
    const res = await post({ ws, action: 'drop_everything' });
    expect(res.status).toBe(404);
    expect((await asJson(res)).error).toBe('unknown_action');
  });
});

describe('creating, listing, renaming and deleting', () => {
  it('lists the seeded stage model before anything is created', async () => {
    const { status, body } = await list();
    expect(status).toBe(200);
    expect(body.funnels).toHaveLength(1);
    expect(body.funnels[0].kind).toBe('stage_model');
  });

  it('creates a named funnel and returns it with step ids', async () => {
    const res = await post({ ws, action: 'create', name: 'Pricing to contact', steps });
    expect(res.status).toBe(200);
    const { funnel } = await asJson(res);
    expect(funnel.name).toBe('Pricing to contact');
    expect(funnel.kind).toBe('steps');
    expect(funnel.source).toBe('owner');
    expect(funnel.steps).toHaveLength(2);
    expect(funnel.steps[0].id).toMatch(/^[0-9a-f-]{36}$/);
    expect(funnel.steps[0].pathContains).toBe('/pricing');

    const { body } = await list();
    expect(body.funnels.map((f: { name: string }) => f.name)).toContain('Pricing to contact');

    // ...and renaming keeps every id.
    const renamed = await post({ ws, action: 'rename', funnel_id: funnel.id, name: 'Renamed' });
    const after = (await asJson(renamed)).funnel;
    expect(after.id).toBe(funnel.id);
    expect(after.steps.map((s: { id: string }) => s.id)).toEqual(
      funnel.steps.map((s: { id: string }) => s.id),
    );

    const gone = await post({ ws, action: 'delete', funnel_id: funnel.id });
    expect(gone.status).toBe(200);
    expect((await list()).body.funnels).toHaveLength(1);
  });

  it('saves a new step list and keeps the ids the caller sent back', async () => {
    const created = (await asJson(await post({ ws, action: 'create', name: 'Editable', steps })))
      .funnel;
    const [one, two] = created.steps;
    const res = await post({
      ws,
      action: 'steps',
      funnel_id: created.id,
      steps: [
        { id: two.id, eventKey: two.eventKey, pathContains: two.pathContains },
        { id: one.id, eventKey: one.eventKey, pathContains: '/plans' },
      ],
    });
    const saved = (await asJson(res)).funnel;
    expect(saved.steps.map((s: { id: string }) => s.id)).toEqual([two.id, one.id]);
    expect(saved.steps[1].pathContains).toBe('/plans');
    await post({ ws, action: 'delete', funnel_id: created.id });
  });

  it('refuses to delete the stage model with a 409 and a sentence, and it survives', async () => {
    const stageModel = (await list()).body.funnels.find(
      (f: { kind: string }) => f.kind === 'stage_model',
    );
    const res = await post({ ws, action: 'delete', funnel_id: stageModel.id });
    expect(res.status).toBe(409);
    const body = await asJson(res);
    expect(body.error).toBe('stage_model');
    expect(body.reason).toContain('cannot be deleted');
    expect((await list()).body.funnels.some((f: { id: string }) => f.id === stageModel.id)).toBe(true);
  });

  it('cannot reach another workspace’s funnel by id', async () => {
    const mine = (await asJson(await post({ ws, action: 'create', name: 'Private', steps }))).funnel;
    expect((await post({ ws: otherWs, action: 'rename', funnel_id: mine.id, name: 'x' })).status).toBe(404);
    expect((await post({ ws: otherWs, action: 'delete', funnel_id: mine.id })).status).toBe(404);
    expect((await list()).body.funnels.some((f: { id: string }) => f.id === mine.id)).toBe(true);
    await post({ ws, action: 'delete', funnel_id: mine.id });
  });
});

describe('input the funnel compiler could not run is refused at save time', () => {
  it('refuses a bad event key, too many steps, and an over-long page filter', async () => {
    const cases: Array<[string, unknown]> = [
      ['bad event key', [{ eventKey: "x'; drop table events_v2; --" }]],
      ['seven steps', Array.from({ length: 7 }, () => ({ eventKey: 'pageview' }))],
      ['no steps', []],
      ['long path', [{ eventKey: 'pageview', pathContains: 'x'.repeat(201) }]],
    ];
    for (const [label, bad] of cases) {
      const res = await post({ ws, action: 'create', name: 'nope', steps: bad });
      expect(res.status, label).toBe(400);
      const body = await asJson(res);
      expect(body.error, label).toBe('bad_steps');
      expect(typeof body.reason, label).toBe('string');
    }
  });

  it('PT16: carries a contact method on create and on a step rewrite, and refuses one it does not know', async () => {
    const created = (
      await asJson(
        await post({
          ws,
          action: 'create',
          name: 'To WhatsApp',
          steps: [{ eventKey: 'pageview' }, { eventKey: 'contact_click', method: 'whatsapp' }],
        }),
      )
    ).funnel;
    expect(created.steps.map((s: Json) => s.method)).toEqual([null, 'whatsapp']);
    const res = await post({
      ws,
      action: 'steps',
      funnel_id: created.id,
      steps: created.steps.map((s: Json, i: number) => ({ id: s.id, eventKey: s.eventKey, method: i === 1 ? 'tel' : null })),
    });
    expect((await asJson(res)).funnel.steps.map((s: Json) => s.method)).toEqual([null, 'tel']);
    const listed = (await list()).body.funnels.find((f: Json) => f.id === created.id);
    expect(listed.steps.map((s: Json) => s.method)).toEqual([null, 'tel']);

    const bad = await post({ ws, action: 'create', name: 'nope', steps: [{ eventKey: 'contact_click', method: 'fax' }] });
    expect(bad.status).toBe(400);
    expect((await asJson(bad)).error).toBe('bad_steps');
    await post({ ws, action: 'delete', funnel_id: created.id });
  });

  it('refuses an empty name', async () => {
    const res = await post({ ws, action: 'create', name: '   ', steps });
    expect(res.status).toBe(400);
    expect((await asJson(res)).error).toBe('bad_name');
  });
});

describe('suggestions', () => {
  it('answers 200 with a refusal status and a sentence for a workspace with no traffic', async () => {
    const res = await fetch(`${base}/connect/funnels/suggest?ws=${ws}`, { headers: authed });
    expect(res.status).toBe(200);
    const body = await asJson(res);
    expect(body.status).toBe('not_enough_traffic');
    expect(body.reason).toContain('visits');
    expect(body.windowDays).toBe(14);
  });

  it('keeps a suggestion labelled as suggested until someone accepts it', async () => {
    const created = (
      await asJson(
        await post({ ws, action: 'create', name: 'Suggested one', steps, source: 'suggested' }),
      )
    ).funnel;
    expect(created.source).toBe('suggested');
    const kept = (await asJson(await post({ ws, action: 'accept', funnel_id: created.id }))).funnel;
    expect(kept.source).toBe('owner');
    expect(kept.id).toBe(created.id);
    await post({ ws, action: 'delete', funnel_id: created.id });
  });

  it('never lets a client declare a funnel is seeded', async () => {
    const created = (
      await asJson(await post({ ws, action: 'create', name: 'Not seed', steps, source: 'seed' }))
    ).funnel;
    expect(created.source).toBe('owner');
    await post({ ws, action: 'delete', funnel_id: created.id });
  });

  it('PT17: below the floors, a site with typed pages gets a suggestion built from them, not a refusal', async () => {
    const rows: Array<[string, string, string | null, string[] | null]> = [
      ['/', 'estimated', 'home', null],
      ['/services/a', 'estimated', 'service', null],
      ['/services/b', 'confirmed', 'service', null],
      ['/contact', 'estimated', 'contact', null],
      ['/odd', 'needs_you', null, ['contact', 'service']],
    ];
    for (const [key, status, type, candidates] of rows) {
      await driver.query(
        `insert into page_types (workspace_id, path_key, status, type, candidates, set_by) values ($1, $2, $3, $4, $5, 'system')`,
        [otherWs, key, status, type, candidates],
      );
    }
    try {
      const res = await fetch(`${base}/connect/funnels/suggest?ws=${otherWs}`, { headers: authed });
      expect(res.status).toBe(200);
      const body = await asJson(res);
      expect(body.status).toBe('ok');
      expect(body.builtFrom).toBe('pages');
      expect(body.notCounted).toBe(1);
      expect(body.funnels[0].builtFrom).toBe('pages');
      expect(body.funnels[0].steps.map((s: Json) => s.pathContains)).toEqual([null, '/services/', '/contact']);
      expect(body.funnels[0].steps.every((s: Json) => s.sessions === null)).toBe(true);
    } finally {
      await driver.query('delete from page_types where workspace_id = $1', [otherWs]);
    }
  });
});
