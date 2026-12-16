import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { fixVerdictFor } from '../../../packages/db/src/error-verdict-store.ts';
import { bindNativeConnection } from '../lib/connections-store.ts';
import { handleGithubWebhook } from '../lib/github-webhook.ts';
import { createConnectServer } from '../server.ts';

/**
 * Task 11 (docs/design/errors-room-2026-09-25.md §7.4, Q6) — the two events that start the fix clock
 * from GitHub itself, plus delivery idempotency (Ruling R3):
 *
 *   pull_request (closed, merged) whose head branch is `convertlyft/error-<8 hex>`  -> `pr_merged`
 *   push to the default branch, a commit saying `Fixes CVL-E<8 hex>`                -> `commit`
 *
 * The HMAC gate itself (`bad signature -> 401`) is already proven generically by
 * `github-routes.test.ts` against the `installation` event; the one case repeated here is that the
 * gate still stands in front of the two NEW events, not a re-proof of the HMAC itself.
 */

const ENV = { CONVERTLYFT_GITHUB_WEBHOOK_SECRET: 'whsec' };
const sign = (body: string): string => `sha256=${createHmac('sha256', 'whsec').update(body).digest('hex')}`;

let db: ConvertlyftDb;
let driver: PgDriver;
let nextInstallation = 900_001;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver();
});

afterAll(async () => {
  await db.close();
});

/** A fresh installation id per test, so tests sharing one in-memory database never see each other's
 *  connections — `findNativeConnections` is scoped to `account_ref`, so distinct ids are full isolation. */
function installation(): number {
  nextInstallation += 1;
  return nextInstallation;
}

async function workspace(): Promise<string> {
  return (await db.createWorkspace('github webhook fix', 'https://site.example')).workspace_id;
}

/** A minimal issue row, inserted directly — ported from `packages/db/tests/error-triage.test.ts`'s
 *  own `seedIssue`, since this file has no ingest pipeline in front of it to seed one honestly. */
async function seedIssue(ws: string, fp: string): Promise<void> {
  await driver.exec(
    `INSERT INTO issue_groups
       (workspace_id, fingerprint, title, culprit, level, first_seen, last_seen, event_count,
        kind, owner, owner_source, status, substatus, rule_id, merged_into)
     VALUES ($1,$2,'TypeError: boom',NULL,NULL,$3,$3,1,'exception','yours','rule','new',NULL,NULL,NULL)`,
    [ws, fp, '2026-09-25T00:00:00.000Z'],
  );
}

async function rowOf(ws: string, fp: string) {
  return (await driver.query<Record<string, unknown>>(
    `SELECT * FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [ws, fp],
  ))[0]!;
}

async function fixMarkerCount(ws: string, fp: string): Promise<number> {
  const rows = await driver.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM issue_activity WHERE workspace_id = $1 AND fingerprint = $2 AND kind = 'fix_marker'`,
    [ws, fp],
  );
  return Number(rows[0]!.n);
}

const FP = (hex8: string, tail = 'a'.repeat(32)): string => `${hex8}${tail}`;

function prMergedPayload(installationId: number, headRef: string, mergedAt: string | null, merged: boolean) {
  return JSON.stringify({
    action: 'closed',
    installation: { id: installationId },
    pull_request: { merged, merged_at: mergedAt, head: { ref: headRef } },
  });
}

function pushPayload(
  installationId: number,
  ref: string,
  defaultBranch: string,
  commits: Array<{ message: string; timestamp: string }>,
) {
  return JSON.stringify({
    installation: { id: installationId },
    ref,
    repository: { default_branch: defaultBranch },
    commits,
  });
}

// ---------------------------------------------------------------------------------- pull_request ---

describe('pull_request merged', () => {
  it('marks the issue fixed via the fix-PR branch name (Ruling R3)', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp = FP('deadbeef');
    await seedIssue(ws, fp);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = prMergedPayload(inst, 'convertlyft/error-deadbeef', '2026-09-30T10:00:00.000Z', true);
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'pull_request', 'delivery-pr-1');

    expect(res.status).toBe(200);
    expect((res.body as { handled: string }).handled).toBe('fixed');
    const row = await rowOf(ws, fp);
    expect(row.fix_marker_source).toBe('pr_merged');
    expect(new Date(row.fix_marked_at as string).toISOString()).toBe('2026-09-30T10:00:00.000Z');
  });

  it('does nothing for a PR closed without merging', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp = FP('deadc0de');
    await seedIssue(ws, fp);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = prMergedPayload(inst, 'convertlyft/error-deadc0de', null, false);
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'pull_request', 'delivery-pr-2');

    expect((res.body as { handled: string }).handled).toBe('ignored');
    expect((await rowOf(ws, fp)).fix_marked_at).toBeNull();
  });

  it('refuses an ambiguous prefix rather than guessing', async () => {
    const ws = await workspace();
    const inst = installation();
    const fpA = FP('facade00', 'a'.repeat(32));
    const fpB = FP('facade00', 'b'.repeat(32));
    await seedIssue(ws, fpA);
    await seedIssue(ws, fpB);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = prMergedPayload(inst, 'convertlyft/error-facade00', '2026-09-30T10:00:00.000Z', true);
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'pull_request', 'delivery-pr-3');

    expect((res.body as { handled: string }).handled).toBe('ambiguous');
    expect((await rowOf(ws, fpA)).fix_marked_at).toBeNull();
    expect((await rowOf(ws, fpB)).fix_marked_at).toBeNull();
  });

  it('reports not_found for a prefix no workspace of this installation holds', async () => {
    const ws = await workspace();
    const inst = installation();
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = prMergedPayload(inst, 'convertlyft/error-00000000', '2026-09-30T10:00:00.000Z', true);
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'pull_request', 'delivery-pr-4');

    expect((res.body as { handled: string }).handled).toBe('not_found');
  });

  it('resolves the right workspace when the installation is bound to two, and only one has the issue', async () => {
    const wsA = await workspace();
    const wsB = await workspace();
    const inst = installation();
    const fp = FP('ab5e17ce');
    await seedIssue(wsA, fp); // only wsA has it
    await bindNativeConnection(driver, wsA, 'github', 'production', String(inst));
    await bindNativeConnection(driver, wsB, 'github', 'production', String(inst));

    const body = prMergedPayload(inst, 'convertlyft/error-ab5e17ce', '2026-09-30T10:00:00.000Z', true);
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'pull_request', 'delivery-pr-5');

    expect((res.body as { handled: string }).handled).toBe('fixed');
    expect((await rowOf(wsA, fp)).fix_marker_source).toBe('pr_merged');
  });

  it('a duplicate delivery id writes only one fix_marker activity row', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp = FP('900dd06d');
    await seedIssue(ws, fp);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = prMergedPayload(inst, 'convertlyft/error-900dd06d', '2026-09-30T10:00:00.000Z', true);
    const first = await handleGithubWebhook(driver, ENV, body, sign(body), 'pull_request', 'delivery-dup-1');
    const second = await handleGithubWebhook(driver, ENV, body, sign(body), 'pull_request', 'delivery-dup-1');

    expect((first.body as { handled: string }).handled).toBe('fixed');
    expect((second.body as { handled: string }).handled).toBe('duplicate');
    expect(await fixMarkerCount(ws, fp)).toBe(1);
  });

  it('refuses cross-workspace ambiguity: one match apiece in two workspaces bound to the same installation', async () => {
    const wsA = await workspace();
    const wsB = await workspace();
    const inst = installation();
    const fpA = FP('c0113de0', 'a'.repeat(32));
    const fpB = FP('c0113de0', 'b'.repeat(32)); // same 8 hex prefix, a DIFFERENT workspace's issue
    await seedIssue(wsA, fpA);
    await seedIssue(wsB, fpB);
    await bindNativeConnection(driver, wsA, 'github', 'production', String(inst));
    await bindNativeConnection(driver, wsB, 'github', 'production', String(inst));

    const body = prMergedPayload(inst, 'convertlyft/error-c0113de0', '2026-09-30T10:00:00.000Z', true);
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'pull_request', 'delivery-cross-amb');

    expect((res.body as { handled: string }).handled).toBe('ambiguous');
    expect((await rowOf(wsA, fpA)).fix_marked_at).toBeNull();
    expect((await rowOf(wsB, fpB)).fix_marked_at).toBeNull();
  });
});

// -------------------------------------------------------------------------------------------- push ---

describe('push', () => {
  it('marks the issue fixed for a "Fixes CVL-E<hex>" commit on the default branch, at the time the push arrived', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp = FP('c0ffee01');
    await seedIssue(ws, fp);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = pushPayload(inst, 'refs/heads/main', 'main', [
      { message: 'Fixes CVL-Ec0ffee01\n\nRoot cause was a null check.', timestamp: '2026-09-30T11:00:00.000Z' },
    ]);
    const received = new Date('2026-09-30T11:04:00.000Z');
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', 'delivery-push-1', received);

    expect((res.body as { handled: string; fixed: number }).handled).toBe('fixed');
    expect((res.body as { fixed: number }).fixed).toBe(1);
    const row = await rowOf(ws, fp);
    expect(row.fix_marker_source).toBe('commit');
    expect(new Date(row.fix_marked_at as string).toISOString()).toBe(received.toISOString());
  });

  // Final review, item 1: a commit's `timestamp` is its AUTHORED date, which can be days before it
  // reaches the default branch (a rebase, a long-lived branch). Every visit in between still ran the
  // old code, so a clock started at the commit date would count them as "came back".
  it('a commit authored 3 days before the push starts the clock when the push arrived, not at its own date', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp = FP('bac0da7e');
    await seedIssue(ws, fp);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));
    const received = new Date('2026-09-30T12:00:00.000Z');
    const authored = '2026-09-27T12:00:00.000Z';
    // A person's visit between the commit date and the push — it met the error, on the old code.
    const visitor = await db.findOrCreateVisitor(ws, 'visitor-backdated');
    await driver.exec(
      `INSERT INTO sessions (workspace_id, session_id, visitor_id, started_at, last_at) VALUES ($1, 'between', $2, $3, $3)`,
      [ws, visitor, '2026-09-28T12:00:00.000Z'],
    );
    await driver.exec(
      `INSERT INTO events_v2 (workspace_id, event_id, event_key, visitor_id, session_id, occurred_at, received_at, properties, issue_fingerprint)
       VALUES ($1, gen_random_uuid(), 'exception', gen_random_uuid(), 'between', $2, $2, $3::jsonb, $4)`,
      [ws, '2026-09-29T12:00:00.000Z', JSON.stringify({ url: 'https://site.example/cart' }), fp],
    );

    const body = pushPayload(inst, 'refs/heads/main', 'main', [{ message: 'Fixes CVL-Ebac0da7e', timestamp: authored }]);
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', 'delivery-backdated', received);

    expect((res.body as { handled: string }).handled).toBe('fixed');
    expect(new Date((await rowOf(ws, fp)).fix_marked_at as string).toISOString()).toBe(received.toISOString());
    const verdict = await fixVerdictFor(driver, ws, fp, new Date('2026-09-30T13:00:00.000Z'));
    expect(verdict?.state).not.toBe('came_back');
    expect(verdict?.state).toBe('quiet');
  });

  it('ignores a push to a branch other than the default', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp = FP('c0ffee02');
    await seedIssue(ws, fp);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = pushPayload(inst, 'refs/heads/feature-x', 'main', [
      { message: 'Fixes CVL-Ec0ffee02', timestamp: '2026-09-30T11:00:00.000Z' },
    ]);
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', 'delivery-push-2');

    expect((res.body as { handled: string }).handled).toBe('ignored');
    expect((await rowOf(ws, fp)).fix_marked_at).toBeNull();
  });

  it('marks every issue named across several commits in one push', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp1 = FP('aaaaaaa1');
    const fp2 = FP('bbbbbbb2');
    await seedIssue(ws, fp1);
    await seedIssue(ws, fp2);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = pushPayload(inst, 'refs/heads/main', 'main', [
      { message: 'Fixes CVL-Eaaaaaaa1', timestamp: '2026-09-30T12:00:00.000Z' },
      { message: 'unrelated commit', timestamp: '2026-09-30T12:05:00.000Z' },
      { message: 'Fixes CVL-Ebbbbbbb2', timestamp: '2026-09-30T12:10:00.000Z' },
    ]);
    const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', 'delivery-push-3');

    expect((res.body as { fixed: number }).fixed).toBe(2);
    expect((await rowOf(ws, fp1)).fix_marker_source).toBe('commit');
    expect((await rowOf(ws, fp2)).fix_marker_source).toBe('commit');
  });

  it('a duplicate delivery id writes only one fix_marker activity row', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp = FP('d0d0d0d0');
    await seedIssue(ws, fp);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = pushPayload(inst, 'refs/heads/main', 'main', [
      { message: 'Fixes CVL-Ed0d0d0d0', timestamp: '2026-09-30T13:00:00.000Z' },
    ]);
    const first = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', 'delivery-push-dup');
    const second = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', 'delivery-push-dup');

    expect((first.body as { handled: string }).handled).toBe('fixed');
    expect((second.body as { handled: string }).handled).toBe('duplicate');
    expect(await fixMarkerCount(ws, fp)).toBe(1);
  });

  it('a multi-ref push delivered twice with the same delivery id marks each issue only once', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp1 = FP('11110001');
    const fp2 = FP('22220002');
    await seedIssue(ws, fp1);
    await seedIssue(ws, fp2);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = pushPayload(inst, 'refs/heads/main', 'main', [
      { message: 'Fixes CVL-E11110001', timestamp: '2026-09-30T16:00:00.000Z' },
      { message: 'Fixes CVL-E22220002', timestamp: '2026-09-30T16:05:00.000Z' },
    ]);
    const first = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', 'delivery-multi-dup');
    const second = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', 'delivery-multi-dup');

    expect((first.body as { fixed: number }).fixed).toBe(2);
    expect((second.body as { fixed: number }).fixed).toBe(0);
    expect(await fixMarkerCount(ws, fp1)).toBe(1);
    expect(await fixMarkerCount(ws, fp2)).toBe(1);
  });
});

// --------------------------------------------------------------------------- the "Fixes" boundary ---

describe('push > "Fixes" needs a boundary, not a bare substring match', () => {
  const NEGATIVE: Array<{ name: string; message: string }> = [
    { name: 'a longer word containing "fixes" before it ("unfixes")', message: 'unfixes CVL-Ec0ffee01' },
    { name: 'a longer word containing "fixes" before it ("prefixes")', message: 'prefixes CVL-Ec0ffee01' },
    { name: 'one hex digit too many after the 8 — would otherwise truncate the ref', message: 'Fixes CVL-Ec0ffee012' },
  ];

  for (const { name, message } of NEGATIVE) {
    it(`does not mark the issue for ${name}`, async () => {
      const ws = await workspace();
      const inst = installation();
      const fp = FP('c0ffee01');
      await seedIssue(ws, fp);
      await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

      const body = pushPayload(inst, 'refs/heads/main', 'main', [{ message, timestamp: '2026-09-30T15:00:00.000Z' }]);
      const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', `delivery-neg-${name}`);

      expect((res.body as { fixed: number }).fixed).toBe(0);
      expect((await rowOf(ws, fp)).fix_marked_at).toBeNull();
    });
  }

  const POSITIVE: Array<{ name: string; message: string }> = [
    { name: 'a trailing period right after the 8 hex', message: 'Fixes CVL-Ec0ffee01.' },
    { name: 'lowercase "fixes" inside parentheses', message: '(fixes CVL-Ec0ffee01)' },
    { name: 'at the very start of the message', message: 'Fixes CVL-Ec0ffee01' },
  ];

  for (const { name, message } of POSITIVE) {
    it(`marks the issue for ${name}`, async () => {
      const ws = await workspace();
      const inst = installation();
      const fp = FP('c0ffee01');
      await seedIssue(ws, fp);
      await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

      const body = pushPayload(inst, 'refs/heads/main', 'main', [{ message, timestamp: '2026-09-30T15:00:00.000Z' }]);
      const res = await handleGithubWebhook(driver, ENV, body, sign(body), 'push', `delivery-pos-${name}`);

      expect((res.body as { fixed: number }).fixed).toBe(1);
      expect((await rowOf(ws, fp)).fix_marker_source).toBe('commit');
    });
  }
});

// ------------------------------------------------------------------------------------- signature ---

describe('the HMAC gate still stands in front of the two new events', () => {
  it('refuses an unsigned pull_request event', async () => {
    const body = prMergedPayload(installation(), 'convertlyft/error-deadbeef', '2026-09-30T10:00:00.000Z', true);
    const res = await handleGithubWebhook(driver, ENV, body, null, 'pull_request', 'delivery-bad-1');
    expect(res.status).toBe(401);
  });

  it('refuses an unsigned push event', async () => {
    const body = pushPayload(installation(), 'refs/heads/main', 'main', [
      { message: 'Fixes CVL-Edeadbeef', timestamp: '2026-09-30T10:00:00.000Z' },
    ]);
    const res = await handleGithubWebhook(driver, ENV, body, 'sha256=' + '0'.repeat(64), 'push', 'delivery-bad-2');
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------- routes-level wiring ---

describe('the route reads x-github-delivery and forwards it', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createConnectServer({ env: ENV, store: driver });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('a delivery replayed twice over real HTTP marks the issue fixed only once', async () => {
    const ws = await workspace();
    const inst = installation();
    const fp = FP('feedface');
    await seedIssue(ws, fp);
    await bindNativeConnection(driver, ws, 'github', 'production', String(inst));

    const body = prMergedPayload(inst, 'convertlyft/error-feedface', '2026-09-30T14:00:00.000Z', true);
    const headers = {
      'content-type': 'application/json',
      'x-hub-signature-256': sign(body),
      'x-github-event': 'pull_request',
      'x-github-delivery': 'http-delivery-1',
    };
    const post = () => fetch(`${base}/connect/github/webhook`, { method: 'POST', headers, body });

    const first = (await (await post()).json()) as { handled: string };
    const second = (await (await post()).json()) as { handled: string };

    expect(first.handled).toBe('fixed');
    expect(second.handled).toBe('duplicate');
    expect(await fixMarkerCount(ws, fp)).toBe(1);
  });
});
