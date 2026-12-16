import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetSignalThrottleForTesting,
  setCaptureSinkForTesting,
  type CapturedError,
} from '../../../packages/db/src/server-errors';
import type { PgDriver } from '../../../packages/db/src/driver';

/**
 * The spine, PR3, on the tool-call path: a tool that throws is answered as an
 * internal error and was only console.error'd; a 25k-token ceiling refusal was
 * not recorded anywhere. Both now reach platform_errors. The catalogue is
 * stubbed with two tools that do exactly that — the size and throw logic are
 * the real ones in dispatch.ts and response-budget.ts.
 */

const BIG = { rows: Array.from({ length: 4000 }, (_, i) => `row number ${i} with some padding text`) };

vi.mock('../lib/catalogue', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/catalogue')>();
  const base = { scopes: [], class: 'read', inputSchema: { type: 'object', properties: {} } };
  const tools = [
    { ...base, name: 'cvl_boom', run: async () => { throw new Error('relation "x" does not exist'); } },
    { ...base, name: 'cvl_huge', run: async () => BIG },
    { ...base, name: 'cvl_fine', run: async () => ({ ok: true }) },
  ];
  return { ...real, findTool: (name: string) => tools.find((t) => t.name === name), visibleTools: () => tools };
});

const { dispatch } = await import('../lib/dispatch');

const db: PgDriver = {
  query: async () => [] as never[],
  exec: async () => {},
  transaction: async (fn) => fn(db),
  close: async () => {},
};

const call = (name: string) =>
  dispatch({
    method: 'tools/call',
    params: { name, arguments: {} },
    id: 1,
    resolved: { workspaceId: '00000000-0000-4000-8000-000000000001', scopes: [] } as never,
    db,
    scopedWorkspaceId: null,
    audit: async () => {},
    protocolHeader: null,
  });

const captured: CapturedError[] = [];
beforeEach(() => {
  captured.length = 0;
  resetSignalThrottleForTesting();
  setCaptureSinkForTesting((r) => captured.push(r));
});
afterEach(() => {
  setCaptureSinkForTesting(null);
  resetSignalThrottleForTesting();
});

describe('tool-call failures reach platform_errors', () => {
  it('a tool that throws is captured with its stack and the tool name', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await call('cvl_boom');
      expect(((await res.json()) as { error?: { message: string } }).error?.message).toMatch(/fault on our side/);
    } finally {
      log.mockRestore();
    }
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ service: 'mcp', kind: 'handled', context: { signal: 'mcp.tool_threw', tool: 'cvl_boom' } });
    expect(captured[0]!.frames.length).toBeGreaterThan(0);
  });

  it('a ceiling refusal is a handled warning naming the tool, never the payload', async () => {
    const res = await call('cvl_huge');
    const body = (await res.json()) as { result: { isError?: boolean } };
    expect(body.result.isError).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      service: 'mcp',
      type: 'mcp.response_ceiling_refused',
      context: { signal: 'mcp.response_ceiling_refused', level: 'warning', tool: 'cvl_huge', count: 1 },
    });
    expect(JSON.stringify(captured[0])).not.toContain('row number');
  });

  it('an answer that fits captures nothing', async () => {
    await call('cvl_fine');
    await new Promise((r) => setTimeout(r, 0));
    expect(captured).toEqual([]);
  });
});
