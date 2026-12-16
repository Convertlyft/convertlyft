import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../lib/connections-store.ts';
import {
  ASK_ENTRIES,
  askEntryFrom,
  recordAppOpen,
  recordFeedApproval,
  readAppOpenDays,
  readFeedApprovals,
} from '../lib/ask-events.ts';
import { openConversation, readThread, startTurn } from '../lib/ask-store.ts';

/**
 * D13a's RECORDING, OVER A REAL MIGRATED SCHEMA (pglite).
 *
 * Three facts nobody could count before: where a question started, which days
 * the app was opened at all, and which feed cards were acted on. Each is a row
 * in this product's own database — no tag, no third party — and each is
 * asserted here by writing it and reading it back, because a recording nobody
 * re-reads is a recording nobody can trust.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('ask events', 'https://shop.example')).workspace_id;
  otherWs = (await db.createWorkspace('somebody else')).workspace_id;
});

afterAll(async () => {
  await db.close();
});

describe('where a question started', () => {
  it('publishes exactly the seven labels D13a fixed', () => {
    expect([...ASK_ENTRIES]).toEqual(['nav', 'home', 'feed', 'pane', 'pin', 'project', 'mcp']);
  });

  it('takes a label off the list and refuses anything else', () => {
    expect(askEntryFrom('nav')).toBe('nav');
    expect(askEntryFrom('project')).toBe('project');
    // Not on the list, wrong type, or absent: all the same answer, so the
    // caller cannot tell a typo from a turn that simply did not say.
    expect(askEntryFrom('dashboard')).toBeNull();
    expect(askEntryFrom('NAV')).toBeNull();
    expect(askEntryFrom(42)).toBeNull();
    expect(askEntryFrom(undefined)).toBeNull();
  });

  it('stores the label on the turn row and reads it back', async () => {
    const convo = await openConversation(driver, ws, 'where did this start?');
    const turnId = await startTurn(driver, ws, convo, 'where did this start?', 'feed');
    expect(turnId).not.toBe('');
    const turns = await readThread(driver, ws, convo);
    expect(turns.find((t) => t.id === turnId)?.entry).toBe('feed');
  });

  it('stores NULL when no label was given, which means "before recording"', async () => {
    const convo = await openConversation(driver, ws, 'no label');
    const turnId = await startTurn(driver, ws, convo, 'no label', null);
    const turns = await readThread(driver, ws, convo);
    expect(turns.find((t) => t.id === turnId)?.entry).toBeNull();
  });

  it('refuses a label the CHECK constraint does not permit', async () => {
    const convo = await openConversation(driver, ws, 'bad label');
    await expect(
      driver.query(
        `insert into ask_turns (conversation_id, workspace_id, position, question, entry)
         values ($1, $2, 99, 'q', 'dashboard')`,
        [convo, ws],
      ),
    ).rejects.toThrow();
  });
});

describe('the days the app was opened', () => {
  it('writes one row for the day and says it wrote it', async () => {
    expect(await recordAppOpen(driver, ws, '2026-09-20')).toBe(true);
    expect(await readAppOpenDays(driver, ws)).toContain('2026-09-20');
  });

  it('leaves exactly one row when the same day is recorded twice', async () => {
    await recordAppOpen(driver, ws, '2026-09-21');
    expect(await recordAppOpen(driver, ws, '2026-09-21')).toBe(false);
    const days = await readAppOpenDays(driver, ws);
    expect(days.filter((d) => d === '2026-09-21')).toHaveLength(1);
  });

  it('keeps each workspace to its own days', async () => {
    await recordAppOpen(driver, otherWs, '2026-09-22');
    expect(await readAppOpenDays(driver, ws)).not.toContain('2026-09-22');
  });
});

describe('feed approvals', () => {
  it('writes a row for an approved card and reads it back', async () => {
    const card = 'insight:11111111-1111-4111-8111-111111111111';
    expect(await recordFeedApproval(driver, ws, card, 'add-to-tasks')).toBe(true);
    const rows = await readFeedApprovals(driver, ws);
    expect(rows.map((r) => r.card)).toContain(card);
    expect(rows.find((r) => r.card === card)?.action).toBe('add-to-tasks');
  });

  it('takes a trip card id too', async () => {
    const card = 'trip:22222222-2222-4222-8222-222222222222';
    expect(await recordFeedApproval(driver, ws, card, 'draft-swap')).toBe(true);
  });

  it('refuses a card id that is neither an insight nor a trip', async () => {
    await expect(recordFeedApproval(driver, ws, 'insight:not-a-uuid', 'add-to-tasks')).rejects.toThrow();
    await expect(recordFeedApproval(driver, ws, 'alert:11111111-1111-4111-8111-111111111111', 'x')).rejects.toThrow();
  });

  it('keeps each workspace to its own approvals', async () => {
    const card = 'insight:33333333-3333-4333-8333-333333333333';
    await recordFeedApproval(driver, otherWs, card, 'add-to-tasks');
    expect((await readFeedApprovals(driver, ws)).map((r) => r.card)).not.toContain(card);
  });
});
