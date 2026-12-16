/**
 * CVL-654 part (2): the inline Ask turn (ask-turn.ts, which ask-pins-route's refresh runs too) HOLDS each model call's
 * worst case on the platform day before the vendor is asked (withPlatformHold, ask-ledger.ts), and lets it go once the
 * call's vendor_calls row is written. Until now the turn checked only spendBlock (`day spend >= cap`, holds unseen), so
 * two turns at the cap both passed and both spent. Each test parks another caller's hold so the day itself stays under
 * the cap (spendBlock passes) while this turn's worst case cannot fit: the refusal is the platform sentence, and the
 * model is not asked.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type http from 'node:http';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { spendBlockReason } from '../../../packages/db/src/operator-budget.ts';
import { executeTurn } from '../lib/ask-turn.ts';
import { sink } from '../lib/ask-stream.ts';
import type { PgDriver } from '../lib/connections-store.ts';

const PLATFORM = spendBlockReason('platform');
const ENV = { OPENROUTER_API_KEY: 'test-key' };
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

const encoder = new TextEncoder();
const calls = { route: 0, draft: 0 };
const heldDuring: { route: number[]; draft: number[] } = { route: [], draft: [] };
let duringRoute: (() => Promise<void>) | null = null;

const liveHolds = async (): Promise<number> =>
  Number((await driver.query<{ usd: string }>(`select coalesce(sum(usd_max), 0)::text as usd from platform_spend_holds`))[0]!.usd);
/** Another caller's hold: the day + every live hold come to `upTo` dollars of the default $20 cap. */
const parkHold = async (upTo = 20) => {
  const day = Number((await driver.query<{ usd: string }>(`select cvl_platform_day_spend()::text as usd`))[0]!.usd);
  const other = upTo - day - (await liveHolds());
  await driver.exec(`insert into platform_spend_holds (workspace_id, usd_max) values ($1, $2)`, [ws, other.toFixed(6)]);
};

const fetchImpl = (async (input: unknown, init?: RequestInit) => {
  if (!String(input).includes('openrouter')) throw new Error(`unexpected fetch: ${String(input)}`);
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  if (body.stream === true) {
    calls.draft += 1;
    heldDuring.draft.push(await liveHolds());
    return new Response(new ReadableStream({ start(c) {
      for (const line of [
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'A short answer with no figure.' } }] })}`,
        `data: ${JSON.stringify({ choices: [{ finish_reason: 'stop' }], usage: { cost: 0.0001 } })}`,
        'data: [DONE]',
      ]) c.enqueue(encoder.encode(`${line}\n`));
      c.close();
    } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  calls.route += 1;
  heldDuring.route.push(await liveHolds());
  if (duringRoute) await duringRoute();
  return new Response(JSON.stringify({ choices: [{ message: { content: '{"tools":[],"skills":[]}' } }], usage: { cost: 0.0001 } }),
    { status: 200, headers: { 'content-type': 'application/json' } });
}) as unknown as typeof fetch;

const silent = () => ({ writableEnded: true, destroyed: false, writeHead() {}, write() {}, end() {} }) as unknown as http.ServerResponse;
async function turn() {
  const out = sink(silent(), false);
  const outcome = await executeTurn({ env: ENV, store: driver, fetchImpl },
    { ws, question: 'What should I change on the website first?', conversationId: null, surface: null, context: null }, out);
  const refused = out.frames.filter((f) => f.event === 'refused').map((f) => (f.data as { reason?: string }).reason);
  return { outcome, refused };
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('holds 654', 'https://holds654.example')).workspace_id;
}, 180_000);
afterAll(async () => { await db.close(); });
afterEach(async () => {
  await driver.exec('delete from platform_spend_holds');
  calls.route = 0; calls.draft = 0; heldDuring.route = []; heldDuring.draft = []; duringRoute = null;
});

describe('CVL-654 (2): the inline Ask turn holds each model call on the platform day', () => {
  it('a day whose holds leave no room: the turn is refused with the platform sentence, and the model is never asked', async () => {
    await parkHold();
    const { refused } = await turn();
    expect(calls).toEqual({ route: 0, draft: 0 });
    expect(refused).toEqual([PLATFORM]);
  });

  it('the route and the draft each hold while the model is asked, and every hold is let go after', async () => {
    await turn();
    expect(calls).toEqual({ route: 1, draft: 1 });
    expect(heldDuring.route[0]).toBeGreaterThan(0);
    expect(heldDuring.draft[0]).toBeGreaterThan(0);
    expect(await liveHolds()).toBe(0);
  });

  it('a day that fills while the route runs: the draft is refused with the platform sentence before the narration is asked', async () => {
    duringRoute = () => parkHold();
    const { refused } = await turn();
    expect(calls).toEqual({ route: 1, draft: 0 });
    expect(refused).toEqual([PLATFORM]);
  });
});
