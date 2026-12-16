import type http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { executeTurn } from '../lib/ask-turn.ts';
import { sink } from '../lib/ask-stream.ts';
import { TURN_BROKE } from '../lib/ask-copy.ts';

// CVL-462 row 26 (CON-246): a throw after the turn's row was written (ledger, pre-flight, readings, citations) left
// it "streaming" forever, with no closing frame: the thread showed an answer still coming that never would.
let db: ConvertlyftDb;
beforeAll(async () => { db = await ConvertlyftDb.openInMemory(); });
afterAll(() => db.close());

const silent = () => ({ writableEnded: true, destroyed: false, writeHead() {}, write() {}, end() {} }) as unknown as http.ServerResponse;

describe('a turn that throws after its row is written', () => {
  it('is stored failed, says so on the wire, and the throw still reaches the door', async () => {
    const ws = (await db.createWorkspace('stuck', 'https://stuck.example')).workspace_id;
    const driver = db.rawDriver();
    let started = false;
    let thrown = false;
    // The database answers until the turn's row exists, then fails ONE statement (the ledger read).
    const store = new Proxy(driver, {
      get(target, prop) {
        if (prop !== 'query') return Reflect.get(target, prop);
        return async (sql: string, params?: unknown[]) => {
          if (started && !thrown) { thrown = true; throw new Error('pool exhausted'); }
          if (/insert into ask_turns/i.test(sql)) started = true;
          return target.query(sql, params);
        };
      },
    });
    const out = sink(silent(), false);
    await expect(executeTurn(
      { env: {}, store, fetchImpl: fetch } as never,
      { ws, question: 'how is the site doing?', conversationId: null, surface: null, context: null } as never,
      out,
    )).rejects.toThrow('pool exhausted');
    const rows = await driver.query<{ status: string; refusal: string | null }>(`select status, refusal from ask_turns where workspace_id = $1`, [ws]);
    expect(rows).toEqual([{ status: 'failed', refusal: TURN_BROKE }]);
    expect(out.frames.at(-1)).toMatchObject({ event: 'refused', data: { reason: TURN_BROKE } });
  });
});
