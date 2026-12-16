import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { handleTelegramWebhook, type TelegramDeps, type TelegramTurnInput } from '../lib/telegram-bot.ts';
import { removeSeat } from '../../../packages/db/src/team.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * PHASE 2 — the TELEGRAM LINK routes, and ONLY those.
 *
 * `POST /connect/telegram/link` mints a one-time code that BINDS A CHAT to a
 * workspace. Whoever clicks that link gets a Telegram chat wired to the same
 * turn engine the dashboard uses — they can ask that workspace's agent
 * anything, and every answer is billed to that workspace. An unchecked mint is
 * therefore not "a row": it is a durable back door into somebody else's data
 * that survives every later session, and the person holding it never appears in
 * `workspace_members` at all. The `disconnect` action is the other half — it
 * cuts a link the owner set up.
 *
 * `POST /connect/telegram/webhook` IS DELIBERATELY NOT MINE AND IS NOT TOUCHED.
 * api.telegram.org cannot present a `__Host-cvl_account` cookie any more than it can
 * present an owner token, so the webhook is mounted ABOVE the owner gate and
 * carries its own credential: the `secret_token` header set at setWebhook time.
 * The last describe block pins that it still works with no cookie, because
 * "roll the role gate across the service" is exactly the kind of change that
 * would break it by accident.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

const WEBHOOK_SECRET = 'test-webhook-secret';

const ENV = {
  // Ask is switched off unless the deployment says otherwise
  // (packages/db/src/ask-switch.ts); this suite exercises it switched on.
  CVL_ASK_ENABLED: '1',
  ...AUTHZ_ENV,
  CVL_TELEGRAM_BOT_TOKEN: 'bot-token',
  CVL_TELEGRAM_BOT_USERNAME: 'cvl_test_bot',
  CVL_TELEGRAM_WEBHOOK_SECRET: WEBHOOK_SECRET,
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;

let owner: Principal;
let member: Principal;
let stranger: Principal;
let destinationsOnly: Principal;
let spender: Principal;

/** Telegram is never actually called; this counts any attempt to. */
let telegramCalls = 0;
const fetchImpl = (async () => {
  telegramCalls += 1;
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}) as unknown as typeof fetch;

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

/**
 * Both halves of the binding: the outstanding invitations, and the chats
 * already wired to this workspace. A refusal must move neither.
 */
const linkState = async () => ({
  codes: await driver.query<{ code: string; used_at: string | null }>(
    'select code, used_at from telegram_link_codes where workspace_id = $1 order by code',
    [ws],
  ),
  links: await driver.query<{ chat_id: string }>(
    'select chat_id::text from telegram_links where workspace_id = $1 order by chat_id',
    [ws],
  ),
});

/** A chat already bound, so `disconnect` has something to cut. */
const linkChat = (chatId: number) =>
  driver.exec(
    `insert into telegram_links (chat_id, workspace_id, last_update_id) values ($1, $2, 0)
       on conflict (chat_id) do update set workspace_id = excluded.workspace_id`,
    [chatId, ws],
  );

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;

  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  // SEC-12: a seat that may manage destinations but not spend the AI budget,
  // and one that may spend it. A linked chat talks to the agent, so linking
  // is spending.
  destinationsOnly = await seedPrincipal(db, 'destinations@example.com');
  spender = await seedPrincipal(db, 'spender@example.com');
  await grant(db, ws, destinationsOnly, 'member');
  await grant(db, ws, spender, 'member');
  await driver.exec(`update workspace_members set rights = $3 where workspace_id = $1 and user_id = $2`, [ws, destinationsOnly.userId, ['destinations']]);
  await driver.exec(`update workspace_members set rights = $3 where workspace_id = $1 and user_id = $2`, [ws, spender.userId, ['ai_spend']]);

  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await driver.exec('delete from telegram_link_codes');
  await driver.exec('delete from telegram_links');
  telegramCalls = 0;
});

interface MutatingRoute {
  name: string;
  setup: () => Promise<void>;
  send: (headers: Record<string, string>) => Promise<Response>;
  /** The state a refusal must leave exactly as `setup` left it. */
  witness: () => Promise<unknown>;
}

const MUTATING: MutatingRoute[] = [
  {
    // THE BACK DOOR. A minted code is an invitation to bind a chat to this
    // workspace's agent, and whoever redeems it never appears in
    // `workspace_members`.
    name: 'POST /connect/telegram/link (mint a connect code)',
    setup: async () => {},
    send: (headers) => post('/connect/telegram/link', { ws }, headers),
    witness: linkState,
  },
  {
    name: 'POST /connect/telegram/link (disconnect)',
    setup: async () => {
      await linkChat(4242);
    },
    send: (headers) => post('/connect/telegram/link', { ws, action: 'disconnect' }, headers),
    witness: linkState,
  },
];

for (const route of MUTATING) {
  describe(route.name, () => {
    it('refuses a NON-MEMBER with 403, and writes nothing', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as(stranger))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
    });

    it('refuses a MEMBER with 403, and writes nothing', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as(member))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
    });

    it('SEC-12: refuses a seat with destinations but not ai_spend, and writes nothing', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as(destinationsOnly))).status).toBe(403);
      expect(await route.witness()).toEqual(before);
    });

    it('SEC-12: lets a seat with ai_spend through', async () => {
      await route.setup();
      expect((await route.send(as(spender))).status).toBe(200);
    });

    it('lets the OWNER through', async () => {
      await route.setup();
      expect((await route.send(as(owner))).status).toBe(200);
    });

    it('refuses the shared secret alone with 401 — a token is not an identity', async () => {
      await route.setup();
      const before = await route.witness();
      expect((await route.send(as())).status).toBe(401);
      expect(await route.witness()).toEqual(before);
    });

    it('still refuses an unauthenticated caller with 401', async () => {
      await route.setup();
      expect((await route.send(anonymous)).status).toBe(401);
    });
  });
}

/**
 * THE CODE, SAID ON ITS OWN. "Writes nothing" is a deep-equal on the tables;
 * this is the thing that matters about a refused mint — no usable code came
 * back in the body. A 403 that still returned a live `t.me/...?start=` link
 * would satisfy every assertion above it, because the row check would pass on
 * the next request rather than this one.
 */
describe('POST /connect/telegram/link — a refusal hands out no invitation', () => {
  const cases: Array<[string, () => Record<string, string>, number]> = [
    ['a NON-MEMBER', () => as(stranger), 403],
    ['a MEMBER', () => as(member), 403],
    ['the shared secret alone', () => as(), 401],
  ];

  for (const [who, headers, status] of cases) {
    it(`${who} gets no code and no deep link`, async () => {
      const res = await post('/connect/telegram/link', { ws }, headers());
      expect(res.status).toBe(status);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.code, 'a refused mint handed out a working connect code').toBeUndefined();
      expect(JSON.stringify(body)).not.toMatch(/t\.me/);
    });
  }

  it('THE CONTROL — the owner does get one, so the three above mean something', async () => {
    const res = await post('/connect/telegram/link', { ws }, as(owner));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: string; url: string };
    expect(typeof body.code).toBe('string');
    expect(body.url).toContain('t.me/cvl_test_bot?start=');
  });
});

/** The read: linked state is a MEMBER right, as in the board family. */
describe('GET /connect/telegram/link — a read', () => {
  beforeEach(() => linkChat(99));

  it('refuses a NON-MEMBER with 403', async () => {
    expect((await get(`/connect/telegram/link?ws=${ws}`, as(stranger))).status).toBe(403);
  });

  it('lets a MEMBER read', async () => {
    expect((await get(`/connect/telegram/link?ws=${ws}`, as(member))).status).toBe(200);
  });

  it('lets the OWNER read', async () => {
    expect((await get(`/connect/telegram/link?ws=${ws}`, as(owner))).status).toBe(200);
  });

  it('refuses the shared secret alone with 401', async () => {
    expect((await get(`/connect/telegram/link?ws=${ws}`, as())).status).toBe(401);
  });
});

/**
 * THE WEBHOOK IS STILL ABOVE THE GATE.
 *
 * Its credential is the `secret_token` header, and it must keep working with no
 * cookie and no shared secret at all. Both directions are pinned: the right
 * secret is accepted, the wrong one is refused — and the refusal is the
 * webhook's own, not the role gate's, which the body is what proves since both
 * answer 401.
 */
describe('the telegram webhook is not mine, and still is not gated', () => {
  const deliver = (secret: string | null, update: unknown) =>
    fetch(`${base}/connect/telegram/webhook`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(secret === null ? {} : { 'x-telegram-bot-api-secret-token': secret }),
      },
      body: JSON.stringify(update),
    });

  it('accepts a correctly signed delivery carrying no cookie at all', async () => {
    const res = await deliver(WEBHOOK_SECRET, { update_id: 1, message: { chat: { id: 7 }, text: 'hello' } });
    expect(res.status, 'the Telegram webhook was put behind an identity it cannot present').toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('refuses a wrong secret with its OWN 401, not the role gate’s', async () => {
    const res = await deliver('nope', { update_id: 2, message: { chat: { id: 7 }, text: 'hello' } });
    expect(res.status).toBe(401);
    expect(JSON.stringify(await res.json())).not.toMatch(/authentication required|not a member/);
  });

  it('refuses a missing secret the same way', async () => {
    const res = await deliver(null, { update_id: 3, message: { chat: { id: 7 }, text: 'hello' } });
    expect(res.status).toBe(401);
  });
});

/**
 * A LINK LIVES AND DIES WITH THE SEAT THAT MADE IT.
 *
 * A linked chat runs Ask turns billed to this workspace, so it is a seat in
 * all but name. It used to outlive the seat that minted it — removing the
 * person or locking the account left the chat asking away, with no seat, no
 * rights and no suspension check behind it. Now the link records who made it,
 * removing that seat cuts it, and every turn re-asks the question
 * POST /connect/ask/turn asks: a live seat holding `ai_spend`, on an account
 * that is not suspended.
 */
describe('a telegram link lives and dies with the seat that made it', () => {
  let seq = 0;
  /** A fresh seat with these rights, so removing it leaves the suite's seats alone. */
  const seat = async (rights: string[]) => {
    seq += 1;
    const p = await seedPrincipal(db, `linker-${seq}@example.com`);
    await grant(db, ws, p, 'member');
    await driver.exec(`update workspace_members set rights = $3 where workspace_id = $1 and user_id = $2`, [ws, p.userId, rights]);
    return p;
  };

  const sent: string[] = [];
  const turns: TelegramTurnInput[] = [];

  /** One update straight into the webhook handler, the store being the real one. */
  let updateId = 1000;
  const say = async (chatId: number, text: string) => {
    updateId += 1;
    const update = { update_id: updateId, message: { chat: { id: chatId }, text } };
    const deps: TelegramDeps = {
      env: ENV as never,
      store: driver,
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { text?: string };
        if (typeof body.text === 'string') sent.push(body.text);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as never,
      readJson: async () => update,
      workspaceFrom: () => ws,
      requireRole: async () => {
        throw new Error('the webhook must never call the cookie gate');
      },
      runTurn: async (_deps, input) => {
        turns.push(input);
        return 'the answer';
      },
    };
    const req = { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': WEBHOOK_SECRET } } as never;
    const res = { writeHead: () => {}, end: () => {} } as never;
    await handleTelegramWebhook(req, res, new URL('http://x/connect/telegram/webhook'), deps);
  };

  /** Mint through the real route as `who`, redeem from `chatId`. */
  const linkAs = async (who: Principal, chatId: number) => {
    const res = await post('/connect/telegram/link', { ws }, as(who));
    expect(res.status).toBe(200);
    const { code } = (await res.json()) as { code: string };
    await say(chatId, `/start ${code}`);
  };

  const suspend = (kind: 'soft' | 'lock' | null) =>
    driver.exec(
      kind
        ? `update billing_accounts set suspended_at = now(), suspend_kind = $2, suspend_reason = 'test' where id = (select billing_account_id from workspaces where id = $1)`
        : `update billing_accounts set suspended_at = null, suspend_kind = null, suspend_reason = null where id = (select billing_account_id from workspaces where id = $1)`,
      kind ? [ws, kind] : [ws],
    );

  beforeEach(async () => {
    sent.length = 0;
    turns.length = 0;
    await suspend(null);
  });
  afterAll(() => suspend(null));

  it('records who linked the chat', async () => {
    const linker = await seat(['ai_spend']);
    await linkAs(linker, 5101);
    const [row] = await driver.query<{ linked_by: string | null }>('select linked_by from telegram_links where chat_id = $1', [5101]);
    expect(row?.linked_by).toBe(linker.userId);
  });

  it('THE CONTROL — a live seat with ai_spend asks, and the turn carries that seat', async () => {
    const linker = await seat(['ai_spend']);
    await linkAs(linker, 5102);
    await say(5102, 'how is my site?');
    expect(turns.map((t) => t.question)).toEqual(['how is my site?']);
    expect(turns[0]?.membership).toEqual({ role: 'member', rights: ['ai_spend'] });
    expect(sent).toContain('the answer');
  });

  it("the turn's write authority is the linker's seat, no more and no less", async () => {
    const linker = await seat(['ai_spend', 'tasks']);
    await linkAs(linker, 5103);
    await say(5103, 'add a to-do');
    expect(turns[0]?.authority).toEqual({ membership: { role: 'member', rights: ['ai_spend', 'tasks'] } });
  });

  it('removing the seat cuts the chat it linked', async () => {
    const linker = await seat(['ai_spend']);
    await linkAs(linker, 5103);
    expect(await removeSeat(db.rawDriver() as never, ws, linker.userId)).toBe(true);
    expect(await driver.query('select 1 from telegram_links where chat_id = $1', [5103])).toEqual([]);
    await say(5103, 'how is my site?');
    expect(turns).toEqual([]);
  });

  it('a seat stamped removed by any other road still runs no turn', async () => {
    const linker = await seat(['ai_spend']);
    await linkAs(linker, 5104);
    await driver.exec('update workspace_members set removed_at = now() where workspace_id = $1 and user_id = $2', [ws, linker.userId]);
    await say(5104, 'how is my site?');
    expect(turns).toEqual([]);
    expect(sent.at(-1)).toMatch(/connect it again/i);
  });

  it('a linker who no longer holds ai_spend runs no turn', async () => {
    const linker = await seat(['ai_spend']);
    await linkAs(linker, 5105);
    await driver.exec(`update workspace_members set rights = '{destinations}' where workspace_id = $1 and user_id = $2`, [ws, linker.userId]);
    await say(5105, 'how is my site?');
    expect(turns).toEqual([]);
    expect(sent.at(-1)).toMatch(/connect it again/i);
  });

  it('a legacy link that never recorded its linker is asked to link again, and runs no turn', async () => {
    await linkChat(5106);
    await say(5106, 'how is my site?');
    expect(turns).toEqual([]);
    expect(sent.at(-1)).toMatch(/connect it again/i);
  });

  // Prod 2026-10-16: the owner's legacy chat read "Connected" in Settings and
  // "linked" in Send data, so nothing on either page asked them to link again.
  it('both reads say a legacy link needs reconnecting, and a recorded one does not', async () => {
    const reads = async () => {
      const link = (await (await get(`/connect/telegram/link?ws=${ws}`, as(owner))).json()) as { linked: boolean; needs_relink: boolean };
      const page = (await (await get(`/connect/destinations?ws=${ws}`, as(owner))).json()) as { capability: { telegram: { linked: boolean; needs_relink: boolean } } };
      return { link: { linked: link.linked, needs_relink: link.needs_relink }, page: { linked: page.capability.telegram.linked, needs_relink: page.capability.telegram.needs_relink } };
    };
    await linkChat(5108);
    expect(await reads()).toEqual({ link: { linked: true, needs_relink: true }, page: { linked: true, needs_relink: true } });
    await driver.exec('delete from telegram_links');
    await linkAs(owner, 5109);
    expect(await reads()).toEqual({ link: { linked: true, needs_relink: false }, page: { linked: true, needs_relink: false } });
  });

  it('reconnecting the same chat records its linker in place, with no disconnect and no gap', async () => {
    await linkChat(5110);
    await linkAs(owner, 5110);
    const rows = await driver.query<{ chat_id: string; linked_by: string | null }>('select chat_id::text, linked_by from telegram_links where workspace_id = $1', [ws]);
    expect(rows).toEqual([{ chat_id: '5110', linked_by: owner.userId }]);
  });

  for (const kind of ['lock', 'soft'] as const) {
    it(`a ${kind}-suspended account runs no turn, even on the owner's own link`, async () => {
      await linkAs(owner, 5107);
      await suspend(kind);
      await say(5107, 'how is my site?');
      expect(turns).toEqual([]);
      expect(sent.at(-1)).toMatch(kind === 'lock' ? /locked/i : /suspended/i);
    });
  }
});
