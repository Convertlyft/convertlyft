import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { PLANS } from '../../../packages/db/src/plans.ts';
import { GUIDE_PER_IP } from '../../../packages/db/src/quota-ceilings.ts';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { ASK_ROUTE_PATHS } from '../lib/ask-routes.ts';
import { GUIDE_CREDENTIAL, GUIDE_PATH, GUIDE_SPINE, GUIDE_STATUS, guideBrief, guideCitations, guideQuotaKey } from '../lib/ask-guide.ts';
import { ASK_SKILLS } from '../lib/ask-skills.gen.ts';
import { JWT_SECRET } from './authz-fixtures.ts';
import { clearOfMinuteEdge } from '../../../scripts/test-setup/minute-edge.mjs';

/**
 * THE GUIDE LANE (DESIGN.md D11): the one Ask route a stranger may call.
 *
 * The assertions that matter are about spend: off means no fetch, a bad
 * question means no fetch, a breached quota means no fetch — and a refused
 * call is still counted, so knocking harder never helps. The rest is the
 * citation gate seen from the marketing site: a plan price the model cites
 * by id streams as the plan table's own string, and a digit it types itself
 * withholds the whole answer.
 */

const ENV = {
  PREVIEW_BASE_URL: 'http://localhost:3000',
  OPENROUTER_API_KEY: 'test-key',
  SUPABASE_JWT_SECRET: JWT_SECRET,
  CVL_GUIDE_ENABLED: '1',
};

let db: ConvertlyftDb;
let driver: PgDriver;
let server: Server;
let base: string;
let off: Server;
let offBase: string;

/** Every model call the stub saw. */
let calls: Array<{ body: Record<string, unknown> }> = [];
let stream: string[] = [];
/** Streams for the next calls in order, ahead of `stream` — the retry test
 *  answers the first call one way and the second another. */
let queued: string[][] = [];
const encoder = new TextEncoder();
const delta = (text: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`;
const finish = (reason: string) =>
  `data: ${JSON.stringify({ choices: [{ finish_reason: reason }], usage: { cost: 0.0001 } })}`;

const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  calls.push({ body });
  const lines = queued.shift() ?? stream;
  return new Response(
    new ReadableStream({
      start(c) {
        for (const line of lines) c.enqueue(encoder.encode(`${line}\n`));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}) as unknown as typeof fetch;

/** A fresh address per test, so one test's quota never reaches another. */
let nextIp = 1;
const ip = (): string => `203.0.113.${nextIp++}`;

const ask = (question: unknown, addr: string, headers: Record<string, string> = {}, at = base) =>
  fetch(`${at}${GUIDE_PATH}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': addr, ...headers },
    body: JSON.stringify({ question }),
  });

const frames = (text: string): Array<{ event: string; data: Record<string, unknown> }> =>
  [...text.matchAll(/^event: (\w+)\ndata: (.*)$/gm)].map((m) => ({ event: m[1]!, data: JSON.parse(m[2]!) }));

const streamed = async (question: string, addr: string) =>
  frames(await (await ask(question, addr, { accept: 'text/event-stream' })).text());

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  off = createConnectServer({ env: { ...ENV, CVL_GUIDE_ENABLED: undefined }, store: driver, fetchImpl });
  await new Promise<void>((resolve) => off.listen(0, '127.0.0.1', resolve));
  offBase = `http://127.0.0.1:${(off.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => off.close(resolve));
  await db.close();
});

beforeEach(() => {
  calls = [];
  queued = [];
  stream = [delta('Recordings are kept {{replay.retention}}.'), finish('stop'), 'data: [DONE]'];
});

describe('the gates, in spend order', () => {
  it('is not one of the owner-gated routes, and sits two segments deep like them', () => {
    expect(ASK_ROUTE_PATHS as readonly string[]).not.toContain(GUIDE_PATH);
    expect(GUIDE_PATH.split('/').filter(Boolean).length - 1).toBeLessThanOrEqual(2);
  });

  it('answers 503 guide_off with zero fetch when CVL_GUIDE_ENABLED is not 1', async () => {
    const res = await ask('How much is Starter?', ip(), {}, offBase);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'guide_off' });
    expect(calls.length).toBe(0);
  });

  it('refuses a bad question with zero fetch', async () => {
    expect((await ask('   ', ip())).status).toBe(400);
    expect((await ask('x'.repeat(401), ip())).status).toBe(400);
    expect((await ask(42, ip())).status).toBe(400);
    expect(calls.length).toBe(0);
  });

  it('answers a GET with 404 — the wrapper gives a stranger 401 on prod', async () => {
    const res = await fetch(`${base}${GUIDE_PATH}`);
    expect(res.status).toBe(404);
    expect(calls.length).toBe(0);
  });
});

describe('the citation gate, seen from the marketing site', () => {
  it('streams a figure the model cited by id as the plan table\'s own string', async () => {
    const all = await streamed('How long are recordings kept?', ip());
    expect(all[0]?.event).toBe('status');
    const cite = all.find((f) => f.event === 'citation');
    expect(cite?.data).toMatchObject({ id: 'replay.retention', text: `${PLANS.starter.replayRetentionDays} days`, tool: 'plans' });
    expect(cite?.data.text).toBe('90 days');
    const done = all[all.length - 1]!;
    expect(done.event).toBe('done');
    expect(done.data.status).toBe('ready');
    expect(done.data.answer).toBe('Recordings are kept 90 days.');
    expect((done.data.parts as Array<{ t: string }>).map((p) => p.t)).toEqual(['text', 'cite', 'text']);
    expect((done.data.citations as Array<{ id: string }>).map((c) => c.id)).toEqual(['replay.retention']);
    // One model call, on the routing class, no readings run.
    expect(calls.length).toBe(1);
    expect(calls[0]?.body.model).toBe('deepseek/deepseek-chat-v3.1');
  });

  it('withholds an answer that types a bare digit of its own — after one retry, never a third', async () => {
    stream = [delta('Recordings are kept '), delta('90 days.'), finish('stop'), 'data: [DONE]'];
    const res = await ask('How long are recordings kept?', ip());
    const body = (await res.json()) as { status: string; answer: string; refusal: string };
    expect(body.status).toBe('refused');
    expect(body.answer).toBe('');
    expect(body.refusal).toMatch(/numeral/);
    expect(calls.length).toBe(2);
  });

  it('retries once when the gate refuses the first draft, and streams only the second', async () => {
    queued = [
      [delta('Recordings are kept '), delta('90 days.'), finish('stop'), 'data: [DONE]'],
      [delta('Recordings are kept {{replay.retention}}.'), finish('stop'), 'data: [DONE]'],
    ];
    const all = await streamed('How long are recordings kept?', ip());
    expect(calls.length).toBe(2);
    // The first draft was collected, not painted: no refused frame reaches the wire.
    expect(all.map((f) => f.event)).toEqual(['status', 'text', 'citation', 'text', 'done']);
    const done = all[all.length - 1]!;
    expect(done.data.status).toBe('ready');
    expect(done.data.answer).toBe('Recordings are kept 90 days.');
    const systemOf = (i: number) =>
      (calls[i]?.body.messages as Array<{ role: string; content: string }>).find((m) => m.role === 'system')?.content ??
      '';
    const line = 'Your previous draft was refused because it typed a numeral. Use only {{id}} references.';
    expect(systemOf(0)).not.toContain(line);
    expect(systemOf(1)).toContain(line);
    expect(systemOf(1)).toContain(GUIDE_SPINE);
  });

  it("replays the first draft's frames in order when it passes — one fetch, the same wire as before", async () => {
    const all = await streamed('How long are recordings kept?', ip());
    expect(calls.length).toBe(1);
    expect(all.map((f) => f.event)).toEqual(['status', 'text', 'citation', 'text', 'done']);
  });

  it('the brief says the unit is inside each rendered value, so the model does not add it again', () => {
    const brief = guideBrief(guideCitations());
    expect(brief).toContain(`{{replay.sampling}} → renders as "100%" (already a percentage — do not add 'percent')`);
    expect(brief).toContain(`{{replay.retention}} → renders as "90 days" (already says days — do not add 'days')`);
    // Every id carries the note, not only the ones spelled out above.
    for (const line of brief.split('\n').filter((l) => l.startsWith('{{'))) expect(line).toContain('do not add');
  });

  it('lets a comparative word sit next to a text figure — text units are not claims of change', async () => {
    stream = [delta('Recordings are kept longer than a week: {{replay.retention}}.'), finish('stop'), 'data: [DONE]'];
    const res = await ask('How long are recordings kept?', ip());
    const body = (await res.json()) as { status: string; answer: string };
    expect(body.status).toBe('ready');
    expect(body.answer).toBe('Recordings are kept longer than a week: 90 days.');
  });

  it('builds the replay figures from the plan table, pre-rendered as text', () => {
    const sheet = guideCitations();
    expect(sheet['replay.sampling']?.value).toBe('100%');
    expect(sheet['replay.retention']?.value).toBe('90 days');
    expect(sheet['replay.retention']?.evidence).toBe('indexed');
  });

  /** Owner, 2026-09-29: every pricing surface is off, so the guide has no price to cite. */
  it('carries no price, plan or credit figure', () => {
    const sheet = guideCitations();
    expect(Object.keys(sheet).filter((id) => id.startsWith('plan.'))).toEqual([]);
    for (const c of Object.values(sheet)) expect(c.value, c.id).not.toMatch(/\$|credit/);
  });

  it('the spine says early access, names no price, sends people to Start free, and offers no trial', () => {
    expect(GUIDE_SPINE).toMatch(/EARLY ACCESS: everything is free for now/);
    expect(GUIDE_SPINE).toMatch(/no published prices/i);
    expect(GUIDE_SPINE).toMatch(/We will tell you before that changes/);
    expect(GUIDE_SPINE).not.toMatch(/\/pricing|what the plans include/);
    expect(GUIDE_SPINE).not.toMatch(/trial/i);
  });

  it('the product pack sells no purchase, no Ask, no GitHub App install and no before-and-after', () => {
    const body = ASK_SKILLS.find((s) => s.name === 'product-guide')?.body ?? '';
    const pack = ASK_SKILLS.find((s) => s.name === 'product-guide');
    expect(body).not.toMatch(/\bAsk\b/);
    expect(pack?.description).not.toMatch(/\bAsk\b/);
    expect(body).not.toMatch(/\/pricing|paid plans?|\bcredits?\b(?! card)/i);
    expect(body).not.toMatch(/Annual billing gives a discount/);
    expect(body).not.toMatch(/Auto top-up is\s+optional/);
    expect(body).not.toMatch(/GitHub/);
    expect(body).not.toMatch(/pull request/i);
  });

  it('sends the guide spine and the product pack, and nothing about any site', async () => {
    await ask('What is Convertlyft?', ip());
    const messages = calls[0]?.body.messages as Array<{ role: string; content: string }>;
    const system = messages.find((m) => m.role === 'system')?.content ?? '';
    expect(system).toContain(GUIDE_SPINE);
    expect(system).toContain('=== SKILL: product-guide ===');
    expect(system).toContain('I cannot see any site data until you sign in');
    expect(system).toMatch(/may not spell one out/);
    expect(system).toMatch(/every figure MUST be written as \{\{id\}\}/i);
    expect(system).toMatch(/never type a digit/i);
    expect(system).toContain('no backticks or code marks');
    expect(system).toContain('/start');
    expect(system).not.toContain('/pricing');
  });

  it('the product pack carries no digit — every figure comes from a citation', () => {
    const pack = ASK_SKILLS.find((s) => s.name === 'product-guide');
    expect(pack).toBeTruthy();
    expect(pack?.body).not.toMatch(/\d/);
    expect(pack?.description).not.toMatch(/\d/);
    expect(pack?.body).toMatch(/shows why visitors don't buy and what to change/);
    expect(pack?.body).toMatch(/never edits the site/i);
  });
});

describe('quota, before the model', () => {
  const dayCount = async (scope: string): Promise<number> => {
    const rows = await driver.query<{ count: string }>(
      `select count from api_quota where credential = $1 and scope = $2 and bucket = 'day'
        and bucket_start = date_trunc('day', now())`,
      [GUIDE_CREDENTIAL, scope],
    );
    return Number(rows[0]?.count ?? 0);
  };

  it('refuses the call past the per-address day ceiling with the model spy untouched, and still counts it', async () => {
    const addr = ip();
    const scope = `ip:${guideQuotaKey(addr)}`;
    await driver.query(
      `insert into api_quota (credential, scope, bucket, bucket_start, count)
       values ($1, $2, 'day', date_trunc('day', now()), $3)`,
      [GUIDE_CREDENTIAL, scope, GUIDE_PER_IP.day],
    );
    const res = await ask('How much is Starter?', addr);
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string; retry_after: number };
    expect(body.error).toBe('quota');
    expect(typeof body.retry_after).toBe('number');
    expect(calls.length).toBe(0);
    expect(await dayCount(scope)).toBe(GUIDE_PER_IP.day + 1);
  });

  it('allows the minute ceiling and refuses the call after it', async () => {
    await clearOfMinuteEdge(); // a per-minute limit: never straddle a minute boundary (CVL-388)
    const addr = ip();
    for (let i = 0; i < GUIDE_PER_IP.minute; i += 1) expect((await ask('How much is Starter?', addr)).status).toBe(200);
    expect((await ask('How much is Starter?', addr)).status).toBe(429);
    expect(calls.length).toBe(GUIDE_PER_IP.minute);
  });

  it('never stores a raw address — every per-address scope is ip: plus a sha256 hex', async () => {
    const addr = ip();
    await ask('How much is Starter?', addr);
    const rows = await driver.query<{ scope: string }>(`select distinct scope from api_quota where credential = $1`, [
      GUIDE_CREDENTIAL,
    ]);
    expect(rows.length).toBeGreaterThan(0);
    for (const { scope } of rows) {
      expect(scope).toMatch(/^(ip:[0-9a-f]{64}|)$/);
      expect(scope).not.toContain('203.0.113');
    }
    expect(rows.some((r) => r.scope === `ip:${guideQuotaKey(addr)}`)).toBe(true);
    // The platform-wide bucket rides beside the per-address ones.
    expect(rows.some((r) => r.scope === '')).toBe(true);
  });

  it('keys an IPv6 caller on its first sixty-four bits', () => {
    expect(guideQuotaKey('2001:db8:1:2::1')).toBe(guideQuotaKey('2001:db8:1:2:ffff::9'));
    expect(guideQuotaKey('2001:db8:1:2::1')).not.toBe(guideQuotaKey('2001:db8:1:3::1'));
    expect(guideQuotaKey('203.0.113.1')).not.toBe(guideQuotaKey('203.0.113.2'));
    expect(guideQuotaKey('unknown')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('falls back to cf-connecting-ip, then to a shared unknown key', async () => {
    const res = await fetch(`${base}${GUIDE_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip() },
      body: JSON.stringify({ question: 'How much is Starter?' }),
    });
    expect(res.status).toBe(200);
    const bare = await fetch(`${base}${GUIDE_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question: 'How much is Starter?' }),
    });
    expect(bare.status).toBe(200);
    expect(await dayCount(`ip:${guideQuotaKey('unknown')}`)).toBeGreaterThanOrEqual(1);
  });
});

/**
 * THE LAST GENERIC LINE.
 *
 * The workspace lane's wait was rebuilt to name what it is doing — "Working out
 * which readings answer this" — because a blind critic called a screen that
 * said "Thinking…" for ten seconds indistinguishable from a hung page. This
 * lane kept the old word. It has no routing call, so it is a different wait,
 * but it is the same defect: a line that would sit unchanged under any question
 * in any product tells a person nothing about whether it is working.
 */
describe('the guide says what it is doing while it waits', () => {
  it('never sends the generic line', () => {
    const source = readFileSync(new URL('../lib/ask-guide.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/Thinking…/);
    expect(GUIDE_STATUS).toMatch(/^[A-Z].+…$/);
    expect(GUIDE_STATUS.length).toBeGreaterThan(20);
  });
});
