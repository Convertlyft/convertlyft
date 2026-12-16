import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Task 16 — THE 401/403 MATRIX FOR POST /connect/errors/draft-fix, table-driven like
 * `errors-routes-authz.test.ts`, through the real server and the real `requireRole`.
 *
 * The press needs TWO rights: `ai_spend` (it calls a model) and `repo_write` (it ends in a pull request
 * against the owner's repository). So beside the usual four refusals, a seat holding only one of the
 * two is refused too — each way round.
 *
 * Every refusal is witnessed twice: no proposal was queued, and the model was never called (the injected
 * `fetchImpl` counts). A seat that passes both checks reaches the first business check, which in this
 * environment is the missing model key — 503, still with nothing queued and nothing called. That the
 * press works end to end, with a model and a repository, is `error-fix-draft.test.ts`'s job.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let wsA: string;
let funnelId: string;
let server: Server;
let base: string;
let calls = 0;

let owner: Principal;
let member: Principal;
let repoOnly: Principal;
let spendOnly: Principal;
let both: Principal;
let stranger: Principal;
let ownerB: Principal;

async function seedIssue(): Promise<string> {
  const fp = randomUUID().replace(/-/g, '').slice(0, 16);
  await driver.exec(
    `INSERT INTO issue_groups (workspace_id, fingerprint, title, culprit, level, first_seen, last_seen, event_count,
       kind, owner, owner_source, status)
     VALUES ($1,$2,'TypeError: boom','boom (/app.js)',NULL,now(),now(),1,'exception','yours','rule','new')`,
    [wsA, fp],
  );
  const visitor = await db.findOrCreateVisitor(wsA, `v-${randomUUID()}`);
  const at = new Date().toISOString();
  await db.insertEvent({
    workspaceId: wsA, funnelId, eventId: randomUUID(), visitorRowId: visitor, eventKey: 'exception', stageId: null,
    occurredAt: at, receivedAt: at,
    // Off the site's host, so the detail never looks for a public source map over the network.
    properties: { exception: { type: 'TypeError', value: 'boom', frames: [{ fn: 'a', file: 'https://cdn.else.example/src/a.ts', line: 1, col: 1, in_app: true }] } },
    isInternal: false, issueFingerprint: fp,
  });
  return fp;
}

const queued = async (fp: string) =>
  (await driver.query<{ n: number }>(`SELECT count(*)::int AS n FROM proposals WHERE fix_identity = $1`, [`error:${fp}`]))[0]!.n;

const press = (fp: string, headers: Record<string, string>) =>
  fetch(`${base}/connect/errors/draft-fix`, { method: 'POST', headers, body: JSON.stringify({ ws: wsA, fingerprint: fp }) });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  const created = await db.createWorkspace('theirs', 'https://a.example');
  wsA = created.workspace_id;
  funnelId = created.funnel_id;
  const wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;

  owner = await seedPrincipal(db, 'draft-owner@example.com');
  member = await seedPrincipal(db, 'draft-member@example.com');
  repoOnly = await seedPrincipal(db, 'draft-repo-only@example.com');
  spendOnly = await seedPrincipal(db, 'draft-spend-only@example.com');
  both = await seedPrincipal(db, 'draft-both@example.com');
  stranger = await seedPrincipal(db, 'draft-stranger@example.com');
  ownerB = await seedPrincipal(db, 'draft-owner-b@example.com');
  await grant(db, wsA, owner, 'owner');
  for (const p of [member, repoOnly, spendOnly, both]) await grant(db, wsA, p, 'member');
  await grant(db, wsB, ownerB, 'owner');
  const rights = (p: Principal, r: string[]) => driver.exec(`UPDATE workspace_members SET rights = $2 WHERE user_id = $1`, [p.userId, r]);
  await rights(repoOnly, ['repo_write']);
  await rights(spendOnly, ['ai_spend']);
  await rights(both, ['repo_write', 'ai_spend']);

  const fetchImpl = (async () => {
    calls += 1;
    return new Response('{}', { status: 500 });
  }) as typeof fetch;
  server = createConnectServer({ env: AUTHZ_ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('POST /connect/errors/draft-fix', () => {
  // Thunks, evaluated inside each `it()` after `beforeAll` seeded them (see errors-routes-authz).
  const refusals: Array<[string, () => Principal | undefined, number]> = [
    ['no session', () => undefined, 401],
    ['a stranger (member of nothing)', () => stranger, 403],
    ['another workspace’s owner', () => ownerB, 403],
    ['a plain member with neither right', () => member, 403],
    ['a member with repo_write but not ai_spend', () => repoOnly, 403],
    ['a member with ai_spend but not repo_write', () => spendOnly, 403],
  ];
  for (const [label, principal, status] of refusals) {
    it(`${label} → ${status}, nothing queued, no model called`, async () => {
      const fp = await seedIssue();
      const before = calls;
      const who = principal();
      const res = await press(fp, who ? as(who) : anonymous);
      expect(res.status).toBe(status);
      expect(await res.text()).not.toContain('boom');
      expect(await queued(fp)).toBe(0);
      expect(calls).toBe(before);
    });
  }

  for (const [label, principal] of [['a member holding both rights', () => both], ['the workspace Owner, holding every right', () => owner]] as const) {
    it(`${label} passes the gate and reaches the model-key check`, async () => {
      const fp = await seedIssue();
      const before = calls;
      const res = await press(fp, as(principal()));
      expect(res.status).toBe(503);
      expect(((await res.json()) as { error: string }).error).toMatch(/No model key/);
      expect(await queued(fp)).toBe(0);
      expect(calls).toBe(before);
    });
  }

  it('a missing fingerprint is a 400, and another method on the path is not this route', async () => {
    const res = await fetch(`${base}/connect/errors/draft-fix`, { method: 'POST', headers: as(owner), body: JSON.stringify({ ws: wsA }) });
    expect(res.status).toBe(400);
    const get = await fetch(`${base}/connect/errors/draft-fix?ws=${wsA}`, { headers: as(owner) });
    expect(get.status).toBe(404);
  });
});
