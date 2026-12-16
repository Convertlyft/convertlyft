import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../lib/connections-store.ts';
import {
  createProject,
  deleteProject,
  listProjects,
  moveThread,
  readProject,
} from '../lib/ask-projects.ts';
import { listConversations, openConversation } from '../lib/ask-store.ts';

/**
 * D15 — PROJECTS, AND THE ONE THING THEY MUST NOT DO.
 *
 * A project groups threads, pins and instructions. It is NOT a data filter:
 * readings stay site-wide, because a project that narrowed what Ask could see
 * would be a place where the same question quietly gets a different answer.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('projects', 'https://shop.example')).workspace_id;
  otherWs = (await db.createWorkspace('not mine')).workspace_id;
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await driver.query('delete from ask_conversations where workspace_id = $1 or workspace_id = $2', [ws, otherWs]);
  await driver.query('delete from ask_projects where workspace_id = $1 or workspace_id = $2', [ws, otherWs]);
});

describe('creating one', () => {
  it('keeps its name and description, and reads them back', async () => {
    const p = await createProject(driver, ws, { name: 'Checkout', description: 'Everything on /cart' });
    const read = await readProject(driver, ws, p.id);
    expect(read?.name).toBe('Checkout');
    expect(read?.description).toBe('Everything on /cart');
  });

  it('takes a project with no description rather than inventing one', async () => {
    const p = await createProject(driver, ws, { name: 'SEO' });
    expect((await readProject(driver, ws, p.id))?.description).toBeNull();
  });

  it('refuses a project with no name', async () => {
    await expect(createProject(driver, ws, { name: '   ' })).rejects.toThrow();
  });

  it('never shows one workspace another’s projects', async () => {
    const mine = await createProject(driver, ws, { name: 'mine' });
    const theirs = await createProject(driver, otherWs, { name: 'theirs' });
    expect((await listProjects(driver, ws)).map((p) => p.id)).toEqual([mine.id]);
    expect(await readProject(driver, ws, theirs.id)).toBeNull();
  });
});

describe('a thread in a project', () => {
  it('moves in, and the list can be filtered to it', async () => {
    const project = await createProject(driver, ws, { name: 'Checkout' });
    const inside = await openConversation(driver, ws, 'why is /cart slow?');
    const outside = await openConversation(driver, ws, 'how is the site doing?');
    expect(await moveThread(driver, ws, inside, project.id)).toBe(true);

    const rows = await driver.query<{ id: string }>(
      `select id from ask_conversations where workspace_id = $1 and project_id = $2`,
      [ws, project.id],
    );
    expect(rows.map((r) => r.id)).toEqual([inside]);
    // And the site-wide list still holds both: a project groups, it does not
    // hide.
    expect((await listConversations(driver, ws)).map((c) => c.id).sort()).toEqual([inside, outside].sort());
  });

  it('moves out again, back to the site', async () => {
    const project = await createProject(driver, ws, { name: 'Checkout' });
    const thread = await openConversation(driver, ws, 'q');
    await moveThread(driver, ws, thread, project.id);
    expect(await moveThread(driver, ws, thread, null)).toBe(true);
    const rows = await driver.query<{ project_id: string | null }>(
      `select project_id from ask_conversations where id = $1`,
      [thread],
    );
    expect(rows[0]?.project_id).toBeNull();
  });

  it('cannot be moved into a project belonging to somebody else', async () => {
    const theirs = await createProject(driver, otherWs, { name: 'theirs' });
    const mine = await openConversation(driver, ws, 'q');
    expect(await moveThread(driver, ws, mine, theirs.id)).toBe(false);
    const rows = await driver.query<{ project_id: string | null }>(
      `select project_id from ask_conversations where id = $1`,
      [mine],
    );
    expect(rows[0]?.project_id, 'a thread was filed under another tenant’s project').toBeNull();
  });

  it('cannot move a thread that is not this workspace’s', async () => {
    const project = await createProject(driver, ws, { name: 'mine' });
    const theirs = await openConversation(driver, otherWs, 'theirs');
    expect(await moveThread(driver, ws, theirs, project.id)).toBe(false);
  });
});

describe('deleting a project', () => {
  it('releases its threads instead of destroying them', async () => {
    const project = await createProject(driver, ws, { name: 'Checkout' });
    const thread = await openConversation(driver, ws, 'keep me');
    await moveThread(driver, ws, thread, project.id);
    expect(await deleteProject(driver, ws, project.id)).toBe(true);
    // The grouping goes; the work stays, back under All.
    expect((await listConversations(driver, ws)).map((c) => c.id)).toContain(thread);
  });

  it('releases its pins the same way', async () => {
    const project = await createProject(driver, ws, { name: 'Checkout' });
    const thread = await openConversation(driver, ws, 'pin thread');
    const pin = await driver.query<{ id: string }>(
      `insert into ask_pins (workspace_id, project_id, prompt, conversation_id)
       values ($1, $2, 'q', $3) returning id`,
      [ws, project.id, thread],
    );
    await deleteProject(driver, ws, project.id);
    const rows = await driver.query<{ project_id: string | null }>(
      `select project_id from ask_pins where id = $1`,
      [pin[0]!.id],
    );
    expect(rows[0]?.project_id, 'deleting a project deleted a pin').toBeNull();
  });

  it('cannot delete another workspace’s project', async () => {
    const theirs = await createProject(driver, otherWs, { name: 'theirs' });
    expect(await deleteProject(driver, ws, theirs.id)).toBe(false);
    expect(await readProject(driver, otherWs, theirs.id)).not.toBeNull();
  });
});
