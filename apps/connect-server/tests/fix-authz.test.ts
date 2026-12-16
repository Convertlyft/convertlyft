import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { draftProposal, getProposal, listBlocks, sendForApproval, approveProposal, markApplyFailed, rejectProposal } from '../../../packages/db/src/proposals.ts';
import {
  AUTHZ_ENV,
  anonymous,
  as,
  grant,
  seedPrincipal,
  type Principal,
} from './authz-fixtures.ts';

/**
 * S17 — THE 401/403 MATRIX FOR THE FIX PIPELINE.
 *
 * Every action × {no session, other tenant, member, `ai_spend`, `repo_write`},
 * and every refusal checked twice: the status it answers, and a witness that
 * says whether it wrote anything anyway. A 403 that still moved the row is the
 * failure this file exists to catch, and it is not visible from the status.
 *
 * WHICH RIGHT GUARDS WHAT (G2-Q31, "Rights, unchanged"):
 *
 *   reads                                   -> 'member'
 *   send                                    -> 'ai_spend'
 *   approve · dismiss · reopen · copied     -> 'repo_write'
 *
 * `repo_write` on `copied` is the one that looks odd and is not: a Copy press
 * moves the proposal to `applied` and appends the ledger entry, so it IS the
 * apply on a copy-ready site. Guarding it at `member` would let a reader write
 * the hash-chained ledger.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let wsA: string;
let wsB: string;
let server: Server;
let base: string;

let owner: Principal;        // owner of wsA — holds every right
let member: Principal;       // member of wsA — holds none
let spender: Principal;      // member of wsA with `ai_spend` only
let writer: Principal;       // member of wsA with `repo_write` only
let stranger: Principal;     // a real account, a member of nothing
let ownerB: Principal;       // owner of wsB and of nothing else

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

const rights = async (principal: Principal, list: string[]) =>
  driver.exec(`update workspace_members set rights = $2 where user_id = $1`, [
    principal.userId,
    list,
  ]);

/** A fresh drafted proposal with two copy-ready blocks. */
async function seedDraft(): Promise<string> {
  const { id } = await draftProposal(driver, {
    workspaceId: wsA,
    fixIdentity: `page:/pricing#title:${Math.random()}`,
    title: 'Give the pricing page a title',
    detail: {},
    baseline: {},
    revertPlan: {},
    blocks: [
      { kind: 'title', pageUrl: 'https://a.example/pricing', content: 'Pricing' },
      { kind: 'h1', pageUrl: 'https://a.example/pricing', content: 'What it costs' },
    ],
  });
  return id;
}

const statusOf = async (id: string) => (await getProposal(driver, wsA, id))?.status;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  wsA = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;

  owner = await seedPrincipal(db, 'fix-owner@example.com');
  member = await seedPrincipal(db, 'fix-member@example.com');
  spender = await seedPrincipal(db, 'fix-spender@example.com');
  writer = await seedPrincipal(db, 'fix-writer@example.com');
  stranger = await seedPrincipal(db, 'fix-stranger@example.com');
  ownerB = await seedPrincipal(db, 'fix-owner-b@example.com');

  await grant(db, wsA, owner, 'owner');
  await grant(db, wsA, member, 'member');
  await grant(db, wsA, spender, 'member');
  await grant(db, wsA, writer, 'member');
  await grant(db, wsB, ownerB, 'owner');
  await rights(spender, ['ai_spend']);
  await rights(writer, ['repo_write']);

  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

// NOTHING IS DELETED BETWEEN TESTS, and the reason is worth keeping.
// `fix_ledger` is append-only — a trigger refuses DELETE and UPDATE, which is
// exactly what a hash-chained ledger should do — and a proposal with an entry
// against it cannot be deleted either, because the cascade would have to touch
// that row. Every test seeds its own proposal under a random fix identity and
// asserts about THAT id, so the tables are left to grow.

describe('reads are member-gated, and scoped to the workspace', () => {
  it('refuses with no credential at all — a secret is not an identity', async () => {
    expect((await get(`/connect/fixes?ws=${wsA}`, anonymous)).status).toBe(401);
  });

  it('refuses an account that is a member of nothing', async () => {
    expect((await get(`/connect/fixes?ws=${wsA}`, as(stranger))).status).toBe(403);
  });

  it('refuses the owner of another workspace', async () => {
    expect((await get(`/connect/fixes?ws=${wsA}`, as(ownerB))).status).toBe(403);
  });

  it('lets a plain member read', async () => {
    // The default read is the owner's inbox — what is waiting for a press —
    // so the draft is sent first. A drafted row is deliberately not in it.
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    const res = await get(`/connect/fixes?ws=${wsA}`, as(member));
    expect(res.status).toBe(200);
    const rows = ((await res.json()) as { rows: Array<{ id: string }> }).rows;
    expect(rows.some((r) => r.id === id)).toBe(true);
  });

  it('does not list a draft nobody has been asked about yet', async () => {
    const id = await seedDraft();
    const has = async (query: string) => {
      const res = await get(`/connect/fixes?ws=${wsA}${query}`, as(member));
      return ((await res.json()) as { rows: Array<{ id: string }> }).rows.some((r) => r.id === id);
    };
    // The default read is the owner's inbox: what is waiting for a press.
    expect(await has('')).toBe(false);
    expect(await has('&status=drafted')).toBe(true);
  });

  it('never leaks another workspace’s blocks to its own owner', async () => {
    const id = await seedDraft();
    const res = await get(`/connect/fixes/blocks?ws=${wsB}&proposal=${id}`, as(ownerB));
    // Not a 403 — wsB's owner may read wsB. The row simply is not theirs, and
    // the answer must be empty rather than a refusal that confirms it exists.
    expect(res.status).toBe(200);
    expect(((await res.json()) as { rows: unknown[] }).rows).toEqual([]);
  });
});

describe('send is the one action ai_spend owns', () => {
  const send = (id: string, who: Record<string, string>) =>
    post('/connect/fixes/send', { ws: wsA, proposal: id }, who);

  it('401 with no credential, and the draft does not move', async () => {
    const id = await seedDraft();
    expect((await send(id, anonymous)).status).toBe(401);
    expect(await statusOf(id)).toBe('drafted');
  });

  it('403 for a member with no rights, and the draft does not move', async () => {
    const id = await seedDraft();
    expect((await send(id, as(member))).status).toBe(403);
    expect(await statusOf(id)).toBe('drafted');
  });

  it('403 for another tenant, and the draft does not move', async () => {
    const id = await seedDraft();
    expect((await send(id, as(ownerB))).status).toBe(403);
    expect(await statusOf(id)).toBe('drafted');
  });

  it('403 for repo_write alone — the rights are not a ladder', async () => {
    const id = await seedDraft();
    expect((await send(id, as(writer))).status).toBe(403);
    expect(await statusOf(id)).toBe('drafted');
  });

  it('200 for ai_spend, and the draft moves', async () => {
    const id = await seedDraft();
    expect((await send(id, as(spender))).status).toBe(200);
    expect(await statusOf(id)).toBe('queued_for_approval');
  });

  it('200 for the owner, who holds every right implicitly', async () => {
    const id = await seedDraft();
    expect((await send(id, as(owner))).status).toBe(200);
  });
});

describe('approve, dismiss, reopen and copy are repo_write', () => {
  const approve = (id: string, who: Record<string, string>) =>
    post('/connect/fixes/approve', { ws: wsA, proposal: id }, who);

  it('401 with no credential, and nothing is approved', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    expect((await approve(id, anonymous)).status).toBe(401);
    expect(await statusOf(id)).toBe('queued_for_approval');
  });

  it('403 for a plain member, and nothing is approved', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    expect((await approve(id, as(member))).status).toBe(403);
    expect(await statusOf(id)).toBe('queued_for_approval');
  });

  it('403 for ai_spend alone — spending is not approving', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    expect((await approve(id, as(spender))).status).toBe(403);
    expect(await statusOf(id)).toBe('queued_for_approval');
  });

  it('403 for another tenant, and nothing is approved', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    expect((await approve(id, as(ownerB))).status).toBe(403);
    expect(await statusOf(id)).toBe('queued_for_approval');
  });

  it('200 for repo_write, and the blocks come back released', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    const res = await approve(id, as(writer));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { blocks: Array<{ released_at: string | null }> };
    expect(body.blocks).toHaveLength(2);
    expect(body.blocks.every((b) => b.released_at !== null)).toBe(true);
  });

  it('dismiss: 403 for a member, 200 for repo_write, and the why is kept', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    expect((await post('/connect/fixes/dismiss', { ws: wsA, proposal: id }, as(member))).status).toBe(403);
    expect(await statusOf(id)).toBe('queued_for_approval');
    const res = await post(
      '/connect/fixes/dismiss',
      { ws: wsA, proposal: id, why: 'the page is being rewritten' },
      as(writer),
    );
    expect(res.status).toBe(200);
    expect((await getProposal(driver, wsA, id))!.dismissed_note).toBe('the page is being rewritten');
  });

  it('reopen: 403 for a member, 200 for repo_write', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    await rejectProposal(driver, wsA, id);
    expect((await post('/connect/fixes/reopen', { ws: wsA, proposal: id }, as(member))).status).toBe(403);
    expect(await statusOf(id)).toBe('rejected');
    expect((await post('/connect/fixes/reopen', { ws: wsA, proposal: id }, as(writer))).status).toBe(200);
    expect(await statusOf(id)).toBe('queued_for_approval');
  });

  it('copied: 403 for a member — the press is what writes the ledger', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    await approveProposal(driver, wsA, id);
    const [first] = await listBlocks(driver, wsA, id);
    expect((await post('/connect/fixes/copied', { ws: wsA, block: first!.id }, as(member))).status).toBe(403);
    expect((await listBlocks(driver, wsA, id))[0]!.copied_at).toBeNull();
  });

  it('copied: 403 for ai_spend, 200 for repo_write, and the last one applies', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    await approveProposal(driver, wsA, id);
    const blocks = await listBlocks(driver, wsA, id);
    expect((await post('/connect/fixes/copied', { ws: wsA, block: blocks[0]!.id }, as(spender))).status).toBe(403);

    const first = await post('/connect/fixes/copied', { ws: wsA, block: blocks[0]!.id }, as(writer));
    expect(first.status).toBe(200);
    expect(((await first.json()) as { applied: boolean }).applied).toBe(false);
    expect(await statusOf(id)).toBe('approved');

    const last = await post('/connect/fixes/copied', { ws: wsA, block: blocks[1]!.id }, as(writer));
    expect(((await last.json()) as { applied: boolean }).applied).toBe(true);
    expect(await statusOf(id)).toBe('applied');
  });

  it('copied: another tenant cannot stamp a block, even holding repo_write there', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    await approveProposal(driver, wsA, id);
    const [first] = await listBlocks(driver, wsA, id);
    // Named as wsB, which ownerB may write to — the block is not wsB's, and the
    // refusal must not say whether it exists.
    const res = await post('/connect/fixes/copied', { ws: wsB, block: first!.id }, as(ownerB));
    expect(res.status).toBe(409);
    expect((await listBlocks(driver, wsA, id))[0]!.copied_at).toBeNull();
  });
});

describe('a transition that cannot happen answers 409, not 500', () => {
  it('approving something already approved', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    await approveProposal(driver, wsA, id);
    const res = await post('/connect/fixes/approve', { ws: wsA, proposal: id }, as(writer));
    expect(res.status).toBe(409);
  });

  it('sending a draft that was already sent', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    expect((await post('/connect/fixes/send', { ws: wsA, proposal: id }, as(owner))).status).toBe(409);
  });

  it('says one sentence, and never which of the reasons it was', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    await approveProposal(driver, wsA, id);
    const body = (await (await post('/connect/fixes/approve', { ws: wsA, proposal: id }, as(writer))).json()) as { error: string };
    expect(body.error).toMatch(/not where it was/);
    expect(body.error).not.toMatch(/approved|rejected|superseded/);
  });
});

describe('failed and retry are repo_write too, and the matrix says so', () => {
  /** Every principal, against one route, with a witness after each refusal. */
  const matrix = (
    name: string,
    path: string,
    setup: () => Promise<string>,
    unchanged: string,
    after: string,
  ) => {
    describe(name, () => {
      // THE HEADERS ARE BUILT INSIDE THE TEST, not in this array. `as(ownerB)`
      // evaluated here runs at describe time, before `beforeAll` has seeded
      // the principals — every row then sent no credential and passed on 401
      // while claiming to prove a 403.
      for (const [who, principal, status] of [
        ['no session', () => undefined, 401],
        ['another tenant', () => ownerB, 403],
        ['a plain member', () => member, 403],
        ['ai_spend alone', () => spender, 403],
      ] as const) {
        it(`${who} is refused ${status}, and the row does not move`, async () => {
          const id = await setup();
          const headers = principal() ? as(principal()!) : anonymous;
          expect((await post(path, { ws: wsA, proposal: id }, headers)).status).toBe(status);
          expect(await statusOf(id)).toBe(unchanged);
        });
      }

      it('repo_write succeeds, and the row moves', async () => {
        const id = await setup();
        expect((await post(path, { ws: wsA, proposal: id }, as(writer))).status).toBe(200);
        expect(await statusOf(id)).toBe(after);
      });
    });
  };

  const approved = async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    await approveProposal(driver, wsA, id);
    return id;
  };

  matrix('failed', '/connect/fixes/failed', approved, 'approved', 'apply_failed');

  matrix(
    'retry',
    '/connect/fixes/retry',
    async () => {
      const id = await approved();
      await markApplyFailed(driver, wsA, id, 'the page was not reachable');
      return id;
    },
    'apply_failed',
    'approved',
  );

  it('retry keeps the idempotency key, so the vendor sees one attempt', async () => {
    const { id } = await draftProposal(driver, {
      workspaceId: wsA,
      fixIdentity: `page:/retry#title:${Math.random()}`,
      title: 'A fix with a key',
      detail: {}, baseline: {}, revertPlan: {},
      idempotencyKey: 'the-one-key',
    });
    await sendForApproval(driver, wsA, id);
    await approveProposal(driver, wsA, id);
    await markApplyFailed(driver, wsA, id, 'nope');
    await post('/connect/fixes/retry', { ws: wsA, proposal: id }, as(writer));
    const row = await getProposal(driver, wsA, id);
    expect(row!.status).toBe('approved');
    expect(row!.idempotency_key).toBe('the-one-key');
    // The failure note is cleared: the owner has chosen to move past it.
    expect(row!.owner_note).toBeNull();
  });
});

describe('the gaps the matrix used to have', () => {
  it('blocks: refuses with no session, and for a non-member', async () => {
    const id = await seedDraft();
    expect((await get(`/connect/fixes/blocks?ws=${wsA}&proposal=${id}`, anonymous)).status).toBe(401);
    expect((await get(`/connect/fixes/blocks?ws=${wsA}&proposal=${id}`, as(stranger))).status).toBe(403);
  });

  it('dismiss: refuses with no session, for another tenant, and for ai_spend', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    for (const [headers, status] of [
      [anonymous, 401], [as(ownerB), 403], [as(spender), 403],
    ] as Array<[Record<string, string>, number]>) {
      expect((await post('/connect/fixes/dismiss', { ws: wsA, proposal: id }, headers)).status).toBe(status);
      expect(await statusOf(id)).toBe('queued_for_approval');
    }
  });

  it('reopen: refuses with no session, for another tenant, and for ai_spend', async () => {
    const id = await seedDraft();
    await sendForApproval(driver, wsA, id);
    await rejectProposal(driver, wsA, id);
    for (const [headers, status] of [
      [anonymous, 401], [as(ownerB), 403], [as(spender), 403],
    ] as Array<[Record<string, string>, number]>) {
      expect((await post('/connect/fixes/reopen', { ws: wsA, proposal: id }, headers)).status).toBe(status);
      expect(await statusOf(id)).toBe('rejected');
    }
  });

  it('copied: refuses with no session, and stamps nothing', async () => {
    const id = await approvedWithBlocks();
    const [first] = await listBlocks(driver, wsA, id);
    expect((await post('/connect/fixes/copied', { ws: wsA, block: first!.id }, anonymous)).status).toBe(401);
    expect((await listBlocks(driver, wsA, id))[0]!.copied_at).toBeNull();
  });

  it('a malformed id is a 400 at the door, not a 502 from the database', async () => {
    // `------------------------------------` is 36 characters and used to
    // reach a uuid column, where Postgres raised and the throw escaped.
    const res = await post(
      '/connect/fixes/approve',
      { ws: wsA, proposal: '------------------------------------' },
      as(writer),
    );
    expect(res.status).toBe(400);
  });

  it('an unknown status on the list read is a 400, not an empty list', async () => {
    const res = await get(`/connect/fixes?ws=${wsA}&status=whatever`, as(member));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('bad_status');
  });
});

async function approvedWithBlocks(): Promise<string> {
  const id = await seedDraft();
  await sendForApproval(driver, wsA, id);
  await approveProposal(driver, wsA, id);
  return id;
}
