/**
 * CVL-654 (Orch GO 9 Nov; CVL-712's holds carried onto Ask): the LIVE Ask path, the runner, held nothing against the
 * platform day. Its only spend bound was the $1 per-turn ceiling (CVL-647). Now each model call holds its worst case
 * (the same `worst` the ceiling checks) on the platform day before it leaves:
 * - a blocked day refuses the call, and the vendor is never asked;
 * - the turn ends as a turn ceiling does (same error, same owner view; the trail says platform_hold);
 * - a hold that cannot be taken fails closed;
 * - the hold is released after the call, whose vendor_calls row openRouterChat writes before it returns or throws.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { fakeToolDoor } from '../../../packages/db/src/ask-tool-door.ts';
import { loopStep, startState, type LoopAuthority, type LoopState } from '../lib/ask-loop.ts';
import type { AskChat, ChatReply, ChatRequest, ChatToolCall } from '../lib/ask-chat.ts';
import * as hold from '../lib/ask-platform-hold.ts';

const WS = '11111111-1111-4111-8111-111111111111';
const TURN = '22222222-2222-4222-8222-222222222222';
const OWNER: LoopAuthority = { memberId: '33333333-3333-4333-8333-333333333333', membership: { role: 'owner', rights: [] } };
const door = () => fakeToolDoor({ cvl_kpi: { ok: true, payload: { visitors: 410, sessions: 520, evidence: 'measured', window: { from: '2026-10-01', to: '2026-10-30' } } } });
const kpiCall = (): ChatReply => ({
  text: '', toolCalls: [{ id: 'c1', type: 'function', function: { name: 'cvl_kpi', arguments: '{}' } } as ChatToolCall],
  finishReason: 'tool_calls', model: 'openai/gpt-6.1-terra', costUsd: 0.002, inputTokens: 900, outputTokens: 80, cachedInputTokens: 0,
});
const step1 = (deps: Record<string, unknown>) =>
  loopStep(startState({ question: 'How many visitors did I get this month?' }) as LoopState, { step_no: 1, turn_id: TURN, workspace_id: WS },
    { door: door(), today: '2026-10-31', authority: OWNER, ...deps } as never);

describe('the runner holds each model call\'s worst case on the platform day', () => {
  it('a blocked day: the vendor is never asked, and the turn ends as a turn ceiling does (trail: platform_hold)', async () => {
    const chat = vi.fn(async () => kpiCall()) as unknown as AskChat;
    const out = await step1({ chat, platformHold: async () => ({ block: 'platform' }) });
    expect(chat).not.toHaveBeenCalled();
    expect(out.result).toMatchObject({ outcome: 'failed', error: 'turn_ceiling' });
    expect(out.result.output).toMatchObject({ outcome: 'platform_hold', block: 'platform' });
  });

  it('the hold is the call\'s worst case, taken before the call and let go after it', async () => {
    const order: string[] = [];
    const held: number[] = [];
    const chat = (async (_req: ChatRequest) => { order.push('chat'); return kpiCall(); }) as AskChat;
    await step1({ chat, platformHold: async (worst: number) => { order.push('hold'); held.push(worst); return { release: async () => { order.push('release'); } }; } });
    expect(order).toEqual(['hold', 'chat', 'release']);
    expect(held).toHaveLength(1);
    expect(held[0]).toBeGreaterThan(0);
  });

  it('a call that fails still lets its hold go', async () => {
    const released = vi.fn(async () => {});
    const chat = (async () => { throw new Error('openrouter: transport'); }) as AskChat;
    await step1({ chat, platformHold: async () => ({ release: released }) });
    expect(released).toHaveBeenCalledTimes(1);
  });
});

describe('platformHolder: the hold on the platform day, through 0539\'s functions', () => {
  const api = hold as unknown as { platformHolder?: (db: unknown, ws: string) => (worst: number) => Promise<{ block?: string; release?: () => Promise<void> }> };

  it('a hold that cannot be taken (the database refuses) fails closed: blocked', async () => {
    expect(typeof api.platformHolder).toBe('function');
    const db = { query: async () => { throw new Error('permission denied for function cvl_hold_platform_spend'); } };
    expect(await api.platformHolder!(db, WS)(0.01)).toEqual({ block: 'platform' });
  });

  it('a hold taken is let go through cvl_release_platform_spend', async () => {
    expect(typeof api.platformHolder).toBe('function');
    const sql: string[] = [];
    const db = { query: async (q: string) => { sql.push(q); return q.includes('cvl_hold_platform_spend') ? [{ r: { hold: '44444444-4444-4444-8444-444444444444' } }] : []; } };
    const h = await api.platformHolder!(db, WS)(0.01);
    expect(h.block).toBeUndefined();
    await h.release!();
    expect(sql.some((q) => q.includes('cvl_release_platform_spend'))).toBe(true);
  });

  it('the worker hands the loop a holder on its own pool, for the step\'s workspace', () => {
    const src = readFileSync(new URL('../lib/ask-loop-worker.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/platformHold:\s*platformHolder\(db,\s*step\.workspace_id\)/);
  });
});
