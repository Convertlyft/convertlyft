import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * ASK IS SWITCHED OFF AT THE API AND MCP DOORS TOO (owner decision, 2026-09-28).
 *
 * The connector stays — every read tool is still there, free — but `cvl_ask`,
 * which is our model answering inside the caller's own assistant, goes with
 * Ask: unlisted AND uncallable, because a tool that leaves `tools/list` but
 * still answers `tools/call` is one a stale client keeps calling forever. Its
 * REST twin `/api/ask` refuses, and the published manifest stops advertising
 * either. `CVL_ASK_ENABLED=1` brings all three back.
 *
 * `TOOLS` itself keeps `cvl_ask` in its published position (registry-drift
 * pins the order); the switch decides what is VISIBLE, which is where this
 * catalogue already decides visibility.
 */

async function fresh<T>(spec: string, ask: boolean): Promise<T> {
  vi.resetModules();
  vi.stubEnv('CVL_ASK_ENABLED', ask ? '1' : '');
  return (await import(spec)) as T;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

type Catalogue = typeof import('../lib/catalogue');
type Archived = typeof import('../../../.archive/web/lib/mcp/registry');
const names = (tools: readonly { name: string }[]) => tools.map((t) => t.name);

describe('the MCP catalogue', () => {
  it('neither lists nor answers cvl_ask while Ask is off', async () => {
    const c = await fresh<Catalogue>('../lib/catalogue', false);
    expect(names(c.visibleTools(null))).not.toContain('cvl_ask');
    expect(names(c.visibleTools('d5d4b31d-62b4-46de-8e7e-85538ab2a53d'))).not.toContain('cvl_ask');
    expect(c.findTool('cvl_ask', null)).toBeUndefined();
    // Every read is still there: this hides one tool, not the connector.
    expect(names(c.visibleTools(null))).toContain('cvl_kpi');
    expect(c.visibleTools(null)).toHaveLength(c.TOOLS.length - 1);
  });

  it('and this server’s own manifest does not advertise it', async () => {
    const { capabilities } = await fresh<typeof import('../lib/capabilities')>('../lib/capabilities', false);
    const tools = (capabilities('https://x') as unknown as { tools: Array<{ name: string }> }).tools;
    expect(names(tools)).not.toContain('cvl_ask');
    expect(names(tools)).toContain('cvl_kpi');
  });

  it('lists and answers it again when Ask is on', async () => {
    const c = await fresh<Catalogue>('../lib/catalogue', true);
    expect(names(c.visibleTools(null))).toContain('cvl_ask');
    expect(c.findTool('cvl_ask', null)?.name).toBe('cvl_ask');
  });
});

describe('the MCP door production serves (the archived transport and its bridge)', () => {
  // Through the route, the way production loads it: the registry and the
  // bridge import each other, and entering the cycle at the registry trips a
  // temporal-dead-zone error that no real request can reach.
  const archived = async (ask: boolean): Promise<Archived> => {
    await fresh('../../../.archive/web/app/api/mcp/route', ask);
    return import('../../../.archive/web/lib/mcp/registry');
  };

  it('publishes no cvl_ask while Ask is off, and cannot find it by name', async () => {
    const r = await archived(false);
    expect(names(r.publishedTools())).not.toContain('cvl_ask');
    expect(r.findTool('cvl_ask', null)).toBeUndefined();
    expect(names(r.publishedTools())).toContain('cvl_dead_clicks');
  });

  it('publishes it again when Ask is on', async () => {
    const r = await archived(true);
    expect(names(r.publishedTools())).toContain('cvl_ask');
  });
});

describe('REST /api/ask', () => {
  const post = () =>
    new Request('https://convertlyft.example/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer cvl_pat_nothing' },
      body: JSON.stringify({ question: 'How many sessions?' }),
    });

  it('refuses with ask_off while Ask is off, before any credential is looked up', async () => {
    const { POST } = await fresh<{ POST: (r: Request) => Promise<Response> }>(
      '../../../.archive/web/app/api/ask/route',
      false,
    );
    const res = await POST(post());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'ask_off' });
  });
});

describe('the published manifest', () => {
  const input = { tools: [], mcpSpecRevision: 'x', mcpEndpoint: 'https://x/mcp', scopes: [], changelog: [] };
  type Dist = typeof import('../../../.archive/web/lib/distribution');
  const writePaths = (m: Record<string, unknown>) =>
    ((m.writes as { endpoints: Array<{ path: string }> }).endpoints ?? []).map((e) => e.path);

  it('advertises no /api/ask while Ask is off', async () => {
    const d = await fresh<Dist>('../../../.archive/web/lib/distribution', false);
    const paths = writePaths(d.capabilityManifest(input));
    expect(paths).not.toContain('/api/ask');
    expect(paths.length).toBeGreaterThan(0);
  });

  it('advertises it again when Ask is on', async () => {
    const d = await fresh<Dist>('../../../.archive/web/lib/distribution', true);
    expect(writePaths(d.capabilityManifest(input))).toContain('/api/ask');
  });
});
