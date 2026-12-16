import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver';
import { createWorkspace } from '../../../packages/db/src/seed';
import { syncTodos } from '../../../packages/db/src/todos';
import { todoDetail } from '../../../packages/db/src/todos-read';
import { ToolFailure, type ToolContext } from '../lib/registry';
import { todoMarkTool } from '../lib/tools/todos';

/**
 * CVL-480 item 4: one to-do module. A mark that a check overtakes between the door's own read and the module's write
 * reaches the agent as the module's refusal (mark_not_offered, with what the to-do offers now) — the same words as the
 * dashboard's 409 — and the check's state stands.
 */
let db: PgDriver;
beforeAll(async () => { db = await openDriver({ memory: true }); });
afterAll(async () => { await db.close(); });

/** A driver on which the nightly check sets `status` just before the mark's first write. */
function racing(id: string, status: string): PgDriver {
  let raced = false;
  return new Proxy(db, { get(t, k) {
    if (k === 'query') return async (sql: string, params?: unknown[]) => {
      if (!raced && /^\s*update todos set status/.test(sql)) { raced = true; await db.exec(`update todos set status = $2 where id = $1`, [id, status]); }
      return db.query(sql, params as never);
    };
    const v = (t as never)[k]; return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
  } }) as PgDriver;
}

describe('cvl_todo_mark when a check lands mid-mark', () => {
  it('answers mark_not_offered with what the to-do offers now, and leaves the check\'s state', async () => {
    const ws = ((await createWorkspace(db, 'mcp-race.example')) as { workspace_id: string }).workspace_id;
    await syncTodos(db, ws, 'errors', [{ problemKey: 'error:mcp-race', area: 'errors', tag: 'fix', title: 't', ref: 'error:mcp-race', rank: 1 }]);
    const [{ id }] = await db.query<{ id: string }>(`select id from todos where workspace_id = $1`, [ws]) as [{ id: string }];
    const ctx = { db: racing(id, 'confirmed_fixed'), workspaceId: ws } as unknown as ToolContext;
    const out = await todoMarkTool.run(ctx, { todo_id: id, mark: 'later', dry_run: false }).then(() => null, (e: unknown) => e);
    expect(out).toBeInstanceOf(ToolFailure);
    expect((out as ToolFailure).detail).toMatchObject({ code: 'mark_not_offered', status: 'confirmed_fixed', allowed: [] });
    expect((await todoDetail(db, ws, id))!.status).toBe('confirmed_fixed');
  });
});

// Review of #1616: a to-do that keeps changing under every write is the agent's plain refusal (mark_contended, try
// again), never INTERNAL_ERROR ("a fault on our side") and never "not offered".
describe('cvl_todo_mark when the to-do keeps changing', () => {
  it('answers mark_contended and leaves the to-do as it was', async () => {
    const ws = ((await createWorkspace(db, 'mcp-contended.example')) as { workspace_id: string }).workspace_id;
    await syncTodos(db, ws, 'errors', [{ problemKey: 'error:mcp-contended', area: 'errors', tag: 'fix', title: 't', ref: 'error:mcp-contended', rank: 1 }]);
    const [{ id }] = await db.query<{ id: string }>(`select id from todos where workspace_id = $1`, [ws]) as [{ id: string }];
    await db.exec(`create or replace function test_todo_skip() returns trigger language plpgsql as $$ begin return null; end $$`);
    await db.exec(`create trigger test_todo_skip before update on todos for each row execute function test_todo_skip()`);
    try {
      const out = await todoMarkTool.run({ db, workspaceId: ws } as unknown as ToolContext, { todo_id: id, mark: 'later', dry_run: false }).then(() => null, (e: unknown) => e);
      expect(out).toBeInstanceOf(ToolFailure);
      expect((out as ToolFailure).detail).toMatchObject({ code: 'mark_contended' });
      expect((out as ToolFailure).message).toMatch(/did not save/i);
      expect((await todoDetail(db, ws, id))!.status).toBe('to_do');
    } finally {
      await db.exec(`drop trigger if exists test_todo_skip on todos`);
      await db.exec(`drop function if exists test_todo_skip()`);
    }
  });
});
