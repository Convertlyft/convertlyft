import { vi, afterAll, beforeAll, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import { experimentResultsTool, exploreTool, pageElementsTool } from '../lib/ask-explore.ts';
import { askWriteTools } from '../lib/ask-actions.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../lib/connections-store.ts';
import { ASK_TOOL_NAMES, askToolCatalogue, buildCitations, runAskTools, TOOL_WORDS, type AskStep } from '../lib/ask-tools.ts';
import { localAskTools } from '../lib/ask-local.ts';
import type { McpTool } from '../../mcp-server/lib/registry.ts';

/**
 * A CONNECT-SERVER-LOCAL TOOL, as slice B1 will register `cvl_github_access`
 * in `lib/ask-local.ts` (D6). Until it lands, this fixture is the only thing
 * that resolves the name — explicitly, so the drift assertion on the MCP
 * catalogue names stays exact rather than being loosened to tolerate it.
 */
const githubStub = {
  name: 'cvl_github_access',
  title: 'GitHub access',
  description: 'stub',
  class: 'read',
  scopes: [],
  async run() {
    return { evidence: 'indexed', installed: false, can_push: false };
  },
} as unknown as McpTool;

/**
 * ASK RUNS THE TOOLS THE MCP DOOR ALREADY HAS. It does not write new analysts.
 *
 * Two properties are tested here and they are the whole reason this file
 * exists as a thin allowlist rather than as a second set of readers:
 *
 *   1. THE ALLOWLIST IS READ-ONLY. `cvl_remember` is a WRITE, and its findings
 *      need a `receipt_id` that only the MCP transport can mint — so it cannot
 *      work from here and must not be offered. `cvl_whoami` and
 *      `cvl_workspaces_list` answer questions about a credential and a URL that
 *      Ask already knows.
 *   2. EVERY FIGURE ASK SHOWS IS TRACEABLE. `buildCitations` turns tool results
 *      into typed citations, and the test that matters is the mechanical one:
 *      every digit in a rendered citation value appears in the payload the tool
 *      returned. Nothing is computed on the way through.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('ask tools', 'https://shop.example')).workspace_id;
});

afterAll(async () => {
  await db.close();
});

describe('the allowlist', () => {
  it('offers the reads plus exactly one narrow write — the memory', () => {
    // AMENDED 2026-08-25, owner's instruction: the agent keeps a memory, so
    // cvl_remember joined as the ONE write this seat holds. Findings stay
    // barred (see the guard test below); everything else here is unchanged.
    expect(ASK_TOOL_NAMES).toContain('cvl_remember');
    expect(ASK_TOOL_NAMES).not.toContain('cvl_whoami');
    expect(ASK_TOOL_NAMES).not.toContain('cvl_workspaces_list');
    expect(ASK_TOOL_NAMES).toContain('cvl_kpi');
    expect(ASK_TOOL_NAMES).toContain('cvl_issues_list');
  });

  it('resolves every name against the real catalogue ∪ the local tools — a typo would silently offer nothing', () => {
    // The MCP catalogue alone resolves every name but the LOCAL ones; the local
    // half resolves those. Neither half is allowed to drift.
    //
    // The local half grew on 2026-08-31: it was the GitHub check alone, and it
    // now also holds the verbs (`ask-actions.ts`), which are deliberately not in
    // the shared registry — a spec with `surfaces: []` cannot be listed on MCP
    // or mirrored on REST, so a personal access token cannot reach a write.
    const local = [githubStub, exploreTool(), experimentResultsTool(), pageElementsTool(), ...askWriteTools()];
    const localNames = local.map((t) => t.name);
    const resolved = askToolCatalogue(local).map((t) => t.name);
    expect(resolved.sort()).toEqual([...ASK_TOOL_NAMES].sort());
    const fromMcp = askToolCatalogue().map((t) => t.name);
    expect(fromMcp.sort()).toEqual([...ASK_TOOL_NAMES].filter((n) => !localNames.includes(n)).sort());
  });

  it('names the GitHub access check, which lives in this service rather than the MCP catalogue', () => {
    expect(ASK_TOOL_NAMES).toContain('cvl_github_access');
    // The real tool, from ask-local: the name resolves through `local`, and
    // the catalogue is whole.
    const local = localAskTools({}, fetch);
    expect(local.map((t) => t.name)).toContain('cvl_github_access');
    // EVERY name on the allowlist resolves against catalogue ∪ local, which is
    // the property this pin exists for — a typo would silently offer nothing.
    // The local half now holds the verbs as well as the GitHub check.
    expect(askToolCatalogue(local).map((t) => t.name).sort()).toEqual([...ASK_TOOL_NAMES].sort());
  });

  it('declares exactly one write scope in the allowlist — the memory, nothing else', () => {
    const scopes = askToolCatalogue([githubStub]).flatMap((t) => [...t.scopes]);
    expect(scopes.filter((s) => s.endsWith(':write'))).toEqual(['memory:write']);
  });
});

describe('running them', () => {
  it('answers a request for a real tool and names the ones it will not run', async () => {
    const out = await runAskTools(driver, ws, [
      { name: 'cvl_install_verify', args: {} },
      { name: 'cvl_time_travel', args: {} },
    ]);
    const install = out.find((o) => o.name === 'cvl_install_verify');
    expect(install?.ok).toBe(true);
    const refused = out.find((o) => o.name === 'cvl_time_travel');
    expect(refused?.ok).toBe(false);
    expect(refused?.refusal).toMatch(/not (one of|a tool)/i);
  });

  /**
   * [removed when published: a note that named a real site or a private business detail]
   *
   * `withinBudget` is the MCP door's own size gate. Calling `tool.run()` direct
   * would otherwise drop it, and one busy workspace's sessions summary would go
   * into a narration prompt unbounded, at real cost. An over-budget result is a
   * refusal here for the same reason it is there: a truncated answer reads
   * exactly like a complete one.
   */
  it('applies the response budget to every result', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_install_verify', args: {} }], {
      ceiling: 1,
    });
    expect(out[0]?.ok).toBe(false);
    expect(out[0]?.refusal).toContain('ceiling');
  });

  it('turns a tool failure into a refusal rather than throwing', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_issue_detail', args: {} }]);
    expect(out[0]?.ok).toBe(false);
    expect(out[0]?.refusal).toMatch(/fingerprint/);
  });

  /**
   * THE STEPS ARE REAL (D4). One `running` frame before each reading and one
   * `done` or `failed` after it, in the order the loop ran them, labelled in
   * the words the status line uses. A refusal of any kind — unknown tool, a
   * tool that threw, a result over budget — is `failed`.
   */
  it('reports each reading as it runs, in order, and a refusal as failed', async () => {
    const steps: AskStep[] = [];
    await runAskTools(
      driver,
      ws,
      [
        { name: 'cvl_install_verify', args: {} },
        { name: 'cvl_time_travel', args: {} },
        { name: 'cvl_issue_detail', args: {} },
      ],
      { onStep: (s) => steps.push(s) },
    );
    expect(steps.map((s) => `${s.id}:${s.state}`)).toEqual([
      'cvl_install_verify:running',
      'cvl_install_verify:done',
      'cvl_time_travel:running',
      'cvl_time_travel:failed',
      'cvl_issue_detail:running',
      'cvl_issue_detail:failed',
    ]);
    expect(steps[0]?.label).toBe('whether the tag is sending');
    expect(steps[0]?.ms).toBeUndefined();
    expect(typeof steps[1]?.ms).toBe('number');
    // No word for a name off the menu: the name itself is the label.
    expect(steps[2]?.label).toBe('cvl_time_travel');
  });

  /**
   * AND IT ARRIVES BEFORE THE READING, not with it.
   *
   * The test above proves the ORDER of the frames; it cannot tell a `running`
   * sent ahead of the query from a pair emitted together once the query came
   * back. The difference is the whole point of the frame: a reading that takes
   * three seconds has to have its name on screen for those three seconds. So
   * this one reads the step list from INSIDE the tool, at the moment it is
   * being run.
   */
  it('has already named the reading by the time the reading starts', async () => {
    const steps: AskStep[] = [];
    let seen: string[] = [];
    const slow = {
      ...githubStub,
      async run() {
        seen = steps.map((s) => `${s.id}:${s.state}`);
        return { evidence: 'indexed', installed: false, can_push: false };
      },
    } as unknown as McpTool;
    await runAskTools(driver, ws, [{ name: 'cvl_github_access', args: {} }], {
      local: [slow],
      onStep: (s) => steps.push(s),
    });
    expect(seen).toEqual(['cvl_github_access:running']);
    // In the owner's words, not the tool's id — the same word the status line
    // painted while it ran.
    expect(steps[0]?.label).toBe(TOOL_WORDS.cvl_github_access);
    expect(steps[0]?.label).toBe('whether GitHub can take a push');
  });

  it('runs a local tool handed in through opts.local, ahead of the catalogue', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_github_access', args: {} }], { local: [githubStub] });
    expect(out[0]?.ok).toBe(true);
    // `withinBudget` stamps tokens_used on every payload on the way through.
    expect(out[0]?.payload).toMatchObject({ evidence: 'indexed', installed: false, can_push: false });
    // Without it the name is refused like any other absent reading.
    const absent = await runAskTools(driver, ws, [{ name: 'cvl_github_access', args: {} }]);
    expect(absent[0]?.ok).toBe(false);
  });
});

describe('citations', () => {
  // CVL-649 S5.3: cvl_sessions_summary, one shape on every door (install_verify's readers read production's answer,
  // which this in-process Chat's twin does not give until CVL-737).
  it('renders a figure only when the payload carried it, and traces it back', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_sessions_summary', args: {} }]);
    const { citations } = buildCitations(out);
    const ids = Object.keys(citations);
    expect(ids).toContain('sessions.total');
    const one = citations['sessions.total'];
    expect(one?.tool).toBe('cvl_sessions_summary');
    expect(one?.evidence).toBe('measured');
    // Nothing was computed on the way through: a fresh workspace has no events
    // and the citation says zero because the query said zero.
    expect(one?.value).toBe('0');
  });

  it('carries no citation at all for a tool that refused', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_issue_detail', args: {} }]);
    expect(Object.keys(buildCitations(out).citations)).toEqual([]);
  });

  it('gives the model a list it can read without the figures being computable', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_sessions_summary', args: {} }]);
    const { brief } = buildCitations(out);
    // The brief names every id, so a model can only refer to what exists.
    expect(brief).toContain('sessions.total');
    expect(brief).toContain('cvl_sessions_summary');
  });
});

/**
 * UNITS — the failure that reaches an owner as a wrong number.
 *
 * `cvl_kpi` published `crash_free_rate_pct` on a 0-100 scale (since CVL-649 its public
 * figure is a fraction too). `cvl_sessions_summary`
 * publishes `crash_free_rate` as a FRACTION, and it was projected straight into a
 * citation whose unit is `percent`. A site that is 98% crash-free cited as "0.98%",
 * inside an LLM-narrated answer, where it is least likely to be questioned.
 *
 * THE INVARIANT CHOSEN, and why it is this one:
 *
 *   "every percent citation is on a 0-100 scale — a rate that is ALL OF IT reads
 *    100, never 1."
 *
 * The alternative considered was "a percent citation must be > 1 whenever its
 * companion count is non-zero". That one does NOT hold on real payloads: one
 * purchase in three hundred sessions is a true conversion rate of 0.33%, and a
 * guard that called it a bug would have to be suppressed the first time a real
 * low-converting site was read. The 100% boundary has no such case — no honest
 * percent citation reads 1 when it means everything — and it is exactly the
 * shape a fraction-scale slip takes.
 */
describe('citation units', () => {
  const WINDOW = { from: '2026-08-01', to: '2026-08-25' };

  it('cites crash-free on the same scale from cvl_sessions_summary as from cvl_kpi', () => {
    // ONE site, 500 sessions, 10 of them errored. Both readers describe it.
    const { citations } = buildCitations([
      {
        name: 'cvl_kpi',
        ok: true,
        payload: {
          evidence: 'measured',
          window: WINDOW,
          kpis: { sessions: { state: 'ok', value: 500, display: '500' }, health: { tile: 'crash_free', crash_free_rate: { state: 'ok', value: 0.98, display: '98.0%' } } },
        },
      },
      {
        name: 'cvl_sessions_summary',
        ok: true,
        payload: {
          evidence: 'measured',
          window: 'all time',
          sessions: 500,
          crashed: 10,
          crash_free_rate: 0.98,
        },
      },
    ]);
    expect(citations['kpi.crash_free_rate']?.value).toBe('98');
    expect(citations['sessions.crash_free_rate']?.value).toBe('98');
    expect(citations['sessions.crash_free_rate']?.unit).toBe('percent');
  });

  it('never emits a percent citation on a 0-1 scale, from any tool in the catalogue', () => {
    // Every field a projection reads, set to "all of it". Superset payload: a
    // projection reads only its own keys, so one object answers for all of them
    // and a percent citation added later with no scaling fails here.
    const ALL_OF_IT: Record<string, unknown> = {
      evidence: 'measured',
      window: WINDOW,
      sessions: 500,
      visitors: 500,
      converted_sessions: 500,
      converted: 500,
      crashed: 0,
      conversion_rate_pct: 100,
      crash_free_rate_pct: 100,
      crash_free_rate: 1,
    };
    const { citations } = buildCitations(
      ASK_TOOL_NAMES.map((name) => ({ name, ok: true, payload: ALL_OF_IT })),
    );
    const percents = Object.values(citations).filter((c) => c.unit === 'percent');
    expect(percents.length).toBeGreaterThan(0);
    expect(percents.filter((c) => c.value !== '100').map((c) => `${c.id} = ${c.value}`)).toEqual([]);
  });
});
