import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import {
  AUTHZ_ENV,
  anonymous,
  as,
  grant,
  seedPrincipal,
  type Principal,
} from './authz-fixtures.ts';

/**
 * Task 8 — THE 401/403/200 MATRIX FOR THE TRIAGE ROUTES.
 *
 * Fix round 1 (controller ruling, IMPORTANT 4): ONE table-driven loop, one row per route, run over
 * the same five cases for all ELEVEN routes (the eleventh, rollout-dismiss, since Task 18 fix round 1)
 * — the two GETs included, since this whole room (per the
 * brief's own acceptance criteria) is gated on the `tasks` right throughout, with no read carve-out:
 *   anonymous → 401 · a stranger (member of nothing) → 403 · another workspace's owner → 403 ·
 *   a plain member without `tasks` → 403 · a member holding `tasks` → 200 (plus the workspace Owner,
 *   who holds every right implicitly, as a sixth sanity case).
 *
 * Fix round 2 (controller ruling, item 1): the 200 case used to assert only `not.toEqual(before)`,
 * which proves the row changed SOMEHOW, not that it changed AS THE ROUTE PROMISES. For `DELETE /rules`
 * that let a broken `removeOwnerRule` — one that sets `removed_at` but never brings the caught issues
 * back — pass, because `removed_at` alone already made the witness differ from `before`. Every route
 * below now carries an `expectAfterSuccess`, and the 200 case asserts `toEqual` against it exactly,
 * not merely `not.toEqual` against the start state. Confirmed the OLD assertion's blind spot for real
 * first (see the fix report's removal proof) before rewriting.
 *
 * Every refusal is checked with a witness read BEFORE and AFTER — a 403 that still mutated the row
 * is the bug this file exists to catch, invisible from the status code alone. Read routes carry no
 * witness (nothing to mutate); their coverage is the status code itself.
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let wsA: string;
let funnelId: string;
let server: Server;
let base: string;

let owner: Principal;    // owner of wsA — holds every right
let member: Principal;   // member of wsA — holds none
let tasker: Principal;   // member of wsA with `tasks` only
let stranger: Principal; // a real account, a member of nothing
let ownerB: Principal;   // owner of wsB and of nothing else

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
const del = (path: string, headers: Record<string, string>) =>
  fetch(`${base}${path}`, { method: 'DELETE', headers });
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

async function seedIssue(fp: string, over: Partial<{ status: string; substatus: string | null; ruleId: string | null }> = {}): Promise<void> {
  await driver.exec(
    `INSERT INTO issue_groups
       (workspace_id, fingerprint, title, culprit, level, first_seen, last_seen, event_count,
        kind, owner, owner_source, status, substatus, rule_id)
     VALUES ($1,$2,'TypeError: boom',NULL,NULL,now(),now(),1,'exception','yours','rule',$3,$4,$5)`,
    [wsA, fp, over.status ?? 'new', over.substatus ?? null, over.ruleId ?? null],
  );
}

/** A real event behind an issue, so the rule matcher (`createOwnerRule`, which reads `events_v2`
 *  through `matchOwnerRule`) has something to match — same shape ingest itself stores. */
async function seedEventFor(fp: string, message: string): Promise<void> {
  const visitor = await db.findOrCreateVisitor(wsA, `visitor-${randomUUID()}`);
  await db.insertEvent({
    workspaceId: wsA, funnelId, eventId: randomUUID(), visitorRowId: visitor, eventKey: 'exception', stageId: null,
    occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(),
    properties: { exception: { type: 'TypeError', value: message, frames: [] } },
    isInternal: false, issueFingerprint: fp,
  });
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  const created = await db.createWorkspace('theirs', 'https://a.example');
  wsA = created.workspace_id;
  funnelId = created.funnel_id;
  const wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;

  owner = await seedPrincipal(db, 'errors-owner@example.com');
  member = await seedPrincipal(db, 'errors-member@example.com');
  tasker = await seedPrincipal(db, 'errors-tasker@example.com');
  stranger = await seedPrincipal(db, 'errors-stranger@example.com');
  ownerB = await seedPrincipal(db, 'errors-owner-b@example.com');

  await grant(db, wsA, owner, 'owner');
  await grant(db, wsA, member, 'member');
  await grant(db, wsA, tasker, 'member');
  await grant(db, wsB, ownerB, 'owner');
  await driver.exec(`UPDATE workspace_members SET rights = $2 WHERE user_id = $1`, [tasker.userId, ['tasks']]);

  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

type Ctx = Record<string, string>;

interface RouteTest {
  name: string;
  method: 'GET' | 'POST' | 'DELETE';
  /** Fresh DB state for one sub-case; returns whatever ids the path/body/witness need. */
  seed: () => Promise<Ctx>;
  path: (ctx: Ctx) => string;
  body?: (ctx: Ctx) => unknown;
  /** Omitted for a read: nothing mutates, so there is nothing to witness. Returns a NORMALISED,
   *  deterministically-comparable snapshot (booleans/enums, not raw timestamps) so `toEqual` is exact,
   *  never a loose "differs from before". */
  witness?: (ctx: Ctx) => Promise<unknown>;
  /** What `witness()` must read after a genuine 200 — the full, precise effect the route promises,
   *  not merely "something changed" (fix round 2, item 1). Required whenever `witness` is given. */
  expectAfterSuccess?: (ctx: Ctx) => Promise<unknown>;
}

function callRoute(rt: RouteTest, ctx: Ctx, headers: Record<string, string>): Promise<Response> {
  const path = rt.path(ctx);
  if (rt.method === 'GET') return get(path, headers);
  if (rt.method === 'DELETE') return del(path, headers);
  return post(path, rt.body ? rt.body(ctx) : { ws: wsA }, headers);
}

/** The one table-driven loop (fix round 1, IMPORTANT 4; fix round 2, item 1), run once per route
 *  definition below. Principals are THUNKS (`() => stranger`, not `stranger`) evaluated inside each
 *  `it()`, after `beforeAll` has seeded them — a plain array literal captures `undefined` at
 *  `describe()`-collection time and every "403" case would silently degrade into "401", exactly the
 *  trap `fix-authz.test.ts`'s own header warns about. */
function runRoute(rt: RouteTest): void {
  describe(rt.name, () => {
    const refusals: Array<[string, () => Principal | undefined, number]> = [
      ['no session', () => undefined, 401],
      ['a stranger (member of nothing)', () => stranger, 403],
      ['another workspace’s owner', () => ownerB, 403],
      ['a plain member without tasks', () => member, 403],
    ];
    for (const [label, principal, status] of refusals) {
      it(`${label} → ${status}${rt.witness ? ', and the row does not change' : ''}`, async () => {
        const ctx = await rt.seed();
        const before = rt.witness ? await rt.witness(ctx) : null;
        const who = principal();
        const res = await callRoute(rt, ctx, who ? as(who) : anonymous);
        expect(res.status).toBe(status);
        if (rt.witness) expect(await rt.witness(ctx)).toEqual(before);
      });
    }

    it(`a member holding tasks → 200${rt.witness ? ', and the row changes EXACTLY as expected' : ''}`, async () => {
      const ctx = await rt.seed();
      const res = await callRoute(rt, ctx, as(tasker));
      expect(res.status).toBe(200);
      if (rt.witness && rt.expectAfterSuccess) {
        expect(await rt.witness(ctx)).toEqual(await rt.expectAfterSuccess(ctx));
      }
    });

    it(`the workspace Owner → 200, holding every right implicitly${rt.witness ? ', and the row changes EXACTLY as expected' : ''}`, async () => {
      const ctx = await rt.seed();
      const res = await callRoute(rt, ctx, as(owner));
      expect(res.status).toBe(200);
      if (rt.witness && rt.expectAfterSuccess) {
        expect(await rt.witness(ctx)).toEqual(await rt.expectAfterSuccess(ctx));
      }
    });
  });
}

const statusRow = async (fp: string): Promise<string> =>
  (await driver.query<{ status: string }>(`SELECT status FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [wsA, fp]))[0]!.status;

runRoute({
  name: 'GET /connect/errors/rules',
  method: 'GET',
  seed: async () => ({}),
  path: () => `/connect/errors/rules?ws=${wsA}`,
});

runRoute({
  name: 'GET /connect/errors/similar',
  method: 'GET',
  seed: async () => { const fp = randomUUID(); await seedIssue(fp); return { fp }; },
  path: (ctx) => `/connect/errors/similar?ws=${wsA}&fingerprint=${ctx.fp}`,
});

runRoute({
  name: 'DELETE /connect/errors/rules',
  method: 'DELETE',
  seed: async () => {
    const fp = randomUUID();
    const [rule] = await driver.query<{ id: string }>(
      `INSERT INTO error_owner_rules (workspace_id, match, value) VALUES ($1,'message',$2) RETURNING id`,
      [wsA, `del-${randomUUID()}`],
    );
    await seedIssue(fp, { status: 'ignored', substatus: 'by_rule', ruleId: rule!.id });
    return { ruleId: rule!.id, fp };
  },
  path: (ctx) => `/connect/errors/rules?ws=${wsA}&id=${ctx.ruleId}`,
  // { removed, issueStatus } — a boolean for removed_at (the exact timestamp is not deterministic
  // across sub-cases) and the issue's real status, so a "removed_at set but bring-back skipped" bug
  // cannot pass: it would read { removed: true, issueStatus: 'ignored' } against an expectation of
  // { removed: true, issueStatus: 'new' } and fail.
  witness: async (ctx) => {
    const [rule] = await driver.query<{ removed_at: string | null }>(`SELECT removed_at FROM error_owner_rules WHERE id = $1`, [ctx.ruleId]);
    return { removed: (rule?.removed_at ?? null) !== null, issueStatus: await statusRow(ctx.fp!) };
  },
  // The seeded issue's first_seen is `now()`, well inside NEW_ISSUE_WINDOW_MS — bring-back reads 'new'.
  expectAfterSuccess: async () => ({ removed: true, issueStatus: 'new' }),
});

runRoute({
  name: 'POST /connect/errors/set-aside',
  method: 'POST',
  seed: async () => { const fp = randomUUID(); await seedIssue(fp); return { fp }; },
  path: () => `/connect/errors/set-aside`,
  body: (ctx) => ({ ws: wsA, fingerprint: ctx.fp, form: 'forever' }),
  witness: async (ctx) => {
    const [row] = await driver.query<{ status: string; substatus: string | null }>(
      `SELECT status, substatus FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [wsA, ctx.fp]);
    return { status: row?.status, substatus: row?.substatus ?? null };
  },
  expectAfterSuccess: async () => ({ status: 'ignored', substatus: 'forever' }),
});

runRoute({
  name: 'POST /connect/errors/bring-back',
  method: 'POST',
  seed: async () => { const fp = randomUUID(); await seedIssue(fp, { status: 'ignored', substatus: 'forever' }); return { fp }; },
  path: () => `/connect/errors/bring-back`,
  body: (ctx) => ({ ws: wsA, fingerprint: ctx.fp }),
  witness: (ctx) => statusRow(ctx.fp!),
  // The seeded issue's first_seen is `now()` — bring-back reads 'new', never 'ongoing', here.
  expectAfterSuccess: async () => 'new',
});

runRoute({
  name: 'POST /connect/errors/answer',
  method: 'POST',
  seed: async () => { const fp = randomUUID(); await seedIssue(fp); return { fp }; },
  path: () => `/connect/errors/answer`,
  body: (ctx) => ({ ws: wsA, fingerprint: ctx.fp, owner: 'apps' }),
  witness: async (ctx) => {
    const [row] = await driver.query<{ owner: string; owner_source: string }>(
      `SELECT owner, owner_source FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [wsA, ctx.fp]);
    return { owner: row?.owner ?? null, ownerSource: row?.owner_source ?? null };
  },
  expectAfterSuccess: async () => ({ owner: 'apps', ownerSource: 'owner' }),
});

runRoute({
  name: 'POST /connect/errors/rules',
  method: 'POST',
  // A real matching issue behind the rule, so the witness can prove the FULL effect (rule created AND
  // the issue it catches actually set aside with a rule_id) — not just that a rule row exists.
  seed: async () => {
    const value = `checkout-broken-${randomUUID()}`;
    const fp = randomUUID();
    await seedIssue(fp, { status: 'new' });
    await seedEventFor(fp, value);
    return { value, fp };
  },
  path: () => `/connect/errors/rules`,
  body: (ctx) => ({ ws: wsA, match: 'message', value: ctx.value }),
  witness: async (ctx) => {
    const ruleRows = await driver.query(`SELECT 1 FROM error_owner_rules WHERE workspace_id = $1 AND value = $2`, [wsA, ctx.value]);
    const [issue] = await driver.query<{ status: string; substatus: string | null; rule_id: string | null }>(
      `SELECT status, substatus, rule_id FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [wsA, ctx.fp]);
    return { ruleExists: ruleRows.length > 0, issueStatus: issue?.status, issueSubstatus: issue?.substatus ?? null, issueHasRuleId: issue?.rule_id !== null };
  },
  expectAfterSuccess: async () => ({ ruleExists: true, issueStatus: 'ignored', issueSubstatus: 'by_rule', issueHasRuleId: true }),
});

runRoute({
  name: 'POST /connect/errors/merge',
  method: 'POST',
  seed: async () => {
    const source = randomUUID();
    const target = randomUUID();
    await seedIssue(source);
    await seedIssue(target);
    return { source, target };
  },
  path: () => `/connect/errors/merge`,
  body: (ctx) => ({ ws: wsA, fingerprint: ctx.source, into: ctx.target }),
  witness: async (ctx) => {
    const [row] = await driver.query<{ merged_into: string | null }>(`SELECT merged_into FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [wsA, ctx.source]);
    return row?.merged_into ?? null;
  },
  expectAfterSuccess: async (ctx) => ctx.target,
});

runRoute({
  name: 'POST /connect/errors/unmerge',
  method: 'POST',
  seed: async () => {
    const source = randomUUID();
    const target = randomUUID();
    await seedIssue(source);
    await seedIssue(target);
    await driver.exec(`UPDATE issue_groups SET merged_into = $3 WHERE workspace_id = $1 AND fingerprint = $2`, [wsA, source, target]);
    return { source, target };
  },
  path: () => `/connect/errors/unmerge`,
  body: (ctx) => ({ ws: wsA, fingerprint: ctx.source }),
  witness: async (ctx) => {
    const [row] = await driver.query<{ merged_into: string | null }>(`SELECT merged_into FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [wsA, ctx.source]);
    return row?.merged_into ?? null;
  },
  expectAfterSuccess: async () => null,
});

runRoute({
  name: 'POST /connect/errors/live',
  method: 'POST',
  seed: async () => { const fp = randomUUID(); await seedIssue(fp); return { fp }; },
  path: () => `/connect/errors/live`,
  body: (ctx) => ({ ws: wsA, fingerprint: ctx.fp }),
  witness: async (ctx) => {
    const [row] = await driver.query<{ fix_marked_at: string | null }>(`SELECT fix_marked_at FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [wsA, ctx.fp]);
    return (row?.fix_marked_at ?? null) !== null;
  },
  expectAfterSuccess: async () => true,
});

// Task 18 fix round 1 — the rollout note's dismissal is a workspace write, so it carries the same
// `tasks` gate as every other route here. Two segments, like the rest (errors-routes.ts header).
runRoute({
  name: 'POST /connect/errors/rollout-dismiss',
  method: 'POST',
  seed: async () => {
    const [run] = await driver.query<{ id: string }>(
      `INSERT INTO error_backfill_runs (workspace_id, ran_at, before, after)
       VALUES ($1, now() - interval '1 minute', '{}', '{}') RETURNING id`,
      [wsA],
    );
    return { runId: run!.id };
  },
  path: () => `/connect/errors/rollout-dismiss`,
  body: () => ({ ws: wsA }),
  witness: async (ctx) => {
    const [row] = await driver.query<{ dismissed_at: string | null; dismissed_by: string | null }>(
      `SELECT dismissed_at, dismissed_by FROM error_backfill_runs WHERE id = $1`, [ctx.runId]);
    return { dismissed: (row?.dismissed_at ?? null) !== null, by: (row?.dismissed_by ?? null) !== null };
  },
  expectAfterSuccess: async () => ({ dismissed: true, by: true }),
});

describe('a malformed request is a 400 at the door, never a 500', () => {
  it('set-aside with an unknown form', async () => {
    const fp = randomUUID();
    await seedIssue(fp);
    const res = await post('/connect/errors/set-aside', { ws: wsA, fingerprint: fp, form: 'whenever' }, as(tasker));
    expect(res.status).toBe(400);
  });

  it('answer with an owner value that is not one of the three', async () => {
    const fp = randomUUID();
    await seedIssue(fp);
    const res = await post('/connect/errors/answer', { ws: wsA, fingerprint: fp, owner: 'nobody' }, as(tasker));
    expect(res.status).toBe(400);
  });

  it('a bad workspace id is a 400 ahead of any role check', async () => {
    const res = await post('/connect/errors/set-aside', { ws: 'not-a-uuid', fingerprint: randomUUID(), form: 'forever' }, as(tasker));
    expect(res.status).toBe(400);
  });
});

describe('a POST outside this family falls through — IMPORTANT 2, verified again at the authz layer', () => {
  it('an unmounted /connect/errors/* POST path never reaches this handler’s own refusal', async () => {
    const res = await post('/connect/errors/unknown', { ws: wsA }, anonymous);
    expect(res.status).toBe(404);
  });
});
