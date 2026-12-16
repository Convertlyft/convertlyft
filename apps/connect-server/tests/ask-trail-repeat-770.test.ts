/**
 * CVL-770 (pitch Q7 live, 4 Nov 08:11Z on 38ec464c0): the trail read "Reading your site crawl" twice, because steps 1 and
 * 2 both read cvl_seo_audit. The second step now says "Reading more of your site crawl", both while it reads (noteStep)
 * and in its finished label; a step that reads something new keeps its words.
 */
import { describe, expect, it } from 'vitest';
import { fakeToolDoor, type ToolDoorResult } from '../../../packages/db/src/ask-tool-door.ts';
import { loopStep, startState, type LoopAuthority, type LoopState } from '../lib/ask-loop.ts';
import type { AskChat, ChatReply, ChatToolCall } from '../lib/ask-chat.ts';
import { TOOL_WORDS } from '../lib/ask-tools.ts';

const WS = '11111111-1111-4111-8111-111111111111';
const TURN = '22222222-2222-4222-8222-222222222222';
const OWNER: LoopAuthority = { memberId: '33333333-3333-4333-8333-333333333333', membership: { role: 'owner', rights: [] } };
const AUDIT: ToolDoorResult = { ok: true, payload: { evidence: 'indexed', score: 82, issues: [] } };
const KPI: ToolDoorResult = { ok: true, payload: { evidence: 'measured', kpis: { visitors: { state: 'ok', value: 410, display: '410' } } } };
let seq = 0;
const call = (name: string): ChatToolCall => ({ id: `call_${++seq}`, type: 'function', function: { name, arguments: '{}' } });
const reads = (...calls: ChatToolCall[]): ChatReply =>
  ({ text: '', toolCalls: calls, finishReason: 'tool_calls', model: 'openai/gpt-6.1-terra', costUsd: 0.001, inputTokens: 900, outputTokens: 40, cachedInputTokens: 0 });

/** Two reading steps, run as the worker runs them; what each said while it read, and its finished label. */
async function twoSteps(first: string, second: string) {
  const replies = [reads(call(first)), reads(call(second))];
  const chat = (async () => replies.shift()!) as unknown as AskChat;
  const door = fakeToolDoor({ cvl_seo_audit: AUDIT, cvl_kpi: KPI });
  const noted: string[] = [];
  const labels: Array<string | null> = [];
  let state: LoopState = startState({ question: "What's our SEO score, and what should we fix first?", page: 'seo' });
  for (const stepNo of [1, 2]) {
    const done = await loopStep(JSON.parse(JSON.stringify(state)) as LoopState, { step_no: stepNo, turn_id: TURN, workspace_id: WS },
      { chat, door, today: '2026-11-04', authority: OWNER, noteStep: async (l: string) => { noted.push(l); } });
    labels.push(done.result.visible?.label ?? null);
    state = done.result.next!.input as unknown as LoopState;
  }
  return { noted, labels };
}

describe('a step that reads again what the step before read', () => {
  it('says "Reading more of your site crawl", while it reads and when it is done', async () => {
    const { noted, labels } = await twoSteps('cvl_seo_audit', 'cvl_seo_audit');
    expect(labels).toEqual([`Reading ${TOOL_WORDS.cvl_seo_audit}`, `Reading more of ${TOOL_WORDS.cvl_seo_audit}`]);
    expect(noted).toEqual(labels);
  });

  it('a step that reads something new keeps its own words', async () => {
    const { labels } = await twoSteps('cvl_seo_audit', 'cvl_kpi');
    expect(labels).toEqual([`Reading ${TOOL_WORDS.cvl_seo_audit}`, `Reading ${TOOL_WORDS.cvl_kpi}`]);
  });
});
