import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../lib/connections-store.ts';
import {
  claimPin,
  createPin,
  deletePin,
  finishPinRun,
  listPins,
  pinFreshness,
  readPin,
  releasePin,
} from '../lib/ask-pins.ts';
import { listConversations, openConversation } from '../lib/ask-store.ts';

/**
 * D6 / D7 — AN ANSWER WORTH KEEPING.
 *
 * A pin keeps the QUESTION. The numbers under it are worth re-reading, not
 * worth remembering — so the full turn runs again, and ONLY when there is new
 * data to run it over. Paying twice for an identical answer is the thing this
 * exists to avoid.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;

const event = async (workspace: string, at: string) => {
  await driver.query(
    `insert into events_v2 (workspace_id, event_id, event_key, visitor_id, session_id,
                            occurred_at, received_at, is_internal)
     values ($1, gen_random_uuid(), 'pageview', gen_random_uuid(), $2, $3::timestamptz, $3::timestamptz, false)`,
    [workspace, `s-${at}`, at],
  );
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('pins', 'https://shop.example')).workspace_id;
  otherWs = (await db.createWorkspace('not mine')).workspace_id;
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await driver.query('delete from ask_pins where workspace_id = $1 or workspace_id = $2', [ws, otherWs]);
  await driver.query('delete from events_v2 where workspace_id = $1 or workspace_id = $2', [ws, otherWs]);
});

describe('keeping a question', () => {
  it('stores the prompt and the context it was asked in, and reads it back', async () => {
    const pin = await createPin(driver, ws, {
      prompt: 'Which pages lost people?',
      page: 'analytics',
      rangeKey: '7d',
    });
    const read = await readPin(driver, ws, pin.id);
    expect(read?.prompt).toBe('Which pages lost people?');
    expect(read?.page).toBe('analytics');
    // THE KEY, NOT THE DATES. "Last 7 days" re-run next month has to mean next
    // month's seven days; storing the resolved window would pin the answer to
    // a period nobody asked about.
    expect(read?.range_key).toBe('7d');
  });

  it('gives the pin its own thread, and keeps that thread out of history', async () => {
    await openConversation(driver, ws, 'a real conversation');
    const pin = await createPin(driver, ws, { prompt: 'What is broken right now?' });
    const listed = await listConversations(driver, ws);
    expect(listed.map((c) => c.id)).not.toContain(pin.conversation_id);
    expect(listed.map((c) => c.title)).toContain('a real conversation');
  });

  it('refuses a prompt with no words in it', async () => {
    await expect(createPin(driver, ws, { prompt: '   ' })).rejects.toThrow();
  });

  it('lists this workspace’s pins and never another’s', async () => {
    const mine = await createPin(driver, ws, { prompt: 'mine' });
    const theirs = await createPin(driver, otherWs, { prompt: 'theirs' });
    const ids = (await listPins(driver, ws)).map((p) => p.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(theirs.id);
    expect(await readPin(driver, ws, theirs.id)).toBeNull();
  });

  it('unpins, and cannot unpin another workspace’s', async () => {
    const mine = await createPin(driver, ws, { prompt: 'drop me' });
    const theirs = await createPin(driver, otherWs, { prompt: 'not yours' });
    expect(await deletePin(driver, ws, theirs.id)).toBe(false);
    expect(await deletePin(driver, ws, mine.id)).toBe(true);
    expect(await readPin(driver, ws, mine.id)).toBeNull();
  });
});

describe('whether there is anything new to run over', () => {
  it('says nothing is new when no event arrived after the last run', async () => {
    await event(ws, '2026-09-20T10:00:00Z');
    const pin = await createPin(driver, ws, { prompt: 'q' });
    await finishPinRun(driver, ws, pin.id, null, '2026-09-21T10:00:00Z');
    const fresh = await pinFreshness(driver, ws, pin.id);
    expect(fresh.hasNew).toBe(false);
    expect(fresh.lastRunAt).toContain('2026-09-21');
  });

  it('says there is when one did', async () => {
    const pin = await createPin(driver, ws, { prompt: 'q' });
    await finishPinRun(driver, ws, pin.id, null, '2026-09-20T10:00:00Z');
    await event(ws, '2026-09-22T10:00:00Z');
    expect((await pinFreshness(driver, ws, pin.id)).hasNew).toBe(true);
  });

  it('treats a pin that has never run as having something to run', async () => {
    const pin = await createPin(driver, ws, { prompt: 'q' });
    const fresh = await pinFreshness(driver, ws, pin.id);
    expect(fresh.hasNew).toBe(true);
    expect(fresh.lastRunAt).toBeNull();
  });

  it('reads the clock from stored rows, never from a caller', async () => {
    // Freshness is the workspace's newest event `received_at` against the
    // pin's own last run. Both are rows. Nothing here takes a "now".
    await event(ws, '2026-09-22T10:00:00Z');
    const pin = await createPin(driver, ws, { prompt: 'q' });
    await finishPinRun(driver, ws, pin.id, null, '2026-09-23T10:00:00Z');
    expect((await pinFreshness(driver, ws, pin.id)).hasNew).toBe(false);
  });
});

describe('one re-run at a time', () => {
  it('lets the first press claim it and refuses the second', async () => {
    const pin = await createPin(driver, ws, { prompt: 'q' });
    expect(await claimPin(driver, ws, pin.id)).toBe(true);
    expect(await claimPin(driver, ws, pin.id), 'two presses started two re-runs').toBe(false);
  });

  it('lets the next press through once the claim is released', async () => {
    const pin = await createPin(driver, ws, { prompt: 'q' });
    await claimPin(driver, ws, pin.id);
    await releasePin(driver, ws, pin.id);
    expect(await claimPin(driver, ws, pin.id)).toBe(true);
  });

  it('lets a stale claim expire, so a crash does not wedge a pin forever', async () => {
    const pin = await createPin(driver, ws, { prompt: 'q' });
    await driver.query(`update ask_pins set run_started_at = now() - interval '10 minutes' where id = $1`, [
      pin.id,
    ]);
    expect(await claimPin(driver, ws, pin.id)).toBe(true);
  });

  it('cannot claim a pin in another workspace', async () => {
    const theirs = await createPin(driver, otherWs, { prompt: 'q' });
    expect(await claimPin(driver, ws, theirs.id)).toBe(false);
  });
});

describe('what a finished run leaves behind', () => {
  it('records the turn it ran and when, and releases the claim', async () => {
    const pin = await createPin(driver, ws, { prompt: 'q' });
    await claimPin(driver, ws, pin.id);
    await finishPinRun(driver, ws, pin.id, null, '2026-09-24T10:00:00Z');
    const read = await readPin(driver, ws, pin.id);
    expect(read?.last_run_at).toContain('2026-09-24');
    expect(read?.run_started_at).toBeNull();
  });

  it('keeps the last good answer when a run fails', async () => {
    const pin = await createPin(driver, ws, { prompt: 'q' });
    await finishPinRun(driver, ws, pin.id, null, '2026-09-20T10:00:00Z');
    const before = await readPin(driver, ws, pin.id);
    // A failed re-run releases the claim and changes NOTHING else: the owner
    // still has the answer they had, and the page says it could not refresh.
    await releasePin(driver, ws, pin.id);
    const after = await readPin(driver, ws, pin.id);
    expect(after?.last_run_at).toBe(before?.last_run_at);
    expect(after?.last_turn_id).toBe(before?.last_turn_id);
  });
});
