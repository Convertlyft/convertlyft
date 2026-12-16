/**
 * CVL-647 (Ask gate: spend ceiling; owner-approved 10-31): a turn never spends past $1. Before every model call the loop
 * checks what the turn has spent plus that call's worst case (its max_tokens out and its request's bytes in, at the
 * routed model's pinned price); crossing it ends the turn as `budget`, the part-answer kept. Stop aborts the call that
 * is out, and no further call is made. Scripted model, fake ToolDoor: no network, no database.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
// MEDIUM 2a: a lane routed to a model with no pinned price (vi.mock, so the real lane table stays untouched).
const lane = vi.hoisted(() => ({ unpriced: false }));
vi.mock('../lib/ask-lanes.ts', async (orig) => {
  const real = await orig<typeof import('../lib/ask-lanes.ts')>();
  return { ...real, laneModel: (...a: Parameters<typeof real.laneModel>) => (lane.unpriced ? 'nope/unpriced-model' : real.laneModel(...a)) };
});
import { fakeToolDoor } from '../../../packages/db/src/ask-tool-door.ts';
import { MODEL_USD_PER_TOKEN, callWorstUsd } from '../../../packages/db/src/model-prices.ts';
import { ASK_TURN_CEILING_USD, STOP_POLL_MS, loopStep, startState, type LoopAuthority, type LoopState } from '../lib/ask-loop.ts';
import { openRouterChat, type AskChat, type ChatReply, type ChatRequest, type ChatToolCall } from '../lib/ask-chat.ts';
import { ASK_LANES } from '../lib/ask-lanes.ts';

const WS = '11111111-1111-4111-8111-111111111111';
const TURN = '22222222-2222-4222-8222-222222222222';
const OWNER: LoopAuthority = { memberId: '33333333-3333-4333-8333-333333333333', membership: { role: 'owner', rights: [] } };
const door = () => fakeToolDoor({ cvl_kpi: { ok: true, payload: { visitors: 410, sessions: 520, evidence: 'measured', window: { from: '2026-10-01', to: '2026-10-30' } } } });

let seq = 0;
const kpiCall = (cost: number | null): ChatReply => ({
  text: '', toolCalls: [{ id: `c${++seq}`, type: 'function', function: { name: 'cvl_kpi', arguments: '{}' } } as ChatToolCall],
  finishReason: 'tool_calls', model: 'openai/gpt-6.1-terra', costUsd: cost, inputTokens: 900, outputTokens: 80, cachedInputTokens: 0,
});
function scripted(script: Array<ChatReply | (() => ChatReply)>): AskChat & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = [];
  const chat = (async (req: ChatRequest) => {
    requests.push(req);
    const next = script.shift();
    if (!next) throw new Error('the script ran out');
    return typeof next === 'function' ? next() : next;
  }) as AskChat & { requests: ChatRequest[] };
  chat.requests = requests;
  return chat;
}
async function steps(chat: AskChat, n: number, extra: Partial<Parameters<typeof loopStep>[2]> = {}) {
  let state: LoopState = startState({ question: 'How many visitors did I get this month?' });
  const results = [];
  for (let stepNo = 1; stepNo <= n; stepNo += 1) {
    const done = await loopStep(JSON.parse(JSON.stringify(state)) as LoopState, { step_no: stepNo, turn_id: TURN, workspace_id: WS }, { chat, door: door(), today: '2026-10-31', authority: OWNER, ...extra });
    results.push(done.result);
    if (!done.result.next) break;
    state = done.result.next.input as unknown as LoopState;
  }
  return results;
}
afterEach(() => { vi.useRealTimers(); });

describe('the pinned prices', () => {
  it('every Ask lane model and backup has its price (OpenRouter models list, 2026-11-01)', () => {
    for (const [name, l] of Object.entries(ASK_LANES)) {
      for (const m of [l.model, l.backup]) expect(MODEL_USD_PER_TOKEN[m], `${name}: ${m}`).toBeDefined();
    }
  });

  it('each price is the HIGHEST any default-routable endpoint bills (input = max(prompt, cache write)), per tier (review HIGH 1)', () => {
    // From OpenRouter's /models/<id>/endpoints, read 2026-11-01 07:10Z, opt-in service tiers (flex, priority) left out.
    const M = 1e-6;
    expect(MODEL_USD_PER_TOKEN['openai/gpt-6.1-terra']).toEqual({ prompt: 1.5 * M, completion: 6 * M, tiers: [{ minPromptTokens: 272_000, prompt: 3 * M, completion: 9 * M }] });
    expect(MODEL_USD_PER_TOKEN['anthropic/claude-haiku-5.5']).toEqual({ prompt: 0.1375 * M, completion: 0.55 * M, tiers: [{ minPromptTokens: 100_000, prompt: 0.6875 * M, completion: 2.75 * M }] });
    expect(MODEL_USD_PER_TOKEN['deepseek/deepseek-chat-v3.1']).toEqual({ prompt: 0.65 * M, completion: 1.7 * M });
  });

  it('every price, and every tier\'s, is above 0 and finite: $0 is never free (review MEDIUM 3)', () => {
    for (const [m, p] of Object.entries(MODEL_USD_PER_TOKEN)) {
      for (const t of [p, ...(p.tiers ?? [])]) {
        expect(t.prompt > 0 && Number.isFinite(t.prompt) && t.completion > 0 && Number.isFinite(t.completion), m).toBe(true);
      }
    }
  });

  it('a call\'s worst case: max_tokens out plus its request bytes in, at the tier those bytes could reach (tokens <= bytes)', () => {
    const M = 1e-6;
    expect(callWorstUsd('openai/gpt-6.1-terra', 2000, 4096)).toBeCloseTo(4096 * 6 * M + 2000 * 1.5 * M, 12);
    // A 400 KB haiku request may be 100k+ tokens: priced at that tier, never the headline (the review's $0.142 vs $0.210).
    expect(callWorstUsd('anthropic/claude-haiku-5.5', 400_000, 4096)).toBeCloseTo(4096 * 2.75 * M + 400_000 * 0.6875 * M, 12);
    expect(callWorstUsd('anthropic/claude-haiku-5.5', 99_999, 4096)).toBeCloseTo(4096 * 0.55 * M + 99_999 * 0.1375 * M, 12);
  });

  it('a model with no price, or a price of 0, is NaN, never a guess and never free', () => {
    expect(callWorstUsd('nope/model', 10, 10)).toBeNaN();
    expect(callWorstUsd('free/model', 10, 10, { 'free/model': { prompt: 0, completion: 0 } })).toBeNaN();
    expect(callWorstUsd('half/model', 10, 10, { 'half/model': { prompt: 1e-6, completion: 0 } })).toBeNaN();
    // A 0 anywhere in the row, even a tier the request would not reach.
    expect(callWorstUsd('tier/model', 5, 10, { 'tier/model': { prompt: 1e-6, completion: 1e-6, tiers: [{ minPromptTokens: 100, prompt: 0, completion: 0 }] } })).toBeNaN();
  });
});

describe('the $1 per-turn ceiling', () => {
  it('is $1', () => expect(ASK_TURN_CEILING_USD).toBe(1));

  it('a call that could carry the turn past $1 is never made: the turn ends as turn_ceiling, on what it counted', async () => {
    const chat = scripted([kpiCall(0.6), kpiCall(0.39)]);
    const results = await steps(chat, 5);
    expect(chat.requests).toHaveLength(2); // the third call's worst case (~$0.02) would cross $1 after $0.99
    const last = results.at(-1)!;
    // Its own code (review MEDIUM 4): 'budget' is the empty wallet, whose turns re-run when credits land.
    expect(last).toMatchObject({ outcome: 'failed', error: 'turn_ceiling' });
    expect(typeof last.answer).toBe('string'); // the part-answer kept (here: what was counted)
    expect((last.output as any).ceiling).toMatchObject({ ceiling_usd: 1, spent_usd: 0.99 });
  });

  it('a reply with no cost counts at its worst case, and so does a call that failed (it may have been billed)', async () => {
    const worst = (await steps(scripted([kpiCall(null)]), 1))[0]!;
    const spentAfterUnpriced = ((worst.next!.input as any) as LoopState).spent_usd;
    expect(spentAfterUnpriced).toBeGreaterThan(4096 * 5e-6);
    const failed = (await steps(scripted([() => { throw new Error('ask loop: the model responded 500'); }]), 1))[0]!;
    expect(((failed.next!.input as any) as LoopState).spent_usd).toBeGreaterThan(4096 * 5e-6);
  });

  it('a turn under the ceiling runs as before', async () => {
    const chat = scripted([kpiCall(0.01), kpiCall(0.01)]);
    const results = await steps(chat, 2);
    expect(chat.requests).toHaveLength(2);
    expect(results.every((r) => r.error !== 'turn_ceiling')).toBe(true);
  });

  it('a reply that says it cost $0 from a priced model counts at its worst case (BYOK: OpenRouter reports only its fee)', async () => {
    const zero = (await steps(scripted([kpiCall(0)]), 1))[0]!;
    expect(((zero.next!.input as any) as LoopState).spent_usd).toBeGreaterThan(4096 * 6e-6);
  });

  it('a lane routed to a model with no pinned price is never called: the turn ends as turn_ceiling, the spend not reset (MEDIUM 2a)', async () => {
    lane.unpriced = true;
    try {
      const chat = scripted([kpiCall(0.01)]);
      const out = await loopStep({ ...startState({ question: 'How many visitors?' }), spent_usd: 0.3 },
        { step_no: 2, turn_id: TURN, workspace_id: WS }, { chat, door: door(), today: '2026-10-31', authority: OWNER });
      expect(chat.requests).toHaveLength(0);
      expect(out.result).toMatchObject({ outcome: 'failed', error: 'turn_ceiling' });
      expect(out.state.spent_usd).toBe(0.3);
    } finally {
      lane.unpriced = false;
    }
  });

  it('the output term counts: spent + the prompt alone fits, spent + prompt + max_tokens out does not → no call (MEDIUM 2c)', async () => {
    const probe = scripted([kpiCall(0.01)]);
    await loopStep(startState({ question: 'How many visitors?' }), { step_no: 1, turn_id: TURN, workspace_id: WS }, { chat: probe, door: door(), today: '2026-10-31', authority: OWNER });
    const req = probe.requests[0]!;
    const bytes = Buffer.byteLength(JSON.stringify(req.messages)) + Buffer.byteLength(JSON.stringify(req.tools ?? []));
    const promptOnly = callWorstUsd(req.model, bytes, 0);
    const full = callWorstUsd(req.model, bytes, req.maxTokens);
    expect(full).toBeGreaterThan(promptOnly);
    const chat = scripted([kpiCall(0.01)]);
    await loopStep({ ...startState({ question: 'How many visitors?' }), spent_usd: ASK_TURN_CEILING_USD - (promptOnly + full) / 2 },
      { step_no: 1, turn_id: TURN, workspace_id: WS }, { chat, door: door(), today: '2026-10-31', authority: OWNER });
    expect(chat.requests).toHaveLength(0);
  });

  it('a reclaimed step (attempt 2: its lost attempt was billed) counts one more worst case before it calls (MEDIUM 6)', async () => {
    const probe = scripted([kpiCall(0.01)]);
    const first = await loopStep(startState({ question: 'How many visitors?' }), { step_no: 1, turn_id: TURN, workspace_id: WS, attempt: 1 }, { chat: probe, door: door(), today: '2026-10-31', authority: OWNER });
    const again = await loopStep(startState({ question: 'How many visitors?' }), { step_no: 1, turn_id: TURN, workspace_id: WS, attempt: 2 }, { chat: scripted([kpiCall(0.01)]), door: door(), today: '2026-10-31', authority: OWNER });
    const req = probe.requests[0]!;
    const worst = callWorstUsd(req.model, Buffer.byteLength(JSON.stringify(req.messages)) + Buffer.byteLength(JSON.stringify(req.tools ?? [])), req.maxTokens);
    expect(again.state.spent_usd - first.state.spent_usd).toBeCloseTo(worst, 9);
  });
});

describe('Stop', () => {
  it('the turn\'s poll stops when the call ends: no read of the turn after the step (MEDIUM 2b)', async () => {
    vi.useFakeTimers();
    let reads = 0;
    let answer!: (r: ChatReply) => void;
    const chat: AskChat = () => new Promise((r) => { answer = r; });
    const step = loopStep(startState({ question: 'How many visitors?' }), { step_no: 1, turn_id: TURN, workspace_id: WS },
      { chat, door: door(), today: '2026-10-31', authority: OWNER, stopped: async () => { reads += 1; return false; } });
    await vi.advanceTimersByTimeAsync(STOP_POLL_MS);
    expect(reads).toBe(1);
    answer(kpiCall(0.01));
    await step;
    await vi.advanceTimersByTimeAsync(STOP_POLL_MS * 10);
    expect(reads).toBe(1);
  });

  it('aborts the call that is out once the turn is cancelled, and makes no further call', async () => {
    vi.useFakeTimers();
    let cancelled = false;
    const requests: ChatRequest[] = [];
    const chat: AskChat = (req) => new Promise((_, reject) => {
      requests.push(req);
      req.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
    const step = loopStep(startState({ question: 'How many visitors?' }), { step_no: 1, turn_id: TURN, workspace_id: WS },
      { chat, door: door(), today: '2026-10-31', authority: OWNER, stopped: async () => cancelled });
    await vi.advanceTimersByTimeAsync(STOP_POLL_MS);
    expect(requests).toHaveLength(1);
    cancelled = true;
    await vi.advanceTimersByTimeAsync(STOP_POLL_MS);
    const done = await step;
    expect(done.result).toMatchObject({ outcome: 'failed' });
    expect(done.result.next).toBeUndefined(); // nothing more is queued
    expect((done.result.output as any).stopped).toBe(true);
    expect(requests).toHaveLength(1);
  });

  it('every call names the standard service tier, so a workspace default of priority/ultrafast never bills above the table (review r2 M8)', async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ id: 'gen-1', model: 'openai/gpt-6.1-terra', usage: { cost: 0.001 }, choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    await openRouterChat({ key: 'k', fetchImpl })({ model: 'openai/gpt-6.1-terra', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10 });
    expect(body.service_tier).toBe('default');
  });

  it('the OpenRouter client honours the loop\'s signal; the aborted call is recorded with its cost unknown, never zero', async () => {
    const rows: any[] = [];
    const fetchImpl = ((_: unknown, init: RequestInit) => new Promise((_r, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;
    const chat = openRouterChat({ key: 'k', fetchImpl, onVendorCall: (f) => { rows.push(f); } });
    const ctrl = new AbortController();
    const out = chat({ model: 'openai/gpt-6.1-terra', messages: [{ role: 'user', content: 'hi' }], maxTokens: 10, signal: ctrl.signal });
    ctrl.abort();
    await expect(out).rejects.toThrow();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'transport' });
    expect(rows[0].costUsd ?? null).toBeNull();
  });
});
