import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver.ts';
import { createWorkspace } from '../../../packages/db/src/seed.ts';
import { enqueueTurn, noteStep } from '../../../packages/db/src/ask-runner.ts';
import { runOnce } from '../../../packages/db/src/ask-worker.ts';
import { fakeToolDoor } from '../../../packages/db/src/ask-tool-door.ts';
import { askWorkerHandlers } from '../lib/ask-loop-worker.ts';

/**
 * CVL-770 (owner, 3 Nov: "the motion of the response is slow… an interstitial is missing"): a step's line appeared only
 * when the step finished, so nothing new showed for 3-6 s at a time. A reading step now writes its line as it starts
 * reading, in exactly the words it ends with (the pane keeps the first line it sees for a step), on its own lease.
 */
const MEMBER = '77777777-7777-4777-8777-777777777777';
let d: PgDriver;
let ws: string;
beforeAll(async () => {
  d = await openDriver({ memory: true });
  ws = (await createWorkspace(d, 'step-starts.example')).workspace_id;
  await d.exec(`insert into auth.users (id, email) values ($1, 'asker@step-starts.example')`, [MEMBER]);
  await d.exec(`insert into workspace_members (workspace_id, user_id, role, rights) values ($1, $2, 'member', '{ai_spend}')`, [ws, MEMBER]);
}, 180_000);
afterAll(async () => {
  await d.close();
});

async function as<T>(role: 'cvl_dashboard' | 'cvl_ask_worker', fn: () => Promise<T>): Promise<T> {
  await d.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    await d.exec('reset role');
  }
}

describe('CVL-770: a reading step shows its line while it reads', () => {
  // guard: CVL-770 speed cut #2 reads "How is the site doing this week?"'s shape (cvl_kpi among it) before the model's
  // step, silently, as the recall prefetch always has, so this test now asks a question with no shape. Its subject is
  // unchanged: the MODEL's reading step shows, while the door reads, the line it ends with.
  it('"What were our visits last month?": while the door reads, the running step already shows the line it ends with', async () => {
    const { turnId } = await as('cvl_dashboard', () => enqueueTurn(d, { workspaceId: ws, memberId: MEMBER, page: 'home', question: 'What were our visits last month?', clientTurnId: 'starts-1', title: 'q' }));
    const seen: Array<{ status: string; visible: unknown }> = [];
    const door = fakeToolDoor({
      cvl_recall: { ok: true, payload: { evidence: 'indexed', total: 0, rows: [] } },
      // The read itself looks at the step from outside, as the pane's poll would, while the step is in hand.
      cvl_kpi: async () => {
        // As the dashboard reads it (the worker's own role never reads visible, 0529), then back to the worker's role.
        await d.exec('reset role');
        const [row] = await d.query<{ status: string; visible: unknown }>(`select status, visible from ask_steps where turn_id = $1 and step_no = 1`, [turnId]);
        await d.exec('set role cvl_ask_worker');
        seen.push(row!);
        return { ok: true, payload: { evidence: 'measured', window: { from: '2026-11-02', to: '2026-11-04' }, kpis: { sessions: { state: 'ok', value: 126, display: '126' } } } };
      },
    });
    const replies = [
      { content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'cvl_kpi', arguments: '{}' } }] },
    ];
    let n = 0;
    const fetchImpl = (async () => {
      const message = replies[n++] ?? { content: 'There were {{c2.kpi.sessions}} visits.' };
      return new Response(JSON.stringify({
        id: `gen-${n}`, model: 'openai/gpt-6.1-terra', usage: { cost: 0.001, prompt_tokens: 100, completion_tokens: 10 },
        choices: [{ message, finish_reason: 'tool_calls' in message ? 'tool_calls' : 'stop' }],
      }), { status: 200 });
    }) as unknown as typeof fetch;
    await as('cvl_ask_worker', () => runOnce(d, 'starts', askWorkerHandlers({ OPENROUTER_API_KEY: 'k' }, d, { door, fetchImpl })));
    const [done] = await d.query<{ status: string; visible: { label: string } }>(`select status, visible from ask_steps where turn_id = $1 and step_no = 1`, [turnId]);
    expect(done!.status).toBe('done');
    expect(seen).toEqual([{ status: 'running', visible: done!.visible }]);
    expect(done!.visible.label).toBe('Reading your headline numbers');
  });

  it('the line is written only on the step’s own lease, and only while it runs', async () => {
    const { turnId } = await as('cvl_dashboard', () => enqueueTurn(d, { workspaceId: ws, memberId: MEMBER, page: 'home', question: 'Visits?', clientTurnId: 'starts-2', title: 'q' }));
    const [step] = await d.query<{ id: string }>(`select id from ask_steps where turn_id = $1 and step_no = 1`, [turnId]);
    await d.exec(`update ask_steps set status = 'running', lease_owner = 'w1', attempt = 1, lease_until = now() + interval '5 minutes' where id = $1`, [step!.id]);
    const visible = async () => (await d.query<{ visible: unknown }>(`select visible from ask_steps where id = $1`, [step!.id]))[0]!.visible;
    await as('cvl_ask_worker', () => noteStep(d, { stepId: step!.id, leaseOwner: 'w2', attempt: 1 }, 'Someone else'));
    await as('cvl_ask_worker', () => noteStep(d, { stepId: step!.id, leaseOwner: 'w1', attempt: 2 }, 'An older attempt'));
    expect(await visible()).toBeNull();
    await as('cvl_ask_worker', () => noteStep(d, { stepId: step!.id, leaseOwner: 'w1', attempt: 1 }, 'Reading your visits'));
    expect(await visible()).toEqual({ label: 'Reading your visits' });
    await d.exec(`update ask_steps set status = 'done' where id = $1`, [step!.id]);
    await as('cvl_ask_worker', () => noteStep(d, { stepId: step!.id, leaseOwner: 'w1', attempt: 1 }, 'Too late'));
    expect(await visible()).toEqual({ label: 'Reading your visits' });
  });
});

