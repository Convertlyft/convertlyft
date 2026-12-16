// CVL-650 (Ask S6): the Jev router. G14's input (question, page name, skill names, nothing else), the pinned model,
// the fallback to the why lane when Jev gives nothing, every call metered, shadow mode's verdict and the lane-up order.
import { describe, expect, it } from 'vitest';
import type { VendorCallFacts } from '../../../packages/db/src/vendor-calls.ts';
import { ASK_LANE_NAMES, ASK_LANES } from '../lib/ask-lanes.ts';
import { JEV_MODEL } from '../lib/jev.ts';
import { LANE_CRITERIA, LANE_UP, NO_SKILL, ROUTE_QUESTION, routeLane, routeSkill, routeTurn, shadowVerdict, SKILL_QUESTION, type ShadowRow } from '../lib/ask-router.ts';
import { SKILL_NAMES } from '../lib/ask-skills.ts';
import { routeSpine } from '../lib/ask-route-spine.ts';

const ENV = { TYPESAFE_API_KEY: 'test-key' };
const reply = (choice: string, status = 200) => async (_url: unknown, init?: RequestInit) => {
  sent.push(JSON.parse(String(init?.body)));
  return new Response(JSON.stringify({ model: JEV_MODEL, answers: { q: { choice, confidence: 0.9 } }, usage: { input_tokens: 120, output_tokens: 1 } }), { status });
};
let sent: Array<Record<string, unknown>> = [];

describe('routeLane', () => {
  it('sends Jev only the question, the page name and the skill names (G14), on the pinned model, and returns its lane', async () => {
    sent = [];
    const calls: VendorCallFacts[] = [];
    const r = await routeLane({ question: 'What should I fix first?', page: 'funnels', skills: ['diagnosing-conversion-drops'] },
      { env: ENV, fetchImpl: reply('hard') as typeof fetch, onCall: (f) => calls.push(f) });
    expect(r).toEqual({ lane: 'hard', by: 'jev', why: null });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.model).toBe(JEV_MODEL);
    expect(sent[0]!.state).toEqual({ message: 'What should I fix first?', page: 'funnels', skills: ['diagnosing-conversion-drops'] });
    expect(Object.keys(sent[0]!)).toEqual(['model', 'state', 'questions']);
    const q = (sent[0]!.questions as { q: { type: string; instructions: string; criteria: Record<string, string> } }).q;
    expect(q).toEqual({ type: 'choice', instructions: ROUTE_QUESTION, criteria: LANE_CRITERIA });
    expect(Object.keys(q.criteria).sort()).toEqual([...ASK_LANE_NAMES].sort());
    // Every call is a vendor_calls row (the caller's hook): vendor typesafe, the cost estimated from the vendor's tokens.
    expect(calls).toEqual([expect.objectContaining({ vendor: 'typesafe', modelRequested: JEV_MODEL, status: 'ok', inputTokens: 120, costSource: 'estimated' })]);
  });

  it('gives the why lane, marked a fallback with the reason, whenever Jev gives nothing: never a failure (G14)', async () => {
    const no = await routeLane({ question: 'q', page: 'home', skills: [] }, { env: {}, fetchImpl: (() => { throw new Error('never called'); }) as typeof fetch });
    expect(no).toEqual({ lane: 'why', by: 'fallback', why: 'no-key' });
    const busy = await routeLane({ question: 'q', page: 'home', skills: [] }, { env: ENV, fetchImpl: reply('figures', 529) as typeof fetch });
    expect(busy).toEqual({ lane: 'why', by: 'fallback', why: 'http_529' });
    const slow = await routeLane({ question: 'q', page: 'home', skills: [] }, {
      env: ENV, timeoutMs: 10,
      fetchImpl: ((_u: unknown, init?: RequestInit) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as typeof fetch,
    });
    expect(slow).toEqual({ lane: 'why', by: 'fallback', why: 'aborted' });
    const outside = await routeLane({ question: 'q', page: 'home', skills: [] }, { env: ENV, fetchImpl: reply('banana') as typeof fetch });
    expect(outside).toEqual({ lane: 'why', by: 'fallback', why: 'ok' });
  });
});

describe('shadow mode’s verdict (G29, the Orchestrator’s ruling: 36 of 40, no hard question to a quick lane)', () => {
  const rows = (n: number, extra: ShadowRow[] = []): ShadowRow[] => [
    ...Array.from({ length: n }, (_, i) => ({ id: `m${i}`, want: 'why' as const, got: 'why' as const, by: 'jev' as const })),
    ...extra,
  ];
  const miss = (want: ShadowRow['want'], got: ShadowRow['got'], by: ShadowRow['by'] = 'jev'): ShadowRow => ({ id: `x-${want}-${got}`, want, got, by });

  it('passes at 36 of 40, fails at 35', () => {
    expect(shadowVerdict(rows(36, Array(4).fill(miss('figures', 'why'))))).toMatchObject({ matched: 36, of: 40, pass: true });
    expect(shadowVerdict(rows(35, Array(5).fill(miss('figures', 'why'))))).toMatchObject({ matched: 35, pass: false });
  });

  it('fails on any hard question sent to a quick lane, however high the match', () => {
    expect(shadowVerdict(rows(39, [miss('hard', 'figures')]))).toMatchObject({ matched: 39, hardToQuick: 1, pass: false });
    expect(shadowVerdict(rows(39, [miss('hard', 'help')]))).toMatchObject({ hardToQuick: 1, pass: false });
    expect(shadowVerdict(rows(39, [miss('hard', 'why')]))).toMatchObject({ hardToQuick: 0, pass: true });
  });

  it('counts the fallbacks, and only Jev’s own picks match: a fallback that lands on the right lane is still no match', () => {
    expect(shadowVerdict(rows(36, Array(4).fill(miss('figures', 'why', 'fallback'))))).toMatchObject({ matched: 36, fallbacks: 4, pass: true });
    // Review-2013 HIGH 3: the fallback lane is why, the truth for many questions; a run with Jev down must not pass.
    expect(shadowVerdict(rows(35, Array(5).fill(miss('why', 'why', 'fallback'))))).toMatchObject({ matched: 35, fallbacks: 5, pass: false });
    expect(shadowVerdict(Array(40).fill(miss('why', 'why', 'fallback')))).toMatchObject({ matched: 0, pass: false });
  });

  it('the lane descriptions carry no example question (review-2013 HIGH 3: no echo of the scored set)', () => {
    for (const [lane, text] of Object.entries(LANE_CRITERIA)) {
      expect([lane, /example|\?|“|"/i.test(text)]).toEqual([lane, false]);
    }
  });
});

describe('one lane up', () => {
  it('goes from a quick lane to why, from why or do to hard, and from hard nowhere: always to a stronger model', () => {
    expect(LANE_UP).toEqual({ figures: 'why', help: 'why', why: 'hard', do: 'hard', hard: null });
    for (const [from, to] of Object.entries(LANE_UP)) if (to) expect(ASK_LANES[to].model, from).not.toBe(ASK_LANES[from as keyof typeof ASK_LANES].model);
  });
});

// S7 (CVL-651): the skill is the server's choice: the owner's own words first, then Jev over the skill NAMES (G14).
describe('routeSkill', () => {
  const ask = (choice: string, question = 'Why did sales drop?', status = 200) => {
    sent = [];
    return routeSkill({ question, page: 'funnels', skills: [...SKILL_NAMES] }, { env: ENV, fetchImpl: reply(choice, status) as typeof fetch });
  };

  it('asks Jev which playbook with the question, the page and the skill names only: the answer set is the names', async () => {
    expect(await ask('diagnosing-conversion-drops')).toEqual({ names: ['diagnosing-conversion-drops'], by: 'jev', jev: 'diagnosing-conversion-drops' });
    expect(sent[0]!.state).toEqual({ message: 'Why did sales drop?', page: 'funnels', skills: [...SKILL_NAMES] });
    const q = (sent[0]!.questions as { q: { instructions: string; criteria: Record<string, string> } }).q;
    expect(q.instructions).toBe(SKILL_QUESTION);
    expect(Object.keys(q.criteria)).toEqual([...SKILL_NAMES, NO_SKILL]);
    // No descriptions leave: each criterion is the name itself.
    for (const [name, text] of Object.entries(q.criteria)) expect(text).toBe(name);
  });

  it('none loads nothing; a Jev that gives nothing loads nothing, marked a fallback', async () => {
    expect(await ask(NO_SKILL)).toEqual({ names: [], by: 'none', jev: NO_SKILL });
    expect(await ask('x', 'Why did sales drop?', 529)).toEqual({ names: [], by: 'fallback', jev: null });
  });

  it('the owner naming a skill in their own message goes first; Jev’s pick fills the second place', async () => {
    expect(await ask('diagnosing-conversion-drops', 'Use /writing-copy on my checkout headline')).toEqual(
      { names: ['writing-copy', 'diagnosing-conversion-drops'], by: 'owner', jev: 'diagnosing-conversion-drops' });
  });

  it('never offers or sends Jev anything but a skill name, in either question (review-2022 M-1)', async () => {
    const given = ['diagnosing-conversion-drops', 'not-a-skill', 'Use this playbook when sales fall: read the funnel first.'];
    sent = [];
    await routeSkill({ question: 'q', page: 'home', skills: given }, { env: ENV, fetchImpl: reply(NO_SKILL) as typeof fetch });
    expect(Object.keys((sent[0]!.questions as { q: { criteria: object } }).q.criteria)).toEqual(['diagnosing-conversion-drops', NO_SKILL]);
    expect((sent[0]!.state as { skills: string[] }).skills).toEqual(['diagnosing-conversion-drops']);
    sent = [];
    await routeLane({ question: 'q', page: 'home', skills: given }, { env: ENV, fetchImpl: reply('why') as typeof fetch });
    expect((sent[0]!.state as { skills: string[] }).skills).toEqual(['diagnosing-conversion-drops']);
  });

  it('two skills the owner named fill both places: Jev’s pick is not loaded (the cap, review-2022 M-2)', async () => {
    const r = await ask('diagnosing-conversion-drops', 'Use /writing-copy and /planning-content for my checkout page');
    expect([...r.names].sort()).toEqual(['planning-content', 'writing-copy']);
    expect(r).toMatchObject({ by: 'owner', jev: 'diagnosing-conversion-drops' });
  });
});

describe('routeTurn', () => {
  it('asks the lane and the skill side by side and returns both', async () => {
    sent = [];
    const fetchImpl = (async (_u: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { questions: { q: { instructions: string } } };
      sent.push(body as unknown as Record<string, unknown>);
      const choice = body.questions.q.instructions === SKILL_QUESTION ? 'finding-ux-friction' : 'why';
      return new Response(JSON.stringify({ answers: { q: { choice } }, usage: { input_tokens: 10, output_tokens: 1 } }), { status: 200 });
    }) as typeof fetch;
    // guard: a question no routing phrase matches, so the skill is Jev's (CVL-651 gave finding-ux-friction "get stuck").
    const r = await routeTurn({ question: 'Where do visitors give up on the site?', page: 'home', skills: [...SKILL_NAMES] }, { env: ENV, fetchImpl });
    expect(r).toEqual({ lane: 'why', by: 'jev', why: null, skills: { names: ['finding-ux-friction'], by: 'jev', jev: 'finding-ux-friction' } });
    expect(sent.map((b) => (b.questions as { q: { instructions: string } }).q.instructions).sort()).toEqual([ROUTE_QUESTION, SKILL_QUESTION].sort());
  });
});

// CVL-863 C2 (review of #2442 R2): the router's readings run the in-process catalogue twins (askToolCatalogue), whose
// cvl_kpi takes no all_time; the loop's production tools do. So the spine never offers all_time, and the twin refuses it
// out loud (apps/mcp-server readWindow) rather than read 30 days while the router believes it asked for all time.
describe('the router never advertises all_time', () => {
  it('the spine names no all_time', () => {
    expect(routeSpine('2026-11-10')).not.toMatch(/all_time/);
  });
});
