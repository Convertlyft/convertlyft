/**
 * CVL-770 speed cut #3 (owner, 3 Nov: "it's a bit slow"): a round whose calls are all plain reads starts them together;
 * their answers still settle in call order (citation ids, refs, untrusted marks and the tool messages), whatever order
 * they arrive in. A round with a write keeps one call at a time: a write's checks read what the calls before it
 * brought in (SEC-02's untrusted history, the press freshness).
 */
import { describe, expect, it } from 'vitest';
import type { ToolDoor, ToolDoorResult } from '../../../packages/db/src/ask-tool-door.ts';
import { loopStep, startState, type LoopAuthority, type LoopState } from '../lib/ask-loop.ts';
import type { AskChat, ChatReply, ChatToolCall } from '../lib/ask-chat.ts';
import { runCalls } from '../lib/ask-loop-call.ts';
import type { McpTool } from '../../mcp-server/lib/registry.ts';

const WS = '11111111-1111-4111-8111-111111111111';
const TURN = '22222222-2222-4222-8222-222222222222';
const OWNER: LoopAuthority = { memberId: '33333333-3333-4333-8333-333333333333', membership: { role: 'owner', rights: [] } };
const KPI: ToolDoorResult = { ok: true, payload: { evidence: 'measured', window: { from: '2026-10-01', to: '2026-10-30' },
  kpis: { visitors: { state: 'ok', value: 410, display: '410' } } } };
const ISSUES: ToolDoorResult = { ok: true, payload: { count: 1, evidence: 'measured', issues: [{ title: 'TypeError on checkout', culprit: '/checkout', event_count: 37 }] } };

let seq = 0;
const call = (name: string, args: Record<string, unknown> = {}): ChatToolCall =>
  ({ id: `call_${++seq}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const reply = (toolCalls: ChatToolCall[]): ChatReply =>
  ({ text: '', toolCalls, finishReason: 'tool_calls', model: 'openai/gpt-6.1-terra', costUsd: 0.001, inputTokens: 900, outputTokens: 80, cachedInputTokens: 600 });

/** A door whose answers take `ms` each, recording how many calls were in flight at once and the order they finished. */
function timedDoor(answers: Record<string, { result: ToolDoorResult; ms: number }>) {
  const log = { inFlight: 0, most: 0, finished: [] as string[] };
  const door: ToolDoor = {
    async call(tool) {
      log.inFlight += 1;
      log.most = Math.max(log.most, log.inFlight);
      const a = answers[tool];
      await new Promise((r) => setTimeout(r, a?.ms ?? 0));
      log.inFlight -= 1;
      log.finished.push(tool);
      return a?.result ?? { ok: false, refusal: `${tool} is not a tool this door can run` };
    },
  };
  return { door, log };
}

/**
 * CVL-1041: a door whose answers the TEST releases, in the order it chooses, so which answer arrives first never rests
 * on two timers. A timed door raced on a busy box (28 Nov gate: a 40 ms timer against a 0 ms one, lost under CPU load).
 * `stallMs` holds the event loop at the start of that tool's call, as a loaded box would: order must not move with it.
 */
function gatedDoor(answers: Record<string, ToolDoorResult>, stall: { tool?: string; ms?: number } = {}) {
  const log = { inFlight: 0, most: 0, finished: [] as string[] };
  const gates = new Map<string, () => void>();
  const door: ToolDoor = {
    async call(tool) {
      if (tool === stall.tool) { const t = Date.now(); while (Date.now() - t < (stall.ms ?? 0)) { /* a loaded box */ } }
      log.inFlight += 1;
      log.most = Math.max(log.most, log.inFlight);
      await new Promise<void>((r) => gates.set(tool, r));
      log.inFlight -= 1;
      log.finished.push(tool);
      return answers[tool] ?? { ok: false, refusal: `${tool} is not a tool this door can run` };
    },
  };
  /** Every pending task and timer run: what the code does next without the door answering. */
  const settle = () => new Promise<void>((r) => setTimeout(r, 0)).then(() => new Promise<void>((r) => setImmediate(r)));
  /** Answer `tool`, and let its answer land before the next is released. */
  const release = async (tool: string) => { gates.get(tool)!(); await settle(); };
  return { door, log, gates, settle, release };
}

/** One reading step: the model asks for `calls` at once. */
async function round(calls: ChatToolCall[], door: ToolDoor, question = 'How are visitors doing, and what is breaking?') {
  const chat = (async () => reply(calls)) as unknown as AskChat;
  const state = startState({ question, page: 'home' });
  const done = await loopStep(state, { step_no: 1, turn_id: TURN, workspace_id: WS }, { chat, door, today: '2026-10-31', authority: OWNER });
  return { result: done.result, next: (done.result.next?.input ?? null) as LoopState | null };
}

describe('a round of plain reads runs its calls together, and settles them in call order', () => {
  it('both reads are in flight at once', async () => {
    const g = gatedDoor({ cvl_kpi: KPI, cvl_issues_list: ISSUES });
    const done = round([call('cvl_kpi'), call('cvl_issues_list')], g.door);
    await g.settle();
    // Neither has answered, and both were sent: one at a time, the second would not have left yet.
    expect([...g.gates.keys()]).toEqual(['cvl_kpi', 'cvl_issues_list']);
    expect(g.log.inFlight).toBe(2);
    await g.release('cvl_kpi');
    await g.release('cvl_issues_list');
    await done;
    expect(g.log.most).toBe(2);
  });

  it('the second answer arriving first changes nothing: trail, tool messages and citation ids keep call order', async () => {
    // CVL-1041: the second call starts 60 ms late (a loaded box), and the test answers it first, whatever the clock.
    const g = gatedDoor({ cvl_kpi: KPI, cvl_issues_list: ISSUES }, { tool: 'cvl_issues_list', ms: 60 });
    const [kpi, issues] = [call('cvl_kpi'), call('cvl_issues_list')];
    const done = round([kpi, issues], g.door);
    await g.settle();
    await g.release('cvl_issues_list');
    await g.release('cvl_kpi');
    const { result, next } = await done;
    expect(g.log.finished).toEqual(['cvl_issues_list', 'cvl_kpi']);
    expect(((result.output as { tool_calls: Array<{ tool: string; call: number }> }).tool_calls).map((t) => [t.call, t.tool]))
      .toEqual([[1, 'cvl_kpi'], [2, 'cvl_issues_list']]);
    const toolMessages = (next!.messages as Array<{ role: string; tool_call_id?: string }>).filter((m) => m.role === 'tool');
    expect(toolMessages.map((m) => m.tool_call_id)).toEqual([kpi.id, issues.id]);
    const cited = (prefix: string) => JSON.stringify(Object.entries(next!.citations).filter(([k]) => k.startsWith(prefix)));
    expect(cited('c1.')).toContain('410');
    expect(cited('c1.')).not.toContain('37');
    expect(cited('c2.')).toContain('37');
  });
});

describe('a round with a write keeps one call at a time', () => {
  it('the write waits for the read before it', async () => {
    // No stranger text in the read, so the write may run after it (the next test is the other case).
    const NO_ISSUES: ToolDoorResult = { ok: true, payload: { count: 0, evidence: 'measured', issues: [] } };
    const { door, log } = timedDoor({ cvl_issues_list: { result: NO_ISSUES, ms: 20 }, cvl_create_funnel: { result: { ok: true, payload: { ok: true } }, ms: 20 } });
    const { result } = await round([call('cvl_issues_list'), call('cvl_create_funnel', { name: 'F', steps: [] })], door, 'Create a funnel for checkout');
    // The write reached the door: a round where it was refused before the door would prove nothing about the order.
    expect(((result.output as { tool_calls: Array<{ tool: string; ok: boolean }> }).tool_calls).map((t) => [t.tool, t.ok]))
      .toEqual([['cvl_issues_list', true], ['cvl_create_funnel', true]]);
    expect(log.finished).toEqual(['cvl_issues_list', 'cvl_create_funnel']);
    expect(log.most).toBe(1);
  });

  // SEC-02: an error title is text a stranger wrote. Read first in the round, it refuses the write that follows, as it
  // did one call at a time; a write never starts beside the read whose text decides it.
  it('a read of stranger text before the write in the same round still refuses the write', async () => {
    const { door, log } = timedDoor({ cvl_issues_list: { result: ISSUES, ms: 20 }, cvl_create_funnel: { result: { ok: true, payload: { ok: true } }, ms: 0 } });
    const { result } = await round([call('cvl_issues_list'), call('cvl_create_funnel', { name: 'F', steps: [] })], door, 'Create a funnel for checkout');
    expect(((result.output as { tool_calls: Array<{ tool: string; ok: boolean }> }).tool_calls).map((t) => [t.tool, t.ok]))
      .toEqual([['cvl_issues_list', true], ['cvl_create_funnel', false]]);
    expect(log.finished).toEqual(['cvl_issues_list']);
  });
});

// No tool in Ask's catalogue fetches or searches today; a read that does (cvl_public_seo_scan fetches a URL, checked
// against the trail the calls before it filled) must still go one at a time if it is ever offered.
describe('a read that fetches keeps one call at a time', () => {
  it('cvl_public_seo_scan beside cvl_kpi: never in flight together', async () => {
    const { door, log } = timedDoor({ cvl_kpi: { result: KPI, ms: 20 }, cvl_public_seo_scan: { result: { ok: true, payload: { score: 80 } }, ms: 20 } });
    const catalogue = new Map<string, McpTool>([['cvl_kpi', { class: 'read' } as McpTool], ['cvl_public_seo_scan', { class: 'read' } as McpTool]]);
    const state = startState({ question: 'Scan our page', page: 'home' });
    const ctx = { workspaceId: WS, memberId: OWNER.memberId, turnId: TURN, stepNo: 1 };
    await runCalls(state, [call('cvl_kpi'), call('cvl_public_seo_scan', { url: 'https://example.com/' })], catalogue, ctx,
      { door, authority: OWNER, offered: new Set(['cvl_kpi', 'cvl_public_seo_scan']) }, []);
    expect(log.finished).toEqual(['cvl_kpi', 'cvl_public_seo_scan']);
    expect(log.most).toBe(1);
  });
});

// Review of #2315 (Ask Builder, LOW): a settle that throws mid-round must not leave a call still waiting on the shared
// mint. The step's exit revokes its credential; a mint landing after that would leave a live token, and its call would
// still go out. So the round waits for every call it sent before it gives up.
describe('a round that fails while settling waits for every call it sent', () => {
  it('the second read has finished before the round rejects', async () => {
    const odd: ToolDoorResult = { ok: true, payload: { get kpis(): never { throw new Error('an odd payload'); } } };
    const { door, log } = timedDoor({ cvl_kpi: { result: odd, ms: 0 }, cvl_issues_list: { result: ISSUES, ms: 30 } });
    const state = startState({ question: 'How are visitors doing?', page: 'home' });
    const ctx = { workspaceId: WS, memberId: OWNER.memberId, turnId: TURN, stepNo: 1 };
    const catalogue = new Map<string, McpTool>([['cvl_kpi', { class: 'read' } as McpTool], ['cvl_issues_list', { class: 'read' } as McpTool]]);
    await expect(runCalls(state, [call('cvl_kpi'), call('cvl_issues_list')], catalogue, ctx,
      { door, authority: OWNER, offered: new Set(['cvl_kpi', 'cvl_issues_list']) }, [])).rejects.toThrow('an odd payload');
    expect(log.finished).toEqual(['cvl_kpi', 'cvl_issues_list']);
  });
});

