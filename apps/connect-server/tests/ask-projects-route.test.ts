import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * D15 ON THE WIRE — and the assertion the whole decision rests on:
 *
 * A TURN ASKED INSIDE A PROJECT READS EXACTLY WHAT ONE ASKED OUTSIDE IT READS.
 * Same citation ids, same readings. A project groups work; it does not narrow
 * what Ask can see. If that ever stops being true, a project becomes a place
 * where the same question quietly gets a different answer about the same site.
 */

const ENV = {
  // Ask is switched off unless the deployment says otherwise
  // (packages/db/src/ask-switch.ts); this suite exercises it switched on.
  CVL_ASK_ENABLED: '1',
  PREVIEW_BASE_URL: 'http://localhost:3000',
  OPENROUTER_API_KEY: 'test-key',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let strangerWs: string;
let server: Server;
let base: string;
let owner: Principal;

const authed: Record<string, string> = { 'content-type': 'application/json' };

const encoder = new TextEncoder();
const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  if (body.stream !== true) {
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: '{"tools":[{"name":"cvl_install_verify","args":{}}],"skills":[]}' } }],
        usage: { cost: 0.0001 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  }
  const lines = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'The tag is {{install.installed}}.' } }] })}`,
    `data: ${JSON.stringify({ choices: [{ finish_reason: 'stop' }], usage: { cost: 0.002 } })}`,
    'data: [DONE]',
  ];
  return new Response(
    new ReadableStream({
      start(c) {
        for (const l of lines) c.enqueue(encoder.encode(`${l}\n`));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}) as unknown as typeof fetch;

const post = (path: string, body: unknown) =>
  fetch(`${base}${path}`, { method: 'POST', headers: authed, body: JSON.stringify(body) });

interface ProjectBody {
  project?: { id: string; name: string; description: string | null };
  projects?: Array<{ id: string; name: string }>;
  moved?: string;
  project_id?: string | null;
  error?: string;
}

interface TurnBody {
  conversation_id?: string;
  citations?: Array<{ id: string }>;
  error?: string;
}

const makeProject = async (name = 'Checkout') =>
  ((await (await post('/connect/ask/projects', { ws, action: 'create', name })).json()) as ProjectBody).project!;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('projects route', 'https://shop.example')).workspace_id;
  strangerWs = (await db.createWorkspace('not mine')).workspace_id;
  owner = await seedPrincipal(db, 'projects-owner@example.com');
  await grant(db, ws, owner, 'owner');
  authed.cookie = owner.cookie;
  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await driver.query('delete from ask_conversations where workspace_id = $1 or workspace_id = $2', [ws, strangerWs]);
  await driver.query('delete from ask_projects where workspace_id = $1 or workspace_id = $2', [ws, strangerWs]);
});

describe('the chips', () => {
  it('creates a project and lists it', async () => {
    const project = await makeProject('Checkout');
    const body = (await (await fetch(`${base}/connect/ask/projects?ws=${ws}`, { headers: authed })).json()) as ProjectBody;
    expect(body.projects?.map((p) => p.name)).toContain('Checkout');
    expect(project.name).toBe('Checkout');
  });

  it('refuses a project with no name', async () => {
    const res = await post('/connect/ask/projects', { ws, action: 'create', name: '  ' });
    expect(res.status).toBe(400);
  });

  it('refuses a caller with no cookie', async () => {
    const res = await fetch(`${base}/connect/ask/projects?ws=${ws}`, {
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(401);
  });
});

describe('a thread asked inside a project', () => {
  it('belongs to it, and carries `project` as its door', async () => {
    const project = await makeProject();
    const turn = (await (
      await post('/connect/ask/turn', {
        ws,
        question: 'is the tag sending?',
        projectId: project.id,
        entry: 'project',
      })
    ).json()) as TurnBody;

    const rows = await driver.query<{ project_id: string | null }>(
      `select project_id from ask_conversations where id = $1`,
      [turn.conversation_id],
    );
    expect(rows[0]?.project_id).toBe(project.id);
    const turns = await driver.query<{ entry: string | null }>(
      `select entry from ask_turns where conversation_id = $1`,
      [turn.conversation_id],
    );
    expect(turns[0]?.entry).toBe('project');
  });

  /**
   * THE ASSERTION THE WHOLE DECISION RESTS ON. Same question, one inside a
   * project and one outside it, and the readings must be identical.
   */
  it('reads exactly what a thread outside it reads', async () => {
    const project = await makeProject();
    const inside = (await (
      await post('/connect/ask/turn', { ws, question: 'is the tag sending?', projectId: project.id })
    ).json()) as TurnBody;
    const outside = (await (
      await post('/connect/ask/turn', { ws, question: 'is the tag sending?' })
    ).json()) as TurnBody;

    const ids = (t: TurnBody) => (t.citations ?? []).map((c) => c.id).sort();
    expect(ids(inside).length, 'the turn cited nothing, so this proves nothing').toBeGreaterThan(0);
    expect(ids(inside), 'a project narrowed what Ask could see').toEqual(ids(outside));
  });

  it('files nothing when the project belongs to somebody else', async () => {
    const theirs = await driver.query<{ id: string }>(
      `insert into ask_projects (workspace_id, name) values ($1, 'theirs') returning id`,
      [strangerWs],
    );
    const turn = (await (
      await post('/connect/ask/turn', { ws, question: 'q', projectId: theirs[0]!.id })
    ).json()) as TurnBody;
    const rows = await driver.query<{ project_id: string | null }>(
      `select project_id from ask_conversations where id = $1`,
      [turn.conversation_id],
    );
    expect(rows[0]?.project_id, 'a thread was filed under another tenant’s project').toBeNull();
  });
});

describe('a pin made inside a project', () => {
  it('belongs to it, and its thread carries the project so the re-run reads its instructions', async () => {
    const project = await makeProject();
    const created = (await (
      await post('/connect/ask/pins', { ws, action: 'create', prompt: 'what is broken?', projectId: project.id })
    ).json()) as { pin?: { id: string; conversation_id: string } };
    const rows = await driver.query<{ project_id: string | null }>(
      `select project_id from ask_pins where id = $1`,
      [created.pin!.id],
    );
    expect(rows[0]?.project_id).toBe(project.id);
    // The re-run reads which instructions apply from the THREAD, so the thread
    // has to carry it too — otherwise a pin made inside a project quietly
    // answers with the site's instructions instead.
    const thread = await driver.query<{ project_id: string | null }>(
      `select project_id from ask_conversations where id = $1`,
      [created.pin!.conversation_id],
    );
    expect(thread[0]?.project_id).toBe(project.id);
  });

  it('shows on that project’s grid, and not on another’s', async () => {
    const checkout = await makeProject('Checkout');
    const seo = await makeProject('SEO');
    await post('/connect/ask/pins', { ws, action: 'create', prompt: 'cart', projectId: checkout.id });
    const mine = (await (
      await fetch(`${base}/connect/ask/pins?ws=${ws}&project=${checkout.id}`, { headers: authed })
    ).json()) as { pins?: Array<{ prompt: string }> };
    const theirs = (await (
      await fetch(`${base}/connect/ask/pins?ws=${ws}&project=${seo.id}`, { headers: authed })
    ).json()) as { pins?: Array<{ prompt: string }> };
    expect(mine.pins?.map((p) => p.prompt)).toEqual(['cart']);
    expect(theirs.pins ?? []).toEqual([]);
  });

  it('answers 404 when the project is another workspace’s, and creates no pin', async () => {
    // Refused rather than quietly filed under nothing: a pin the owner thinks
    // is in a project but is not would re-run with the wrong instructions for
    // as long as it existed.
    const theirs = await driver.query<{ id: string }>(
      `insert into ask_projects (workspace_id, name) values ($1, 'theirs') returning id`,
      [strangerWs],
    );
    const before = await driver.query<{ n: string }>(
      `select count(*)::text as n from ask_pins where workspace_id = $1`,
      [ws],
    );
    const res = await post('/connect/ask/pins', { ws, action: 'create', prompt: 'q', projectId: theirs[0]!.id });
    expect(res.status).toBe(404);
    const after = await driver.query<{ n: string }>(
      `select count(*)::text as n from ask_pins where workspace_id = $1`,
      [ws],
    );
    expect(after[0]?.n).toBe(before[0]?.n);
  });
});

describe('moving a thread', () => {
  it('moves it in and back out', async () => {
    const project = await makeProject();
    const turn = (await (await post('/connect/ask/turn', { ws, question: 'q' })).json()) as TurnBody;
    const id = turn.conversation_id!;
    expect((await post('/connect/ask/projects', { ws, action: 'move', threadId: id, id: project.id })).status).toBe(200);
    const out = (await (
      await post('/connect/ask/projects', { ws, action: 'move', threadId: id, projectId: null })
    ).json()) as ProjectBody;
    expect(out.project_id).toBeNull();
  });

  it('answers 404 for a project in another workspace', async () => {
    const theirs = await driver.query<{ id: string }>(
      `insert into ask_projects (workspace_id, name) values ($1, 'theirs') returning id`,
      [strangerWs],
    );
    const turn = (await (await post('/connect/ask/turn', { ws, question: 'q' })).json()) as TurnBody;
    const res = await post('/connect/ask/projects', {
      ws,
      action: 'move',
      threadId: turn.conversation_id,
      id: theirs[0]!.id,
    });
    expect(res.status).toBe(404);
  });

  it('answers 404 when deleting a project that is not this workspace’s', async () => {
    const theirs = await driver.query<{ id: string }>(
      `insert into ask_projects (workspace_id, name) values ($1, 'theirs') returning id`,
      [strangerWs],
    );
    expect((await post('/connect/ask/projects', { ws, action: 'delete', id: theirs[0]!.id })).status).toBe(404);
  });
});
