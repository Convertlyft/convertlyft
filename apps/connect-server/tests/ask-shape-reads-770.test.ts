/**
 * CVL-770 speed cut #2 (Orch GO, 7 Nov): before the first model call, the worker reads what the question's shape always
 * starts with (beside cvl_recall), so the model usually answers on its first call. The reads go through the same door
 * as the model's (scopes, the workspace, the gate); one that fails or runs past its bound is dropped and the turn goes
 * on as today; overlapping shapes read their union, at most 5 beside recall; the step's trail names the shape.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver.ts';
import { createWorkspace } from '../../../packages/db/src/seed.ts';
import { enqueueTurn } from '../../../packages/db/src/ask-runner.ts';
import { runOnce } from '../../../packages/db/src/ask-worker.ts';
import { fakeToolDoor } from '../../../packages/db/src/ask-tool-door.ts';
import { askWorkerHandlers } from '../lib/ask-loop-worker.ts';
import { SHAPE_READ_CAP, shapeReads } from '../lib/ask-shape-reads.ts';
import { statusLineFor } from '../lib/ask-copy.ts';

const TODAY = '2026-11-04'; // a Wednesday: this week runs from Monday 2 Nov

describe('shapeReads: the reads a question\'s shape starts with', () => {
  it.each([
    ['How is the site doing this week?', ['overview'], [['cvl_kpi', { from: '2026-11-02', to: TODAY }], ['cvl_sessions_summary', { from: '2026-11-02', to: TODAY }]]],
    ['How is the site doing today?', ['overview'], [['cvl_kpi', { from: TODAY, to: TODAY }], ['cvl_sessions_summary', { from: TODAY, to: TODAY }]]],
    ['Where do our visitors come from?', ['overview'], [['cvl_kpi', {}], ['cvl_sessions_summary', {}]]],
    ['Break down our visits by phone vs computer', ['overview'], [['cvl_kpi', {}], ['cvl_sessions_summary', {}]]],
    ['Which devices do people use?', ['overview'], [['cvl_kpi', {}], ['cvl_sessions_summary', {}]]],
    ['What should I fix first?', ['fix_first'], [['cvl_install_verify', {}], ['cvl_issues_list', {}], ['cvl_todos_list', {}], ['cvl_watch', {}]]],
    ['Where do people get stuck?', ['stuck'], [['cvl_dead_clicks', {}], ['cvl_form_friction', {}], ['cvl_rage_clicks', {}]]],
    ['Which pages do people leave on?', ['exits'], [['cvl_paths', {}]]],
    ['Create a funnel from pricing to sign-up', ['funnel_create'], [['cvl_funnels_list', {}], ['cvl_site_pages', { type: 'pricing' }], ['cvl_site_pages', { type: 'signup' }]]],
    ['Make me a funnel', ['funnel_create'], [['cvl_funnels_list', {}], ['cvl_site_pages', {}]]],
  ])('%s', (question, shapes, reads) => {
    expect(shapeReads(question, TODAY)).toEqual({ shapes, reads });
  });

  it.each([
    'hi there',
    // SEO is not a shape: "fix first" about one area reads that area its own way (Q7 read cvl_seo_audit).
    "What's our SEO score, and what should we fix first?",
    'What does Convertlyft do?',
    // Review of #2342 (Bugs Lead): a device that is not about visitors is not the traffic overview.
    'Mark this device as mine',
  ])('no shape: %s', (question) => {
    expect(shapeReads(question, TODAY)).toEqual({ shapes: [], reads: [] });
  });

  it(`overlapping shapes read their union, at most ${SHAPE_READ_CAP}`, () => {
    const r = shapeReads('How is the site doing this week, where do people get stuck, and which pages do they leave on?', TODAY);
    expect(r.shapes).toEqual(['overview', 'stuck', 'exits']);
    expect(r.reads).toHaveLength(SHAPE_READ_CAP);
    expect(r.reads.map(([n]) => n)).toEqual(['cvl_kpi', 'cvl_sessions_summary', 'cvl_dead_clicks', 'cvl_form_friction', 'cvl_rage_clicks']);
  });
});

const MEMBER = '77777777-7777-4777-8777-777777777777';
let d: PgDriver;
let ws: string;
beforeAll(async () => {
  d = await openDriver({ memory: true });
  ws = (await createWorkspace(d, 'shape-reads.example')).workspace_id;
  await d.exec(`insert into auth.users (id, email) values ($1, 'asker@shape-reads.example')`, [MEMBER]);
  await d.exec(`insert into workspace_members (workspace_id, user_id, role, rights) values ($1, $2, 'member', '{ai_spend}')`, [ws, MEMBER]);
}, 180_000);
afterAll(async () => { await d.close(); });

async function as<T>(role: 'cvl_dashboard' | 'cvl_ask_worker', fn: () => Promise<T>): Promise<T> {
  await d.exec(`set role ${role}`);
  try { return await fn(); } finally { await d.exec('reset role'); }
}

type Req = { messages: Array<{ role: string; tool_calls?: Array<{ function: { name: string } }> }> };
/** One worker step on a fresh turn: what the door was asked, the first model request, and the step's prefetch stamp. */
async function firstStep(question: string, id: string, table: Parameters<typeof fakeToolDoor>[0], prefetchMs?: number) {
  await d.exec(`update ask_steps set status = 'cancelled' where status = 'queued'`);
  const turn = await as('cvl_dashboard', () => enqueueTurn(d, { workspaceId: ws, memberId: MEMBER, page: 'home', question, clientTurnId: id, title: 'q' }));
  const requests: Req[] = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body ?? '{}')));
    return new Response(JSON.stringify({ id: 'gen-1', model: 'openai/gpt-6.1-terra', usage: { cost: 0.003, prompt_tokens: 1000, completion_tokens: 20 },
      choices: [{ message: { content: 'Visits are steady this week.' }, finish_reason: 'stop' }] }), { status: 200 });
  }) as typeof fetch;
  const door = fakeToolDoor(table);
  await as('cvl_ask_worker', () => runOnce(d, `shape-${id}`, askWorkerHandlers({ OPENROUTER_API_KEY: 'k' }, d, { door, fetchImpl, now: () => new Date(`${TODAY}T09:00:00Z`), ...(prefetchMs ? { prefetchMs } : {}) })));
  const turnId = turn.turnId;
  const [row] = await d.query<{ output: { prefetch?: unknown } | null }>(`select output from ask_steps where turn_id = $1 and step_no = 1`, [turnId]);
  const seen = (requests[0]?.messages ?? []).flatMap((m) => (m.role === 'assistant' ? (m.tool_calls ?? []).map((c) => c.function.name) : []));
  return { door, seen, prefetch: row?.output?.prefetch, answered: requests.length > 0 };
}
const ok = (payload: unknown) => ({ ok: true as const, payload });
const SITE = {
  cvl_recall: ok({ evidence: 'indexed', total: 0, rows: [] }),
  cvl_kpi: ok({ evidence: 'measured', kpis: { visitors: { state: 'ok', value: 126, display: '126' } } }),
  cvl_sessions_summary: ok({ evidence: 'measured', sessions: 126, sources: [{ source: 'direct', sessions: 90 }] }),
  cvl_dead_clicks: ok({ evidence: 'measured', rows: [] }), cvl_form_friction: ok({ evidence: 'measured', rows: [] }),
  cvl_rage_clicks: ok({ evidence: 'measured', rows: [] }), cvl_paths: ok({ evidence: 'measured', rows: [] }),
};

describe('the worker reads the shape before the first model call', () => {
  it('through the same door as the model; the first call already holds them; the trail names the shape', async () => {
    const { door, seen, prefetch } = await firstStep('How is the site doing this week?', 'overview', SITE);
    expect(door.calls.map((c) => [c.tool, c.args])).toEqual([['cvl_recall', {}], ['cvl_kpi', { from: '2026-11-02', to: TODAY }], ['cvl_sessions_summary', { from: '2026-11-02', to: TODAY }]]);
    expect(door.calls.every((c) => c.ctx.workspaceId === ws && c.ctx.memberId === MEMBER)).toBe(true);
    expect(seen).toEqual(['cvl_recall', 'cvl_kpi', 'cvl_sessions_summary']);
    expect(prefetch).toEqual({ shapes: ['overview'], reads: 3, kept: 3 });
  });

  it('a read the key may not make (missing scope) is dropped, never shown, and the turn goes on', async () => {
    const { seen, prefetch, answered } = await firstStep('How is the site doing this week?', 'scope', { ...SITE, cvl_sessions_summary: { ok: false, refusal: 'the key lacks the scope for cvl_sessions_summary', code: 'missing_scope' } });
    expect(seen).toEqual(['cvl_recall', 'cvl_kpi']);
    expect(prefetch).toEqual({ shapes: ['overview'], reads: 3, kept: 2 });
    expect(answered).toBe(true);
  });

  it('a read past its bound is dropped, and the turn goes on', async () => {
    const { seen, prefetch, answered } = await firstStep('How is the site doing this week?', 'slow', { ...SITE, cvl_kpi: () => new Promise(() => {}) }, 50);
    expect(seen).toEqual(['cvl_recall', 'cvl_sessions_summary']);
    expect(prefetch).toEqual({ shapes: ['overview'], reads: 3, kept: 2 });
    expect(answered).toBe(true);
  });

  it(`overlapping shapes: recall and at most ${SHAPE_READ_CAP} more`, async () => {
    const { door, prefetch } = await firstStep('How is the site doing this week, where do people get stuck, and which pages do they leave on?', 'cap', SITE);
    expect(door.calls).toHaveLength(1 + SHAPE_READ_CAP);
    expect(prefetch).toMatchObject({ shapes: ['overview', 'stuck', 'exits'], reads: 1 + SHAPE_READ_CAP });
  });

  it('no shape: recall alone, as today, and the trail says none', async () => {
    const { door, prefetch } = await firstStep("What's our SEO score, and what should we fix first?", 'none', SITE);
    expect(door.calls.map((c) => c.tool)).toEqual(['cvl_recall']);
    expect(prefetch).toEqual({ shapes: [], reads: 1, kept: 1 });
  });

  // Orch, review of #2342: a shape's reads may take up to PREFETCH_MS, so the step says what it reads while it does,
  // in the words the step would use for those tools; recall alone stays silent, as it always was.
  const lineNow = async (clientTurnId: string) => {
    await d.exec('reset role');
    const [row] = await d.query<{ visible: { label?: string } | null }>(
      `select s.visible from ask_steps s join ask_turns t on t.id = s.turn_id where t.client_turn_id = $1 and s.step_no = 1`, [clientTurnId]);
    await d.exec('set role cvl_ask_worker');
    return row?.visible?.label ?? null;
  };

  it('a shape: while its reads run, the step already shows "Reading …" in the words for those tools', async () => {
    let seen: string | null | undefined;
    await firstStep('How is the site doing this week?', 'line-shape', { ...SITE, cvl_kpi: async () => { seen = await lineNow('line-shape'); return SITE.cvl_kpi; } });
    expect(seen).toBe(statusLineFor(['cvl_kpi', 'cvl_sessions_summary']).replace(/…$/, ''));
  });

  it('recall alone (no shape): no line while it reads, as today', async () => {
    let seen: string | null | undefined;
    await firstStep('What were our visits last month?', 'line-none', { ...SITE, cvl_recall: async () => { seen = await lineNow('line-none'); return SITE.cvl_recall; } });
    expect(seen).toBeNull();
  });
});

