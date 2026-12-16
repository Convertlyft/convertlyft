/**
 * CVL-770 item 5 (S24) P1: Apply and close, end to end against a migrated database with 0560's real functions (design
 * final 3 Nov: Rev 2 M4/M5/M8, owner Q114). The connect pool never writes ask_presses: every move is ask_press_card or
 * ask_close_conversation. Each answer the press can give is pinned, in the order the route gives them.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createConnectServer } from '../server.ts';
import type { PgDriver as StoreDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';
import { askBackupFlag, askPressFlag } from '../../../packages/db/src/ask-switch';
import { resetFlagReadersForTesting } from '../../../packages/db/src/runtime-flags';
import { PRESS_PER_MEMBER_PER_MINUTE, crossSite } from '../lib/ask-press-routes.ts';
import { OPEN_TURNS_PER_WORKSPACE } from '../lib/ask-runner-routes.ts';
import { enqueueTurnCapped } from '../../../packages/db/src/ask-runner';

const APP = 'https://convertlyft.example';
const DIGEST = 'a'.repeat(64);
let db: ConvertlyftDb;
let driver: PgDriver;
let base: string;
let ws: string;
let other: string;
let owner: Principal;
let member: Principal;
let stranger: Principal;
const servers: Server[] = [];

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
  ws = (await db.createWorkspace('press')).workspace_id;
  other = (await db.createWorkspace('press-other')).workspace_id;
  owner = await seedPrincipal(db, 'owner@press.example');
  member = await seedPrincipal(db, 'member@press.example');
  stranger = await seedPrincipal(db, 'owner@press-other.example');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  await grant(db, other, stranger, 'owner');
  await driver.exec(`update workspace_members set rights = '{ai_spend}' where workspace_id = $1 and user_id = $2`, [ws, member.userId]);
  const server = createConnectServer({ env: { ...AUTHZ_ENV, ASK_TEST_WORKSPACES: `${ws},${other}`, CONVERTLYFT_APP_URL: `${APP}/` }, store: driver as unknown as StoreDriver });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 180_000);
afterAll(async () => {
  for (const s of servers) await new Promise((resolve) => s.close(resolve));
  await db.close();
});

const setPress = async (site: string, on: boolean) => {
  await driver.query(`insert into runtime_flags (name, enabled) values ($1, $2) on conflict (name) do update set enabled = excluded.enabled`, [askPressFlag(site), on]);
  resetFlagReadersForTesting();
};
beforeEach(async () => { await setPress(ws, true); await setPress(other, true); });

/** A conversation the person opened, its first turn, and one proposed card in it (as ask_record_press_card stores it). */
async function cardFor(who: Principal, site = ws, tool = 'cvl_create_funnel') {
  const [conv] = await driver.query<{ id: string }>(`insert into ask_conversations (workspace_id, title) values ($1, 't') returning id`, [site]);
  const [turn] = await driver.query<{ id: string }>(
    `insert into ask_turns (conversation_id, workspace_id, position, question, run_state, member_id) values ($1, $2, 0, 'Make a funnel', 'done', $3) returning id`,
    [conv!.id, site, who.userId]);
  const [card] = await driver.query<{ id: string }>(
    `insert into ask_presses (workspace_id, conversation_id, turn_id, step_no, call_no, attempt, member_id, tool, args, args_digest, writes, why)
     values ($1, $2, $3, 1, 1, 1, $4, $5, $6::jsonb, $7, $8::jsonb, 'always') returning id`,
    [site, conv!.id, turn!.id, who.userId, tool, JSON.stringify({ name: 'Cart to purchase', steps: [{ event: 'add_to_cart' }, { event: 'purchase' }] }), DIGEST,
      JSON.stringify([{ field: 'name', text: 'Cart to purchase' }])]);
  return { card: card!.id, conv: conv!.id };
}
/** A site of its own, Ask and Apply on, with one owner: for the caps, which count per site. */
async function ownSite(name: string) {
  const site = (await db.createWorkspace(name)).workspace_id;
  const who = await seedPrincipal(db, `owner@${name}.example`);
  await grant(db, site, who, 'owner');
  await driver.query(`insert into runtime_flags (name, enabled) values ($1, true) on conflict (name) do update set enabled = true`, [askPressFlag(site)]);
  await driver.query(`insert into runtime_flags (name, enabled) values ($1, true) on conflict (name) do update set enabled = true`, [`ask_ws_${site.replaceAll('-', '')}`]);
  resetFlagReadersForTesting();
  return { site, who };
}
const send = (path: string, body: unknown, who?: Principal, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { ...as(who), ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const answer = async (r: Response) => [r.status, await r.json()] as const;
const state = async (card: string) => (await driver.query<{ state: string; result_code: string | null }>(`select state, result_code from ask_presses where id = $1`, [card]))[0];

describe('Apply: the press', () => {
  it('201: the card is pressed, its apply turn is queued with the change\'s own words and one press step', async () => {
    // CVL-874 PR 2: an apply turn runs as it always did, whatever the site's backup switch says. Its one step is the press
    // step, which calls no model; the switch is carried only by a turn the start route queues.
    await driver.query(`insert into runtime_flags (name, enabled) values ($1, true) on conflict (name) do update set enabled = true`, [askBackupFlag(ws)]);
    resetFlagReadersForTesting();
    try {
      const { card } = await cardFor(owner);
      const [status, body] = await answer(await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, owner));
      expect(status).toBe(201);
      expect(body).toEqual({ card_id: card, apply_turn_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
      expect(await state(card)).toEqual({ state: 'pressed', result_code: null });
      const [turn] = await driver.query<{ question: string; run_state: string; kind: string; input: Record<string, unknown> }>(
        `select t.question, t.run_state, s.kind, s.input from ask_turns t join ask_steps s on s.turn_id = t.id where t.id = $1`, [(body as { apply_turn_id: string }).apply_turn_id]);
      expect({ question: turn!.question, run_state: turn!.run_state, kind: turn!.kind }).toEqual({ question: 'Apply: the new funnel', run_state: 'queued', kind: 'press' });
      expect(turn!.input).not.toHaveProperty('backup');
    } finally {
      await driver.query(`delete from runtime_flags where name = $1`, [askBackupFlag(ws)]);
      resetFlagReadersForTesting();
    }
  });

  it('200: the same press again (a double tap, a lost answer) answers the same apply turn, and spends no quota', async () => {
    const { card } = await cardFor(owner);
    const first = (await (await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, owner)).json()) as { apply_turn_id: string };
    const spent = async () => (await driver.query<{ n: number }>(`select coalesce(sum(count), 0)::int as n from api_quota where credential = 'ask:press'`))[0]!.n;
    const before = await spent();
    expect(await answer(await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, owner))).toEqual([200, { card_id: card, apply_turn_id: first.apply_turn_id }]);
    expect(await spent()).toBe(before);
  });

  it('401 signed out; 400 a malformed card or digest', async () => {
    const { card } = await cardFor(owner);
    expect((await send('/connect/ask/press', { card_id: card, args_digest: DIGEST })).status).toBe(401);
    expect(await answer(await send('/connect/ask/press', { card_id: 'x', args_digest: DIGEST }, owner))).toEqual([400, { error: 'bad_card' }]);
    expect(await answer(await send('/connect/ask/press', { card_id: card, args_digest: 'A'.repeat(64) }, owner))).toEqual([400, { error: 'bad_digest' }]);
  });

  it('404, one answer: a card that does not exist, another member\'s card, a card on another site', async () => {
    const mine = await cardFor(owner);
    const theirs = await cardFor(stranger, other);
    for (const [card, who] of [['00000000-0000-4000-8000-000000000000', owner], [mine.card, member], [theirs.card, owner]] as const) {
      expect(await answer(await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, who))).toEqual([404, { error: 'not_found' }]);
    }
    expect(await state(mine.card)).toEqual({ state: 'proposed', result_code: null });
  });

  it('403: a member without the tool\'s own right (experiments, for a funnel) cannot press their own card, and spends nothing', async () => {
    const { card } = await cardFor(member);
    expect(await answer(await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, member))).toEqual([403, { error: 'right_removed' }]);
    expect(await state(card)).toEqual({ state: 'proposed', result_code: null });
    // Refused by the route before any quota or lock (design §3.1 step 4): 0560's own re-check is the second wall.
    const spent = await driver.query<{ n: number }>(`select count(*)::int as n from api_quota where credential = 'ask:press' and scope = $1`, [`member:${member.userId}`]);
    expect(spent[0]!.n).toBe(0);
  });

  it('503: Apply is off for the site (press_off); nothing moves', async () => {
    const { card } = await cardFor(owner);
    await setPress(ws, false);
    expect(await answer(await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, owner))).toEqual([503, { error: 'press_off' }]);
    expect(await state(card)).toEqual({ state: 'proposed', result_code: null });
  });

  it('409: another digest than the one shown (digest_mismatch); 410: a closed conversation, then expired', async () => {
    const a = await cardFor(owner);
    expect(await answer(await send('/connect/ask/press', { card_id: a.card, args_digest: 'b'.repeat(64) }, owner))).toEqual([409, { error: 'digest_mismatch' }]);
    const b = await cardFor(owner);
    await driver.query(`update ask_conversations set closed_at = now() where id = $1`, [b.conv]);
    expect(await answer(await send('/connect/ask/press', { card_id: b.card, args_digest: DIGEST }, owner))).toEqual([410, { error: 'conversation_closed' }]);
    expect(await answer(await send('/connect/ask/press', { card_id: b.card, args_digest: DIGEST }, owner))).toEqual([410, { error: 'expired' }]);
  });

  it(`429: past ${PRESS_PER_MEMBER_PER_MINUTE} presses a minute a member, and nothing moves`, async () => {
    const { site, who } = await ownSite('press-quota');
    const cards = [];
    for (let i = 0; i <= PRESS_PER_MEMBER_PER_MINUTE; i++) cards.push((await cardFor(who, site)).card);
    const statuses = [];
    // The quota's window is the DATABASE's minute (spendQuota: date_trunc('minute', now()), and pglite's now() follows
    // Date). Seven presses that straddled a minute boundary all answered 201 (master 57a7175d2, 8 Nov), so the clock is
    // held one second into a minute while they are sent.
    const minute = new Date();
    minute.setUTCSeconds(1, 0);
    vi.useFakeTimers({ toFake: ['Date'], now: minute.getTime() });
    try {
      for (const card of cards) statuses.push((await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, who)).status);
    } finally {
      vi.useRealTimers();
    }
    expect(statuses).toEqual([...Array(PRESS_PER_MEMBER_PER_MINUTE).fill(201), 429]);
    expect(await state(cards.at(-1)!)).toEqual({ state: 'proposed', result_code: null });
  });

  it(`429: the site already has ${OPEN_TURNS_PER_WORKSPACE} questions queued or running (the apply turn counts like one); nothing moves`, async () => {
    const { site, who } = await ownSite('press-cap');
    const { card, conv } = await cardFor(who, site);
    for (let i = 1; i <= OPEN_TURNS_PER_WORKSPACE; i++) {
      await driver.query(`insert into ask_turns (conversation_id, workspace_id, position, question, run_state, member_id) values ($1, $2, $3, 'q', 'queued', $4)`, [conv, site, i, who.userId]);
    }
    expect(await answer(await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, who))).toEqual([429, { error: 'limit' }]);
    expect(await state(card)).toEqual({ state: 'proposed', result_code: null });
  });

  it('a pressed card pressed again with ANOTHER digest is no replay: 0560 answers it (409 not_pressable), never the apply turn', async () => {
    const { site, who } = await ownSite('press-redigest');
    const { card } = await cardFor(who, site);
    expect((await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, who)).status).toBe(201);
    expect(await answer(await send('/connect/ask/press', { card_id: card, args_digest: 'b'.repeat(64) }, who))).toEqual([409, { error: 'not_pressable' }]);
    expect(await state(card)).toEqual({ state: 'pressed', result_code: null });
  });
});

// Rev 2 M5: a JSON body AND Sec-Fetch-Site same-origin, or, only without that header, the app's own Origin.
describe('cross-site refused strictly (M5): Apply, close and Stop', () => {
  it.each([
    ['a text/plain body', { 'content-type': 'text/plain' }],
    ['Sec-Fetch-Site: same-site (a sibling subdomain)', { 'sec-fetch-site': 'same-site' }],
    ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site' }],
  ])('403 cross_site for %s, and the card stays as it was', async (_why, headers) => {
    const { card } = await cardFor(owner);
    expect(await answer(await send('/connect/ask/press', { card_id: card, args_digest: DIGEST }, owner, headers))).toEqual([403, { error: 'cross_site' }]);
    expect(await state(card)).toEqual({ state: 'proposed', result_code: null });
  });
  it('without Sec-Fetch-Site: a foreign Origin, or none, is 403; the app\'s own Origin is let through', async () => {
    const a = await cardFor(owner);
    const noSite = (headers: Record<string, string>) => {
      const h: Record<string, string> = { ...as(owner), ...headers };
      delete h['sec-fetch-site'];
      return fetch(`${base}/connect/ask/press`, { method: 'POST', headers: h, body: JSON.stringify({ card_id: a.card, args_digest: DIGEST }) });
    };
    expect((await noSite({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await noSite({})).status).toBe(403);
    expect((await noSite({ origin: APP })).status).toBe(201);
  });
  // Orch 3 Nov: the app's origin is CONVERTLYFT_APP_URL (set in production; CONNECT_PUBLIC_BASE is not, and its default
  // is the connect server's own 127.0.0.1 address). Unset or empty: every request without Sec-Fetch-Site is refused.
  it('the Origin fallback reads CONVERTLYFT_APP_URL only; unset or empty fails closed', () => {
    const req = (origin: string) => ({ headers: { 'content-type': 'application/json', origin } }) as unknown as Parameters<typeof crossSite>[0];
    expect(crossSite(req('https://app.example'), { CONVERTLYFT_APP_URL: ' https://app.example/ ' })).toBe(false);
    expect(crossSite(req('https://app.example'), { CONVERTLYFT_APP_URL: 'https://app.example/dashboard' })).toBe(false);
    expect(crossSite(req('https://app.example.evil'), { CONVERTLYFT_APP_URL: 'https://app.example' })).toBe(true);
    expect(crossSite(req('http://127.0.0.1:8788'), {})).toBe(true);
    expect(crossSite(req('http://127.0.0.1:8788'), { CONVERTLYFT_APP_URL: '' })).toBe(true);
    expect(crossSite(req('https://app.example'), { CONNECT_PUBLIC_BASE: 'https://app.example' })).toBe(true);
  });
  it('close and Stop are refused cross-site too', async () => {
    const { conv } = await cardFor(owner);
    expect(await answer(await send('/connect/ask/close', { conversation_id: conv }, owner, { 'content-type': 'text/plain' }))).toEqual([403, { error: 'cross_site' }]);
    // A queued turn of the owner's (as an apply turn waits for the worker): Stop from a sibling subdomain is refused.
    const [queued] = await driver.query<{ id: string }>(
      `insert into ask_turns (conversation_id, workspace_id, position, question, run_state, member_id) values ($1, $2, 1, 'Apply: the new funnel', 'queued', $3) returning id`,
      [conv, ws, owner.userId]);
    const turn = queued!.id;
    expect(await answer(await send('/connect/ask/cancel', { turn_id: turn }, owner, { 'sec-fetch-site': 'same-site' }))).toEqual([403, { error: 'cross_site' }]);
    expect((await driver.query<{ run_state: string }>(`select run_state from ask_turns where id = $1`, [turn]))[0]).toEqual({ run_state: 'queued' });
  });
});

// Design §9 + Rev 2 M7: the loop makes cards only for a turn started while Apply was on for the site. The bit is read
// once, as the turn is queued, into the first step's input (every later step inherits it through the carry), so a
// flag flipped mid-turn never makes a card.
describe('start: Apply on for the site at the start puts press: true in the first step\'s input', () => {
  const firstInput = async (turn: string) =>
    (await driver.query<{ input: Record<string, unknown> }>(`select input from ask_steps where turn_id = $1 and step_no = 1`, [turn]))[0]!.input;
  it.each([true, false])('Apply on: %s', async (on) => {
    await setPress(ws, on);
    const [status, body] = await answer(await send('/connect/ask/start', { ws, page: 'funnels', question: 'Make a funnel', client_turn_id: `press-start-${on}` }, owner));
    expect(status).toBe(201);
    const input = await firstInput((body as { turn_id: string }).turn_id);
    expect(Object.hasOwn(input, 'press')).toBe(on);
    if (on) expect(input.press).toBe(true);
  });
});

// Ask Lead, 3 Nov: a follow-up in a closed conversation would make cards that are dead on arrival (410 at the press), so
// start refuses it: 409 conversation_closed, nothing queued and no limit spent; the pane opens a new conversation.
describe('start: a closed conversation takes no follow-up', () => {
  it('409 conversation_closed, before any limit is spent; nothing is queued', async () => {
    const { site, who } = await ownSite('press-closed');
    const { conv } = await cardFor(who, site);
    expect((await send('/connect/ask/close', { conversation_id: conv }, who)).status).toBe(200);
    const count = async (sql: string, args: unknown[]) => (await driver.query<{ n: number }>(sql, args))[0]!.n;
    const turns = () => count(`select count(*)::int as n from ask_turns where conversation_id = $1`, [conv]);
    const spent = () => count(`select coalesce(sum(count), 0)::int as n from api_quota where credential = 'ask:start' and scope = $1`, [`member:${who.userId}`]);
    const [before, quota] = [await turns(), await spent()];
    expect(await answer(await send('/connect/ask/start', { ws: site, page: 'funnels', question: 'And the next step?', client_turn_id: 'press-closed-1', conversation_id: conv }, who)))
      .toEqual([409, { error: 'conversation_closed' }]);
    expect([await turns(), await spent()]).toEqual([before, quota]);
  });
  it('closed between the check and the queue (under the conversation\'s lock): the same refusal, nothing queued', async () => {
    const { site, who } = await ownSite('press-closed-race');
    const { conv } = await cardFor(who, site);
    await driver.query(`update ask_conversations set closed_at = now() where id = $1`, [conv]);
    expect(await enqueueTurnCapped(driver, { workspaceId: site, memberId: who.userId, page: 'funnels', question: 'q', clientTurnId: 'press-closed-race-1', title: 'q', conversationId: conv }, OPEN_TURNS_PER_WORKSPACE))
      .toBe('closed');
    expect((await driver.query<{ n: number }>(`select count(*)::int as n from ask_turns where conversation_id = $1`, [conv]))[0]!.n).toBe(1);
  });
});

describe('close: the pane closed (owner Q114 (b))', () => {
  it('200: the asker\'s conversation closes and its open card expires; another member gets 404 and nothing changes', async () => {
    const a = await cardFor(owner);
    expect(await answer(await send('/connect/ask/close', { conversation_id: a.conv }, member))).toEqual([404, { error: 'not_found' }]);
    expect(await state(a.card)).toEqual({ state: 'proposed', result_code: null });
    expect(await answer(await send('/connect/ask/close', { conversation_id: a.conv }, owner))).toEqual([200, { conversation_id: a.conv, closed: true }]);
    expect(await state(a.card)).toEqual({ state: 'expired', result_code: 'conversation_closed' });
    expect(await answer(await send('/connect/ask/close', { conversation_id: 'x' }, owner))).toEqual([400, { error: 'bad_conversation' }]);
    expect((await send('/connect/ask/close', { conversation_id: a.conv })).status).toBe(401);
  });
});
