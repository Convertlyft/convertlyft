import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';
import { meterRunCost } from '../../web/seo-meter.mjs';

/**
 * AGENT SURFACE S11 — `GET /connect/usage`, the in-app view of usage and the
 * budget (D17 amended, P13, D31). The same read as `cvl_usage`
 * (packages/db/src/usage.ts). Usage about the site is a member's to see; the
 * credit balance stays the owner's (§7.2, billing-authz.test.ts).
 */
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
let member: Principal;
let stranger: Principal;

const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('theirs', 'https://a.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  member = await seedPrincipal(db, 'member@example.com');
  stranger = await seedPrincipal(db, 'stranger@example.com');
  await grant(db, ws, owner, 'owner');
  await grant(db, ws, member, 'member');
  // What the doors recorded and what was bought, as they write it.
  await driver.exec(`insert into api_tool_usage (workspace_id, day, tool, calls, tokens) values ($1, (now() at time zone 'UTC')::date, 'cvl_kpi', 3, 1200)`, [ws]);
  // 0265: through the one write the SEO service uses, so the pull lands on operator_runs (the
  // daily limit's own sum) AND on vendor_calls, which is what posts the credit spend.
  await meterRunCost(driver, ws, 'seo_research', 0.05);

  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

describe('GET /connect/usage', () => {
  it('answers the owner with usage and the daily ceiling as a share, never in credits', async () => {
    const res = await get(`/connect/usage?ws=${ws}`, as(owner));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    expect(body.evidence).toBe('measured');
    // 0.05 of the default daily limit, rounded (CVL-446 #7): about 5%; no dollar amount anywhere (owner 2026-10-09).
    expect(body.daily_limit).toMatchObject({ used_percent: 5, used_step: 'about_5', paused: null });
    // guard: CVL-448 (a) — credits are a hidden cost meter: no credit limit, balance or draw reaches the owner, switch or not.
    expect(body.daily_limit).not.toHaveProperty('limit_credits');
    expect('credits' in body).toBe(false);
    expect(JSON.stringify(body)).not.toMatch(/usd|credit/i);
    expect(body.tool_answers.today).toEqual({ calls: 3, tokens: 1200 });
  });

  it('answers a member with usage, and no credit block or note either', async () => {
    const res = await get(`/connect/usage?ws=${ws}`, as(member));
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, any>;
    // guard: CVL-448 (a) — there is no owner-only credit block to withhold, so no note says it is withheld.
    expect('credits' in body).toBe(false);
    expect('credits_note' in body).toBe(false);
    expect(body.tool_answers.today.calls).toBe(3);
  });

  it('refuses a non-member with 403 and an unauthenticated caller with 401', async () => {
    expect((await get(`/connect/usage?ws=${ws}`, as(stranger))).status).toBe(403);
    expect((await get(`/connect/usage?ws=${ws}`, anonymous)).status).toBe(401);
  });

  it('refuses a request with no workspace', async () => {
    expect((await get('/connect/usage', as(owner))).status).toBe(400);
  });
});

// 0267 — the three meters ride the same read, for every member, counted for the account.
describe('the meters (0267)', () => {
  it('answers visits, pages and replays for the month with their states, and the replay policy', async () => {
    const visitor = await db.findOrCreateVisitor(ws, 'v-meters');
    await driver.exec(`insert into sessions (workspace_id, session_id, visitor_id, started_at, last_at, event_count) values ($1, 's-m1', $2, now(), now(), 2)`, [ws, visitor]);
    // The earlier reads stored this month fresh; age the row so this read recounts it (the staleness rule).
    await driver.exec(`update account_usage_month set computed_at = now() - interval '1 hour'`);
    const body = (await (await get(`/connect/usage?ws=${ws}`, as(member))).json()) as Record<string, any>;
    expect(body.meters).toMatchObject({
      month: expect.stringMatching(/^\d{4}-\d{2}-01$/),
      // The default is the phase switch, open since the paid launch (2026-10-14).
      enforced: true,
      visits: { used: 1, quota: null, percent: null, state: 'ok' },
      pages: { used: 0, quota: null, percent: null, state: 'ok' },
      replays: { used: 0, quota: null, percent: null, state: 'ok', policy: { state: 'on', rate: 1 } },
    });
    expect(typeof body.meters.as_of).toBe('string');
    expect(JSON.stringify(body)).not.toMatch(/usd/i);
  });
});


// MCP usability S9 — today's paid calls; under Pricing v2 (owner Q9) nothing on the read is in credits.
describe("today's paid calls (S9) and Pricing v2", () => {
  // guard: CVL-448 (a) — with the switch off a paid call no longer says what it drew in credits; the allowances show too.
  it('switch off: each paid call says what it was, never what it drew', async () => {
    const body = (await (await get(`/connect/usage?ws=${ws}`, as(owner))).json()) as Record<string, any>;
    expect(body.paid_today).toEqual([{ at: expect.any(String), what: 'seo_research' }]);
    expect('allowances' in body).toBe(true);
  });

  it('switch on: the allowances take the credits’ place, and no figure or sentence says credits', async () => {
    const before = process.env.CVL_PRICING_V2;
    process.env.CVL_PRICING_V2 = '1';
    try {
      for (const who of [owner, member]) {
        const body = (await (await get(`/connect/usage?ws=${ws}`, as(who))).json()) as Record<string, any>;
        expect(body.paid_today).toEqual([{ at: expect.any(String), what: 'seo_research' }]);
        expect(body.daily_limit).toMatchObject({ used_percent: 5, paused: null });
        expect('allowances' in body).toBe(true);
        expect(JSON.stringify(body)).not.toMatch(/credit/i);
      }
    } finally {
      if (before === undefined) delete process.env.CVL_PRICING_V2; else process.env.CVL_PRICING_V2 = before;
    }
  });
});

// CVL-388 S2: what Convertlyft absorbs (a Check now, a brief's calls before WORD) is not the account's to pay.
describe("today's paid calls leave out what Convertlyft pays for", () => {
  it('a Check now is not listed', async () => {
    await meterRunCost(driver, ws, 'seo_manual_pull', 0.0012, { billedTo: 'convertlyft', actionKind: 'rank-check' });
    const body = (await (await get(`/connect/usage?ws=${ws}`, as(owner))).json()) as Record<string, any>;
    expect(body.paid_today.map((p: { what: string }) => p.what)).toEqual(['seo_research']);
  });
});
