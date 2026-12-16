import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createConnectServer } from '../server.ts';
import { reviewDisposition } from '../lib/review-routes.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { resetFlagReadersForTesting } from '../../../packages/db/src/runtime-flags.ts';
import { resetSignalThrottleForTesting, setCaptureSinkForTesting, type CapturedError } from '../../../packages/db/src/server-errors.ts';
import { AUTHZ_ENV, anonymous, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * CVL-519 S7a — /connect/reviews and /connect/reviews/file (design-v3 §5): every path is a 404 while
 * the `site_reviews` flag is off; on, a member lists, asks and downloads, and nobody else does. The
 * download is the PDF itself from our own address: no Storage link, no token, ever reaches the browser (owner, 4 Nov).
 *
 * NO `Origin` HEADER IS SENT ANYWHERE IN THIS FILE — see `authz-fixtures.ts`.
 */

const STORAGE = 'https://storage.test';
const READY = randomUUID();
const OTHER_READY = randomUUID();
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let member: Principal;
let viewer: Principal;
let owner: Principal;
let stranger: Principal;
let readyId: string;
let queuedId: string;
const storageCalls: string[] = [];
let storageMode: 'ok' | 'fail' | 'big' = 'ok';
const PDF = new TextEncoder().encode('%PDF-1.7 the review');
let otherReadyId: string;

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
// Last calendar month (UTC), relative to today. A fixed '2026-09' seed broke on 1 Nov 2026: reviewAllowance owes last
// month's monthly review and keeps this month's remaining Mondays, and seeds made "now" count as this month's.
const NOW = new Date();
const lastFrom = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
const lastTo = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), 0)).toISOString().slice(0, 10);
const flag = async (on: boolean) => {
  await driver.exec(`insert into runtime_flags (name, enabled) values ('site_reviews', ${on}) on conflict (name) do update set enabled = ${on}`);
  resetFlagReadersForTesting();
};
const get = (path: string, headers: Record<string, string>) => fetch(`${base}${path}`, { headers, redirect: 'manual' });
const post = (body: unknown, headers: Record<string, string>) =>
  fetch(`${base}/connect/reviews`, { method: 'POST', headers, body: JSON.stringify(body) });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('reviews', 'https://www.shop-a.example')).workspace_id;
  await driver.exec(`UPDATE workspaces SET created_at = now() - interval '200 days' WHERE id = $1`, [ws]);
  member = await seedPrincipal(db, 'reviews-member@example.com');
  viewer = await seedPrincipal(db, 'reviews-viewer@example.com');
  owner = await seedPrincipal(db, 'reviews-owner@example.com');
  stranger = await seedPrincipal(db, 'reviews-stranger@example.com');
  await grant(db, ws, member, 'member');
  await grant(db, ws, viewer, 'member');
  await grant(db, ws, owner, 'owner');
  // G7: making a review needs "Use AI & paid scans"; the viewer is a member with no rights.
  await driver.exec(`UPDATE workspace_members SET rights = $2 WHERE user_id = $1`, [member.userId, ['ai_spend']]);
  const [ready] = await driver.query<{ id: string }>(
    `INSERT INTO site_reviews (id, workspace_id, kind, period_from, period_to, status, object_path, created_at)
     VALUES ($1, $2, 'monthly', $4, $5, 'ready', $3, $6) RETURNING id`, [READY, ws, `${ws}/${READY}.pdf`, lastFrom, lastTo, `${lastFrom}T00:00:00Z`]);
  const [queued] = await driver.query<{ id: string }>(
    `INSERT INTO site_reviews (workspace_id, kind, period_from, period_to, created_at) VALUES ($1, 'custom', '2026-08-01', '2026-08-10', $2) RETURNING id`, [ws, `${lastFrom}T00:00:00Z`]);
  readyId = ready!.id;
  queuedId = queued!.id;

  // Another site with a ready review of its own: asking for it under this site's ws is a 404, before Storage.
  const other = (await db.createWorkspace('reviews b', 'https://b.example')).workspace_id;
  const [otherReady] = await driver.query<{ id: string }>(
    `INSERT INTO site_reviews (id, workspace_id, kind, period_from, period_to, status, object_path, created_at)
     VALUES ($1, $2, 'monthly', $4, $5, 'ready', $3, $6) RETURNING id`, [OTHER_READY, other, `${other}/${OTHER_READY}.pdf`, lastFrom, lastTo, `${lastFrom}T00:00:00Z`]);
  otherReadyId = otherReady!.id;

  // Storage is answered here (the authenticated object read); every other fetch (this file's own requests) goes through.
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    if (!url.startsWith(STORAGE)) return real(input, init);
    storageCalls.push(`${init?.method ?? 'GET'} ${url} ${(init?.headers as Record<string, string> | undefined)?.authorization ?? ''}`);
    if (storageMode === 'fail') return new Response('{"error":"bucket detail","token":"leak"}', { status: 500 });
    if (storageMode === 'big') return new Response(new Uint8Array(8), { status: 200, headers: { 'content-length': '9000000' } });
    return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf', 'content-length': String(PDF.byteLength) } });
  });

  server = createConnectServer({ env: { ...AUTHZ_ENV, SUPABASE_URL: STORAGE, SUPABASE_SERVICE_ROLE_KEY: 'svc' }, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterEach(() => resetFlagReadersForTesting());

afterAll(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('flag off: every path is absent', () => {
  it('answers 404 to a member on all three', async () => {
    await flag(false);
    expect((await get(`/connect/reviews?ws=${ws}`, as(member))).status).toBe(404);
    expect((await post({ ws, from: day(-20), to: day(-1) }, as(member))).status).toBe(404);
    expect((await get(`/connect/reviews/file?ws=${ws}&id=${readyId}`, as(member))).status).toBe(404);
    expect(storageCalls).toEqual([]);
  });
});

describe('flag on', () => {
  it('lists the reviews and this month\'s count for a member, and for nobody else', async () => {
    await flag(true);
    expect((await get(`/connect/reviews?ws=${ws}`, anonymous)).status).toBe(401);
    expect((await get(`/connect/reviews?ws=${ws}`, as(stranger))).status).toBe(403);
    const res = await get(`/connect/reviews?ws=${ws}`, as(member));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reviews: { id: string }[]; allowance: unknown };
    expect(body.reviews.map((r) => r.id).sort()).toEqual([readyId, queuedId].sort());
    expect(body.allowance).toMatchObject({ limit: 8 });
  });

  it('asks for your dates: 201, then 200 with the same review; bad dates 400; a stranger or a view-only seat 403 and nothing made', async () => {
    await flag(true);
    const count = async () => (await driver.query(`SELECT 1 FROM site_reviews WHERE workspace_id = $1`, [ws])).length;
    const before = await count();
    expect((await post({ ws, from: day(-20), to: day(-1) }, as(stranger))).status).toBe(403);
    const viewOnly = await post({ ws, from: day(-20), to: day(-1) }, as(viewer));
    expect(viewOnly.status).toBe(403);
    expect(((await viewOnly.json()) as { error: string }).error).toMatch(/ai_spend/);
    expect(await count()).toBe(before);
    expect((await post({ ws, from: day(-30), to: day(-21) }, as(owner))).status).toBe(201);
    const first = await post({ ws, from: day(-20), to: day(-1) }, as(member));
    expect(first.status).toBe(201);
    const made = (await first.json()) as { review: { id: string } };
    const again = await post({ ws, from: day(-20), to: day(-1) }, as(member));
    expect(again.status).toBe(200);
    expect(((await again.json()) as { review: { id: string } }).review.id).toBe(made.review.id);
    const bad = await post({ ws, from: day(-3), to: day(0) }, as(member));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toMatch(/at the latest/);
    const [row] = await driver.query<{ created_by: string }>(`SELECT created_by FROM site_reviews WHERE id = $1`, [made.review.id]);
    expect(row!.created_by).toBe(member.userId);
  });

  // Owner, 4 Nov (CVL-519): Download and View stay on our own address, with no token in it. The route reads the PDF from
  // Storage with the service role and answers the bytes; it never answers a redirect.
  it('downloads a ready review as the PDF itself, from our address: the bytes, the headers, no Location, no token', async () => {
    await flag(true);
    storageMode = 'ok';
    storageCalls.length = 0;
    const res = await get(`/connect/reviews/file?ws=${ws}&id=${readyId}`, as(member));
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('content-type')).toBe('application/pdf');
    const name = `shop-a.example-review-${lastFrom}-to-${lastTo}.pdf`;
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    expect(res.headers.get('content-length')).toBe(String(PDF.byteLength));
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const body = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder().decode(body)).toBe('%PDF-1.7 the review');
    expect(new TextDecoder().decode(body)).not.toContain('token=');
    expect(storageCalls).toEqual([`GET ${STORAGE}/storage/v1/object/authenticated/reviews/${ws}/${readyId}.pdf Bearer svc`]);
    const view = await get(`/connect/reviews/file?ws=${ws}&id=${readyId}&view=1`, as(member));
    expect(view.status).toBe(200);
    expect(view.headers.get('content-disposition')).toBe(`inline; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    expect(view.headers.get('location')).toBeNull();
    // A view-only seat reads and downloads; it only cannot make reviews.
    expect((await get(`/connect/reviews?ws=${ws}`, as(viewer))).status).toBe(200);
    expect((await get(`/connect/reviews/file?ws=${ws}&id=${readyId}`, as(viewer))).status).toBe(200);
  });

  it('refuses before any Storage call: signed out 401, not a member 403, another site\'s or a queued review 404', async () => {
    await flag(true);
    storageMode = 'ok';
    storageCalls.length = 0;
    expect((await get(`/connect/reviews/file?ws=${ws}&id=${readyId}`, anonymous)).status).toBe(401);
    expect((await get(`/connect/reviews/file?ws=${ws}&id=${readyId}`, as(stranger))).status).toBe(403);
    expect((await get(`/connect/reviews/file?ws=${ws}&id=${otherReadyId}`, as(member))).status).toBe(404);
    expect((await get(`/connect/reviews/file?ws=${ws}&id=${queuedId}`, as(member))).status).toBe(404);
    expect(storageCalls).toEqual([]);
  });

  it('a Storage error, or a file too big to answer, is a plain 502 that never echoes Storage', async () => {
    await flag(true);
    const captured: CapturedError[] = [];
    resetSignalThrottleForTesting();
    setCaptureSinkForTesting((r) => captured.push(r));
    for (const mode of ['fail', 'big'] as const) {
      storageMode = mode;
      const res = await get(`/connect/reviews/file?ws=${ws}&id=${readyId}`, as(member));
      const text = await res.text();
      expect(res.status, mode).toBe(502);
      expect(res.headers.get('location'), mode).toBeNull();
      expect(text, mode).not.toMatch(/bucket detail|token|leak|supabase/i);
      expect(JSON.parse(text).error, mode).toMatch(/^This review /);
    }
    setCaptureSinkForTesting(null);
    storageMode = 'ok';
    // The too-large one is seen: a throttled warning with the size only (review of #2248, LOW).
    const big = captured.filter((c) => c.type === 'reviews.file_too_large');
    expect(big.map((c) => [c.context?.level, c.context?.bytes])).toEqual([['warning', 9000000]]);
    expect(JSON.stringify(big[0])).not.toMatch(new RegExp(`${ws}|${readyId}|\\.pdf`));
  });
});

describe('reviewDisposition: the file name in the answer', () => {
  it('gives a plain ASCII name and, for any other character, RFC 5987\'s filename*; quotes and backslashes never break out', () => {
    expect(reviewDisposition('attachment', 'café.example-review.pdf'))
      .toBe(`attachment; filename="caf_.example-review.pdf"; filename*=UTF-8''caf%C3%A9.example-review.pdf`);
    expect(reviewDisposition('inline', 'a"b\\c.pdf')).toBe(`inline; filename="a_b_c.pdf"; filename*=UTF-8''a%22b%5Cc.pdf`);
  });
});
