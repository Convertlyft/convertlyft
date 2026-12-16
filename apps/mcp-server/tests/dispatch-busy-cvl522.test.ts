import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetSignalThrottleForTesting,
  setCaptureSinkForTesting,
  type CapturedError,
} from '../../../packages/db/src/server-errors';
import type { PgDriver } from '../../../packages/db/src/driver';

/**
 * CVL-522: on this MCP server too, a tool whose read ran past the query cap or found the pool full answered
 * -32603 "a fault on our side" and was captured as an error. Busy is a refusal an agent can act on: isError with
 * code busy, http_status 503 and the seconds to wait, captured as a warning (tool.busy). A real fault is unchanged.
 */
vi.mock('../lib/catalogue', async (importOriginal) => {
  const real = await importOriginal<typeof import('../lib/catalogue')>();
  const base = { scopes: [], class: 'read', inputSchema: { type: 'object', properties: {} } };
  const throwing = (name: string, error: Error) => ({ ...base, name, run: async () => { throw error; } });
  const tools = [
    throwing('cvl_slow', new Error('Query read timeout')),
    throwing('cvl_statement', Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })),
    throwing('cvl_full_pool', new Error('timeout exceeded when trying to connect')),
    throwing('cvl_boom', new Error('relation "x" does not exist')),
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
const call = async (name: string) => (await (await dispatch({
  method: 'tools/call',
  params: { name, arguments: {} },
  id: 1,
  resolved: { workspaceId: '00000000-0000-4000-8000-000000000001', scopes: [] } as never,
  db,
  scopedWorkspaceId: null,
  audit: async () => {},
  protocolHeader: null,
})).json()) as { result?: { isError?: boolean; content?: Array<{ text: string }>; structuredContent?: Record<string, unknown> }; error?: { code: number } };

const captured: CapturedError[] = [];
beforeEach(() => {
  captured.length = 0;
  resetSignalThrottleForTesting();
  setCaptureSinkForTesting((r) => captured.push(r));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  setCaptureSinkForTesting(null);
  resetSignalThrottleForTesting();
  vi.restoreAllMocks();
});

describe('a tool that times out or finds the pool full answers busy (CVL-522)', () => {
  it.each([['cvl_slow', 60], ['cvl_statement', 60], ['cvl_full_pool', 5]] as const)('%s: busy, try again in %i s', async (name, wait) => {
    const { result, error } = await call(name);
    expect(error).toBeUndefined();
    expect(result?.isError).toBe(true);
    expect(result?.structuredContent).toMatchObject({ code: 'busy', http_status: 503, retry_after_seconds: wait });
    expect(result?.content?.[0]?.text).toMatch(new RegExp(`busy.*[Tt]ry again in ${wait} seconds`));
    await new Promise((r) => setTimeout(r, 0));
    const signals = captured.map((c) => (c as unknown as { context?: { signal?: string; level?: string } }).context ?? {});
    expect(signals).toContainEqual(expect.objectContaining({ signal: 'tool.busy', level: 'warning' }));
    expect(signals.some((s) => s.signal === 'mcp.tool_threw')).toBe(false);
  });

  it('a real fault is still an internal error, captured as one', async () => {
    expect((await call('cvl_boom')).error?.code).toBe(-32603);
    await new Promise((r) => setTimeout(r, 0));
    const signals = captured.map((c) => (c as unknown as { context?: { signal?: string } }).context?.signal);
    expect(signals).toContain('mcp.tool_threw');
  });
});
