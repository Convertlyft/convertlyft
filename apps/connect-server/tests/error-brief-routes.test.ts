import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { SERVER_FAILING_NOTE } from '../../../packages/db/src/error-doors.ts';
import { markErrorFixed } from '../../../packages/db/src/error-triage.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * Task 15 — the doors over HTTP (docs/design/errors-room-2026-09-25.md §9.2, §10, §11):
 *   GET  /connect/errors/issue       the issue, its timeline, latest event, brief, renderings, doors
 *   POST /connect/errors/brief-link  a signed link to the full brief, 7 days
 *   GET  /connect/errors/brief?t=    the full brief, read by whoever holds the link — no session
 * Authorization of the first two is `error-brief-routes-authz.test.ts`'s job.
 */

const SECRET = 'brief-link-test-secret';
const APP = 'https://app.example';
const ENV = { ...AUTHZ_ENV, CVL_BRIEF_LINK_SECRET: SECRET, CONVERTLYFT_APP_URL: `${APP}/somewhere` };

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let funnelId: string;
let owner: Principal;
let server: Server;
let base: string;
let bare: Server; // the same service with no signing secret at all
let bareBase: string;

async function listen(env: Record<string, string>): Promise<[Server, string]> {
  const s = createConnectServer({ env, store: driver });
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const addr = s.address();
  return [s, `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`];
}

async function seedIssue(fp: string, over: Partial<{ kind: string; owner: string; status: string; title: string }> = {}) {
  await driver.exec(
    `INSERT INTO issue_groups (workspace_id, fingerprint, title, culprit, level, first_seen, last_seen, event_count,
       kind, owner, owner_source, status)
     VALUES ($1,$2,$3,'renderCart (/assets/cart.js)','error',now() - interval '3 days',now(),1,$4,$5,'rule',$6)`,
    [ws, fp, over.title ?? 'ReferenceError: CartItems is not defined', over.kind ?? 'exception', over.owner ?? 'yours', over.status ?? 'new'],
  );
}

async function seedEvent(fp: string, key: string, properties: Record<string, unknown>) {
  const visitor = await db.findOrCreateVisitor(ws, `v-${randomUUID()}`);
  const at = new Date().toISOString();
  await db.insertEvent({
    workspaceId: ws, funnelId, eventId: randomUUID(), visitorRowId: visitor, eventKey: key, stageId: null,
    occurredAt: at, receivedAt: at, properties: { session_id: randomUUID(), ...properties }, isInternal: false, issueFingerprint: fp,
  });
}

const fp = () => randomUUID().replace(/-/g, '').slice(0, 16);
const getIssue = (f: string, who: Principal | undefined = owner) =>
  fetch(`${base}/connect/errors/issue?ws=${ws}&fingerprint=${f}`, { headers: as(who) });
const postLink = (b: string, body: unknown, who: Principal | undefined = owner) =>
  fetch(`${b}/connect/errors/brief-link`, { method: 'POST', headers: as(who), body: JSON.stringify(body) });

type Json = Record<string, any>;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  const created = await db.createWorkspace('brief routes', 'https://shop-a.example');
  ws = created.workspace_id;
  funnelId = created.funnel_id;
  owner = await seedPrincipal(db, 'brief-owner@example.com');
  await grant(db, ws, owner, 'owner');
  [server, base] = await listen(ENV);
  [bare, bareBase] = await listen(AUTHZ_ENV);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => bare.close(() => resolve()));
  await db.close();
});

describe('GET /connect/errors/issue', () => {
  it('answers the issue, its latest event, counts, the brief with four renderings, and the doors', async () => {
    const f = fp();
    await seedIssue(f);
    await seedEvent(f, 'exception', {
      path: '/cart', url: 'https://shop-a.example/cart',
      exception: { type: 'ReferenceError', value: 'CartItems is not defined', frames: [{ fn: 'open', file: 'https://cdn.else.example/x.js', line: 3, col: 2, in_app: false }] },
    });
    const res = await getIssue(f);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.issue).toMatchObject({ fingerprint: f, ref: `CVL-E${f.slice(0, 8)}`, kind: 'exception', owner: 'yours', status: 'new' });
    expect(body.latestEvent.page).toBe('/cart');
    expect(body.latestEvent.frames[0].sym_reason).toBe('No source map for this file');
    expect(body.counts).toMatchObject({ value: 1, unit: 'times', sessions: 1, people: 1 });
    expect(body.brief.schema).toBe('cvl.fix-brief/1');
    expect(Object.keys(body.renderings).sort()).toEqual(['aiFull', 'aiShort', 'appMaker', 'ticket']);
    // One casing (fix round 1, promoted c): every rendering a door names is a key of `renderings`.
    const copy = body.doors.find((d: Json) => d.door === 'copy');
    for (const name of copy.renderings) expect(Object.keys(body.renderings), name).toContain(name);
    expect(body.action).toBe('fix');
    expect(body.note).toBeNull();
    expect(body.doors.map((d: Json) => d.door)).toEqual(['mcp', 'copy', 'deeplinks']);
    expect(Array.isArray(body.activity)).toBe(true);
    expect(Array.isArray(body.changeMarkers)).toBe(true);
  });

  // CVL-388 S21: no link that opens without signing in is minted; the deep links carry the short write-up only.
  it('mints no brief link, so no deep link carries one', async () => {
    const f = fp();
    await seedIssue(f);
    const body = (await (await getIssue(f)).json()) as Json;
    expect(body.briefLink).toBeNull();
    const deep = body.doors.find((d: Json) => d.door === 'deeplinks');
    for (const link of deep.links) {
      const decoded = link.id === 'cursor' ? decodeURIComponent(decodeURIComponent(link.url)) : decodeURIComponent(link.url);
      expect(decoded, link.id).not.toContain('/connect/errors/brief?t=');
    }
  });

  // Task 16 resolved the `needs_repo_check` this used to pin: the door is offered only once a stack file
  // is found IN the repository. The ready / removed cases, with a repository to look in, are in
  // `error-fix-draft.test.ts`; this service has no GitHub App configured, so nothing can be looked up.
  it('offers no draft door when the connected repository cannot be read, whatever the stack names', async () => {
    const f = fp();
    await seedIssue(f);
    await seedEvent(f, 'exception', {
      path: '/cart', url: 'https://shop-a.example/cart',
      // Off the site's host, so the detail never goes looking for a public source map over the network.
      exception: { type: 'ReferenceError', value: 'CartItems is not defined', frames: [{ fn: 'open', file: 'https://cdn.else.example/src/cart.ts', line: 3, col: 2, in_app: true }] },
    });
    await driver.exec(
      `INSERT INTO connections (workspace_id, provider, environment, custody, account_ref, asset_ref, status)
       VALUES ($1, 'github', 'production', 'native', '123', 'acme/shop', 'connected')`,
      [ws],
    );
    try {
      const body = (await (await getIssue(f)).json()) as Json;
      expect(body.doors.map((d: Json) => d.door)).toEqual(['mcp', 'copy', 'deeplinks']);
    } finally {
      await driver.exec(`DELETE FROM connections WHERE workspace_id = $1`, [ws]);
    }
  });

  it('a set-aside issue has no doors — the action is bring it back', async () => {
    const f = fp();
    await seedIssue(f, { owner: 'browser' });
    const body = (await (await getIssue(f)).json()) as Json;
    expect(body.doors).toEqual([]);
    expect(body.action).toBe('bring_back');
  });

  it('a 5xx on the owner’s server offers the app-maker message, and says why', async () => {
    const f = fp();
    await seedIssue(f, { kind: 'request', title: '503 /api/cart' });
    await seedEvent(f, 'resource_error', { kind: 'http', url: 'https://shop-a.example/api/cart', status: 503 });
    const body = (await (await getIssue(f)).json()) as Json;
    expect(body.doors).toEqual([{ door: 'copy', renderings: ['appMaker'] }]);
    expect(body.note).toBe(SERVER_FAILING_NOTE);
    expect(body.counts.unit).toBe('page_loads');
  });

  it('carries the verdict line (Task 19): null with no fix on the clock, this issue’s reading with one', async () => {
    const f = fp();
    await seedIssue(f);
    expect(((await (await getIssue(f)).json()) as Json).verdict).toBeNull();
    // No events in the 14 days before the marker: a rate of 0, which can never close, and says why.
    await markErrorFixed(driver, ws, f, 'button', new Date(Date.now() - 3_600_000).toISOString());
    const body = (await (await getIssue(f)).json()) as Json;
    expect(body.verdict).toMatchObject({ state: 'quiet', markerSource: 'button', expected: null, needed: 3, noRate: 'no_events' });
  });

  it('refuses a missing fingerprint (400) and an unknown one (404)', async () => {
    expect((await fetch(`${base}/connect/errors/issue?ws=${ws}`, { headers: as(owner) })).status).toBe(400);
    expect((await getIssue('not-a-real-one')).status).toBe(404);
  });

  it('without a signing secret the page still answers, with no link and deep links that carry the short prompt', async () => {
    const f = fp();
    await seedIssue(f);
    const res = await fetch(`${bareBase}/connect/errors/issue?ws=${ws}&fingerprint=${f}`, { headers: as(owner) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Json;
    expect(body.briefLink).toBeNull();
    expect(body.doors.map((d: Json) => d.door)).toContain('deeplinks');
  });
});

describe('POST /connect/errors/brief-link → GET /connect/errors/brief?t=', () => {
  // CVL-388 S21 + S28: no link is minted (410), and no link reads anything — whatever it carries (410).
  it('mints no link (410), and a brief link reads nothing, with or without a token, signed or not (410)', async () => {
    const f = fp();
    await seedIssue(f, { title: 'TypeError: price is undefined' });
    const res = await postLink(base, { ws, fingerprint: f });
    expect(res.status).toBe(410);
    expect(((await res.json()) as Json).error).toMatch(/switched off/);
    for (const q of ['', '?t=x.y', '?t=eyJ3Ijoid3MifQ.c2ln']) {
      const read = await fetch(`${base}/connect/errors/brief${q}`, { headers: anonymous });
      expect(read.status, q).toBe(410);
      const text = await read.text();
      expect(text).toMatch(/switched off/);
      expect(text).not.toContain('TypeError: price is undefined');
    }
  });

  it('brief-link refuses an unknown issue (404) and mints nothing for a known one (410), secret or not', async () => {
    expect((await postLink(base, { ws, fingerprint: 'no-such-issue' })).status).toBe(404);
    const f = fp();
    await seedIssue(f);
    expect((await postLink(bareBase, { ws, fingerprint: f })).status).toBe(410);
    expect((await fetch(`${bareBase}/connect/errors/brief?t=x.y`)).status).toBe(410);
  });

  it('only GET reads the brief; a POST to that path is not this route', async () => {
    const res = await fetch(`${base}/connect/errors/brief`, { method: 'POST', headers: anonymous, body: '{}' });
    expect(res.status).toBe(404);
  });
});
