import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Task 15 — THE 401/403/200 MATRIX FOR THE DOORS, table-driven like `errors-routes-authz.test.ts`:
 * anonymous → 401 · a stranger → 403 · another workspace's owner → 403 · a plain member without
 * `tasks` → 403 · a member holding `tasks` → 200 · the workspace Owner → 200.
 *
 * Neither route writes, but a refused POST /brief-link must also mint nothing: the witness is the body —
 * a refusal never carries a link. And the one ungated route beside them, GET /connect/errors/brief, is
 * gated by its signature alone: a stranger with a real link reads it, a stranger without one does not.
 */

const SECRET = 'authz-brief-secret';
let db: ConvertlyftDb;
let driver: PgDriver;
let wsA: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let tasker: Principal;
let stranger: Principal;
let ownerB: Principal;

async function seedIssue(): Promise<string> {
  const fp = randomUUID().replace(/-/g, '').slice(0, 16);
  await driver.exec(
    `INSERT INTO issue_groups (workspace_id, fingerprint, title, culprit, level, first_seen, last_seen, event_count,
       kind, owner, owner_source, status)
     VALUES ($1,$2,'TypeError: boom',NULL,NULL,now(),now(),1,'exception','yours','rule','new')`,
    [wsA, fp],
  );
  return fp;
}

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  wsA = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  const wsB = (await db.createWorkspace('somebody else', 'https://b.example')).workspace_id;
  owner = await seedPrincipal(db, 'brief-authz-owner@example.com');
  member = await seedPrincipal(db, 'brief-authz-member@example.com');
  tasker = await seedPrincipal(db, 'brief-authz-tasker@example.com');
  stranger = await seedPrincipal(db, 'brief-authz-stranger@example.com');
  ownerB = await seedPrincipal(db, 'brief-authz-owner-b@example.com');
  await grant(db, wsA, owner, 'owner');
  await grant(db, wsA, member, 'member');
  await grant(db, wsA, tasker, 'member');
  await grant(db, wsB, ownerB, 'owner');
  await driver.exec(`UPDATE workspace_members SET rights = $2 WHERE user_id = $1`, [tasker.userId, ['tasks']]);

  server = createConnectServer({ env: { ...AUTHZ_ENV, CVL_BRIEF_LINK_SECRET: SECRET }, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

interface RouteTest {
  name: string;
  call: (fp: string, headers: Record<string, string>) => Promise<Response>;
  /** CVL-388 S20-0 (QA-016): a view-only seat may READ an issue's page, never act on it. */
  memberReads?: boolean;
  /** What a seat holding the right gets: 200, or 410 for the retired brief-link minting (CVL-388 S21). */
  allowed?: number;
}

/** Principals are thunks, evaluated inside each `it()` after `beforeAll` seeded them (see errors-routes-authz). */
function runRoute(rt: RouteTest): void {
  describe(rt.name, () => {
    const refusals: Array<[string, () => Principal | undefined, number]> = [
      ['no session', () => undefined, 401],
      ['a stranger (member of nothing)', () => stranger, 403],
      ['another workspace’s owner', () => ownerB, 403],
      ...(rt.memberReads ? [] : [['a plain member without tasks', () => member, 403] as [string, () => Principal | undefined, number]]),
    ];
    for (const [label, principal, status] of refusals) {
      it(`${label} → ${status}, and nothing about the issue or a link comes back`, async () => {
        const fp = await seedIssue();
        const who = principal();
        const res = await rt.call(fp, who ? as(who) : anonymous);
        expect(res.status).toBe(status);
        const text = await res.text();
        expect(text).not.toContain('brief?t=');
        expect(text).not.toContain('TypeError: boom');
      });
    }
    if (rt.memberReads) {
      it('a plain member without tasks → 200: reads the page, but no brief link and no draft door come back', async () => {
        const fp = await seedIssue();
        const res = await rt.call(fp, as(member));
        expect(res.status).toBe(200);
        const body = await res.json() as { briefLink: unknown; doors: Array<{ door: string }> };
        expect(JSON.stringify(body)).not.toContain('brief?t=');
        expect(body.briefLink).toBeNull();
        expect(body.doors.map((d) => d.door)).not.toContain('draft');
      });
    }
    it(`a member holding tasks → ${rt.allowed ?? 200}`, async () => {
      const fp = await seedIssue();
      expect((await rt.call(fp, as(tasker))).status).toBe(rt.allowed ?? 200);
    });
    it(`the workspace Owner → ${rt.allowed ?? 200}, holding every right implicitly`, async () => {
      const fp = await seedIssue();
      expect((await rt.call(fp, as(owner))).status).toBe(rt.allowed ?? 200);
    });
  });
}

runRoute({
  name: 'GET /connect/errors/issue',
  call: (fp, headers) => fetch(`${base}/connect/errors/issue?ws=${wsA}&fingerprint=${fp}`, { headers }),
  memberReads: true,
});

runRoute({
  name: 'POST /connect/errors/brief-link',
  call: (fp, headers) =>
    fetch(`${base}/connect/errors/brief-link`, { method: 'POST', headers, body: JSON.stringify({ ws: wsA, fingerprint: fp }) }),
  allowed: 410,
});

// CVL-388 S28: no link opens without signing in. A signed-in stranger and an anonymous caller hear the same 410.
describe('GET /connect/errors/brief — answers 410 to everyone', () => {
  it('a stranger, the owner and nobody all get 410 and no brief', async () => {
    await seedIssue();
    for (const headers of [as(stranger), as(owner), anonymous]) {
      const res = await fetch(`${base}/connect/errors/brief?t=a.b`, { headers });
      expect(res.status).toBe(410);
      expect(await res.text()).not.toContain('TypeError: boom');
    }
  });
});
