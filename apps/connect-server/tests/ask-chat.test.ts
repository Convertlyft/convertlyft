/**
 * CVL-646 (Ask S3): the loop's model call and its vendor_calls row, and the lanes (G5). Fake fetch, fake pool.
 */
import { describe, expect, it } from 'vitest';
import type { VendorCallFacts } from '../../../packages/db/src/vendor-calls.ts';
import { ASK_ACTION_KIND, ASK_BILLED_TO, askTurnLedgerHook, openRouterChat, type ChatTool } from '../lib/ask-chat.ts';
import { ASK_LANES, ASK_LANE_ROUTING, DEFAULT_LANE, laneModel } from '../lib/ask-lanes.ts';
import { assertRoutingIntegrity } from '../../../packages/db/src/operator-routing.ts';

const TURN = '22222222-2222-4222-8222-222222222222';
const WS = '11111111-1111-4111-8111-111111111111';
const TOOL: ChatTool = { type: 'function', function: { name: 'cvl_kpi', description: 'd', parameters: { type: 'object', properties: {} } } };

function fakeFetch(status: number, body: unknown) {
  const sent: Array<Record<string, unknown>> = [];
  const f = (async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  return { f, sent };
}

const REPLY = {
  id: 'gen-1', model: 'openai/gpt-6.1-terra',
  usage: { cost: 0.0021, prompt_tokens: 1500, completion_tokens: 120, prompt_tokens_details: { cached_tokens: 1100 } },
  choices: [{ message: { content: ' Hello. ', tool_calls: [{ id: 't1', type: 'function', function: { name: 'cvl_kpi', arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
};

describe('openRouterChat', () => {
  it('sends tools and tool_choice only when the step may read, and reads text, tool calls and cached tokens', async () => {
    const { f, sent } = fakeFetch(200, REPLY);
    const facts: VendorCallFacts[] = [];
    const chat = openRouterChat({ key: 'k', fetchImpl: f, onVendorCall: (x) => { facts.push(x); } });
    const reply = await chat({ model: 'openai/gpt-6.1-terra', messages: [{ role: 'user', content: 'q' }], tools: [TOOL], maxTokens: 4096, meta: { step_no: 3 } });
    expect(reply).toMatchObject({ text: 'Hello.', finishReason: 'tool_calls', costUsd: 0.0021, inputTokens: 1500, outputTokens: 120, cachedInputTokens: 1100 });
    expect(reply.toolCalls.map((c) => c.function.name)).toEqual(['cvl_kpi']);
    expect(sent[0]).toMatchObject({ tools: [TOOL], tool_choice: 'auto', max_tokens: 4096 });
    // CVL-770: and how long the model took (meta.latencyMs), so a turn's time splits into model and tools.
    expect(facts).toEqual([expect.objectContaining({ status: 'ok', vendorRequestId: 'gen-1', costUsd: 0.0021, meta: { step_no: 3, cachedInputTokens: 1100, latencyMs: expect.any(Number) } })]);
    expect((facts[0]!.meta as { latencyMs: number }).latencyMs).toBeGreaterThanOrEqual(0);
    await chat({ model: 'm', messages: [], maxTokens: 4096 });
    expect('tools' in sent[1]!).toBe(false);
    expect('tool_choice' in sent[1]!).toBe(false);
  });

  it('an HTTP error or an error body is reported, never priced, and thrown for the loop to retry', async () => {
    const facts: VendorCallFacts[] = [];
    await expect(openRouterChat({ key: 'k', fetchImpl: fakeFetch(503, {}).f, onVendorCall: (x) => { facts.push(x); } })({ model: 'm', messages: [], maxTokens: 1 }))
      .rejects.toThrow(/503/);
    await expect(openRouterChat({ key: 'k', fetchImpl: fakeFetch(200, { error: { message: 'refused by provider' } }).f, onVendorCall: (x) => { facts.push(x); } })({ model: 'm', messages: [], maxTokens: 1 }))
      .rejects.toThrow(/refused by provider/);
    expect(facts.map((x) => [x.status, x.costUsd ?? null])).toEqual([['http_503', null], ['refused', null]]);
    // A failed call carries its time too (CVL-770).
    for (const x of facts) expect(typeof (x.meta as { latencyMs?: unknown }).latencyMs, String(x.status)).toBe('number');
  });

  // Review #7: a content filter, or a refusal in the message, is a failed call — recorded (and priced) as refused.
  it.each([
    ['a content filter', { finish_reason: 'content_filter', message: { content: 'partial' } }],
    ['a refusal in the message', { finish_reason: 'stop', message: { content: null, refusal: 'I cannot help with that.' } }],
  ])('%s is a failed call: recorded as refused with its cost, and thrown', async (_name, choice) => {
    const facts: VendorCallFacts[] = [];
    const body = { ...REPLY, choices: [choice] };
    await expect(openRouterChat({ key: 'k', fetchImpl: fakeFetch(200, body).f, onVendorCall: (x) => { facts.push(x); } })({ model: 'm', messages: [], maxTokens: 1 }))
      .rejects.toThrow(/the model refused/);
    expect(facts.map((x) => [x.status, x.costUsd])).toEqual([['refused', 0.0021]]);
  });
});

describe('askTurnLedgerHook: every model call of a turn is a vendor_calls row keyed to it', () => {
  it('writes action_id = turn_id, billed to Convertlyft (until S9), action kind background, under feature ask', async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const pool = { query: async (sql: string, params: unknown[] = []) => { queries.push({ sql, params }); return []; } };
    await askTurnLedgerHook(pool, WS, TURN)({ vendor: 'openrouter', status: 'ok', costUsd: 0.002, costSource: 'vendor', meta: { cachedInputTokens: 9 } });
    const [{ sql, params }] = queries as [{ sql: string; params: unknown[] }];
    expect(sql).toMatch(/billed_to, action_id, action_kind/);
    expect(sql).toContain(`'convertlyft'`);
    expect(params[0]).toBe(WS);
    expect(params[3]).toBe('ask');
    expect(params).toContain(TURN);
    expect(params).toContain('background');
    expect(JSON.parse(String(params[12]))).toEqual({ cachedInputTokens: 9 });
    expect([ASK_BILLED_TO, ASK_ACTION_KIND]).toEqual(['convertlyft', 'background']);
  });
});

describe('the lanes (G5)', () => {
  it('are the owner’s picks with their backups, and the why lane is the one used until the router', () => {
    expect(Object.fromEntries(Object.entries(ASK_LANES).map(([k, l]) => [k, [l.model, l.backup]]))).toEqual({
      figures: ['openai/gpt-6-luna', 'anthropic/claude-haiku-5.5'],
      help: ['openai/gpt-6-luna', 'anthropic/claude-haiku-5.5'],
      why: ['openai/gpt-6.1-terra', 'anthropic/claude-sonnet-5.5'],
      do: ['openai/gpt-6.1-terra', 'anthropic/claude-sonnet-5.5'],
      hard: ['openai/gpt-6.1-sol', 'anthropic/claude-sonnet-5.5'],
    });
    expect(DEFAULT_LANE).toBe('why');
    expect(laneModel('hard', { backup: true })).toBe('anthropic/claude-sonnet-5.5');
  });

  it('the roster’s integrity check covers every model a lane can reach, its picks and its backups', () => {
    const reached = new Set(Object.values(ASK_LANE_ROUTING).map((c) => c.model));
    for (const l of Object.values(ASK_LANES)) {
      expect(reached.has(l.model), l.model).toBe(true);
      expect(reached.has(l.backup), l.backup).toBe(true);
    }
    expect(() => assertRoutingIntegrity(ASK_LANE_ROUTING)).not.toThrow();
  });
});
