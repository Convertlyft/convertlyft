import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { attachReceipt, type ReceiptTool } from '../lib/receipt';
import type { PgDriver } from '../../../packages/db/src/driver';

/**
 * Backlog 83 (2026-10-10) — receipts from every read, decided by what the tool
 * is (a read with a figure in it), not by a list of tool names; and the
 * receipt holds exactly the narrowed payload the caller was handed.
 */

function recordingDb(): { db: PgDriver; inserts: unknown[][] } {
  const inserts: unknown[][] = [];
  const db = {
    async query(_sql: string, params?: unknown[]) {
      inserts.push(params ?? []);
      return [];
    },
    async exec() {},
    async transaction<T>(fn: (tx: PgDriver) => Promise<T>) {
      return fn(db as unknown as PgDriver);
    },
    async close() {},
  };
  return { db: db as unknown as PgDriver, inserts };
}

const WS = { workspaceId: '00000000-0000-0000-0000-000000000001' };
const read = (over: Partial<ReceiptTool> = {}): ReceiptTool => ({ name: 'cvl_rage_clicks', scopes: ['reports:read'], class: 'read', ...over });

describe('which answers get a receipt', () => {
  it('a read with figures gets one, holding exactly the payload it was handed', async () => {
    const { db, inserts } = recordingDb();
    const payload = { window: { from: '2026-09-10', to: '2026-10-10' }, pages: [{ page: '/', rage_clicks: 4 }] };
    const out = (await attachReceipt(db, read(), WS, { fields: ['pages'] }, payload)) as Record<string, unknown>;
    expect(typeof out.receipt_id).toBe('string');
    expect(inserts).toHaveLength(1);
    // params: id, workspace, scopes, operation, query, figures, ...
    expect(inserts[0]?.[3]).toBe('tools/call cvl_rage_clicks');
    expect(JSON.parse(inserts[0]?.[5] as string)).toEqual(payload);
  });

  it('a tool with no class (the archived door) is a read when it holds no write scope', async () => {
    const { db } = recordingDb();
    const out = (await attachReceipt(db, read({ class: undefined }), WS, {}, { total: 3 })) as Record<string, unknown>;
    expect(out.receipt_id).toBeTruthy();
  });

  it.each([
    ['an answer with no figure in it', read(), { evidence: 'measured', name: 'home' }],
    ['a tool that already wrote its own receipt', read(), { total: 3, receipt_id: 'existing' }],
    ['a tool with no scope, whose receipt nobody could re-open', read({ scopes: [] }), { ok: false, rule: 2 }],
    ['a write', read({ scopes: ['memory:write'], class: 'write' }), { total: 3 }],
    ['a view', read({ class: 'view' }), { total: 3 }],
  ])('%s gets none', async (_label, tool, payload) => {
    const { db, inserts } = recordingDb();
    expect(await attachReceipt(db, tool, WS, {}, payload)).toBe(payload);
    expect(inserts).toHaveLength(0);
  });
});

describe('CVL-399 — an answer over the receipt cap keeps its figures', () => {
  // [removed when published: a note that named a real site or a private business detail]
  // a to-do or the audit said could be checked ("76%", "182", "95" refused, 2026-10-21).
  const todo = (i: number) => ({
    id: `t${i}`, title: `Pages are slow on ${70 + i}% of page views`, rank: 100 - i, first_seen_at: '2026-10-01T00:00:00Z',
    finding: { title: `Pages are slow on ${70 + i}% of page views`, body: 'x'.repeat(1500), evidence: [{ name: 'Poor loads', value: 76 + i }] },
  });
  const payload = { tab: 'to_do', todos: Array.from({ length: 20 }, (_, i) => todo(i)), counts: { to_do: 20, hidden: 2 }, checks_delayed: false };

  it('stores the numbers and the titles, not the prose, and says it is cut', async () => {
    expect(JSON.stringify(payload).length).toBeGreaterThan(20_000);
    const { db, inserts } = recordingDb();
    await attachReceipt(db, read({ name: 'cvl_todos_list', scopes: ['board:read'] }), WS, {}, payload);
    const figures = JSON.parse(inserts[0]?.[5] as string);
    expect(figures.truncated).toBe(true);
    expect(figures.counts).toEqual({ to_do: 20, hidden: 2 });
    expect(figures.todos[6].title).toBe('Pages are slow on 76% of page views');
    expect(figures.todos[6].rank).toBe(94);
    expect(figures.todos[6].finding.evidence[0]).toEqual({ name: 'Poor loads', value: 82 });
    expect(figures.todos[6].finding.body).toBeUndefined();
    expect(figures.todos[6].first_seen_at).toBeUndefined();
    expect(JSON.stringify(figures).length).toBeLessThanOrEqual(20_000);
  });

  it('a page row loses its title with its url, so the site’s words never read as a figure', async () => {
    const rows = { pages: Array.from({ length: 200 }, (_, i) => ({ url: `https://shop.example/p/${i}`, title: `Save 50% on item ${i}`, word_count: 300 + i, h1: 'x'.repeat(80) })) };
    const { db, inserts } = recordingDb();
    await attachReceipt(db, read(), WS, {}, rows);
    expect(JSON.parse(inserts[0]?.[5] as string).pages[3]).toEqual({ word_count: 303 });
  });

  it('an answer still over the cap once cut keeps only its keys, as before', async () => {
    const huge = { rows: Array.from({ length: 3000 }, (_, i) => ({ n: i, title: `row ${i} of many rows` })) };
    const { db, inserts } = recordingDb();
    await attachReceipt(db, read(), WS, {}, huge);
    expect(JSON.parse(inserts[0]?.[5] as string)).toMatchObject({ truncated: true, keys: ['rows'] });
  });
});

describe('the production door and its REST twin attach receipts', () => {
  // The archived door is what mcp.convertlyft.example serves; it used to write a
  // receipt only inside cvl_kpi. Both of its result paths now call the same
  // attachReceipt, after field narrowing and before the size ceiling.
  it.each(['.archive/web/lib/mcp/transport.ts', '.archive/web/lib/tool-route.ts'])('%s', (file) => {
    const src = readFileSync(resolve(__dirname, '../../..', file), 'utf8');
    const narrowed = src.search(/selectFields\((payload|full)/);
    const receipt = src.indexOf('attachReceipt(', narrowed);
    const budget = src.indexOf('withinBudget(tool', narrowed);
    expect(narrowed).toBeGreaterThan(-1);
    expect(receipt).toBeGreaterThan(narrowed);
    expect(budget).toBeGreaterThan(receipt);
  });
});
