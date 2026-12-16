/**
 * CVL-647 Stop, on the worker: a step whose model call is out sees its turn cancelled (the connect pool's cancelTurn)
 * and aborts the call; nothing more is asked of the model. The worker reads the turn's state as cvl_ask_worker (0529).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver.ts';
import { createWorkspace } from '../../../packages/db/src/seed.ts';
import { cancelTurn, claimNextStep, enqueueTurn } from '../../../packages/db/src/ask-runner.ts';
import { fakeToolDoor } from '../../../packages/db/src/ask-tool-door.ts';
import { askWorkerHandlers } from '../lib/ask-loop-worker.ts';
import { STOP_POLL_MS } from '../lib/ask-loop.ts';

let d: PgDriver;
let ws: string;
// S4 (CVL-648): a turn records the member who asked, and each step runs with that member's authority.
const MEMBER = '66666666-6666-4666-8666-666666666666';
beforeAll(async () => {
  d = await openDriver({ memory: true });
  ws = (await createWorkspace(d, 'stop-worker.example')).workspace_id;
  await d.exec(`insert into auth.users (id, email) values ($1, 'asker@stop-worker.example')`, [MEMBER]);
  await d.exec(`insert into workspace_members (workspace_id, user_id, role, rights) values ($1, $2, 'member', '{ai_spend}')`, [ws, MEMBER]);
}, 180_000);
afterAll(async () => { await d.close(); });

async function as<T>(role: 'cvl_dashboard' | 'cvl_ask_worker', fn: () => Promise<T>): Promise<T> {
  await d.exec(`set role ${role}`);
  try { return await fn(); } finally { await d.exec('reset role'); }
}

describe('Stop on the worker', () => {
  it('a cancelled turn aborts the step\'s model call, and that one call is the last', async () => {
    const { turnId } = await as('cvl_dashboard', () => enqueueTurn(d, {
      workspaceId: ws, memberId: MEMBER, page: 'home', question: 'How many visits this month?', clientTurnId: 'stop-1', title: 'q',
    }));
    const step = (await as('cvl_ask_worker', () => claimNextStep(d, 'stop-worker')))!;
    let calls = 0;
    const fetchImpl = ((_url: unknown, init: RequestInit) => new Promise((_ok, reject) => {
      calls += 1;
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;
    const handlers = askWorkerHandlers({ OPENROUTER_API_KEY: 'test-key' }, d, {
      door: fakeToolDoor({}), fetchImpl, now: () => new Date('2026-10-31T09:00:00Z'),
    });
    const running = handlers[step.kind]!(step, {
      lease: { stepId: step.id, leaseOwner: 'stop-worker', attempt: step.attempt },
      authority: { ok: true, workspaceId: ws, memberId: MEMBER, seat: { role: 'member', rights: ['ai_spend'] }, leaseUntil: '2026-10-31T09:05:00Z', untrusted: false },
      // S2 (CVL-645): the step's deadline. Never fired here: this test is about Stop's own abort.
      signal: new AbortController().signal,
    });
    await new Promise((r) => setTimeout(r, 50));
    await as('cvl_dashboard', () => cancelTurn(d, turnId));
    const result = await Promise.race([running, new Promise((r) => setTimeout(() => r('still running'), STOP_POLL_MS * 3))]);
    expect(result).toMatchObject({ outcome: 'failed', output: { stopped: true } });
    expect((result as { next?: unknown }).next).toBeUndefined();
    expect(calls).toBe(1);
  }, 30_000);

  it('the worker\'s role may read whether its turn was stopped', async () => {
    const { turnId } = await as('cvl_dashboard', () => enqueueTurn(d, {
      workspaceId: ws, memberId: MEMBER, page: 'home', question: 'q?', clientTurnId: 'stop-2', title: 'q',
    }));
    const rows = await as('cvl_ask_worker', () => d.query<{ run_state: string }>('select run_state from ask_turns where id = $1', [turnId]));
    expect(rows[0]?.run_state).toBe('queued');
  });
});
