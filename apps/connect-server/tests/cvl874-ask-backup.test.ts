/**
 * CVL-874 PR 2 (owner "Go A", Q48b; CVL-653 AC2): one K run on Ask's backup models before the epic stops. A turn on a
 * site whose backup switch is on (ask_backup_ws_<id>, read as the turn is queued, like the press switch: the worker's
 * role cannot read runtime_flags) runs every model call on its lane's backup, with no reasoning effort, and its
 * vendor_calls rows name that model. Off, or another site: the lane's pick, exactly as before.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver.ts';
import { createWorkspace } from '../../../packages/db/src/seed.ts';
import { enqueueTurn } from '../../../packages/db/src/ask-runner.ts';
import { runOnce } from '../../../packages/db/src/ask-worker.ts';
import { fakeToolDoor } from '../../../packages/db/src/ask-tool-door.ts';
import { askBackupFlag, askBackupOnFor, askSiteFlag } from '../../../packages/db/src/ask-switch.ts';
import { askWorkerHandlers } from '../lib/ask-loop-worker.ts';
import { ASK_LANES } from '../lib/ask-lanes.ts';

const MEMBER = '66666666-6666-4666-8666-666666666666';
let d: PgDriver;
let ws: string;
beforeAll(async () => {
  d = await openDriver({ memory: true });
  ws = (await createWorkspace(d, 'backup.example')).workspace_id;
  await d.exec(`insert into auth.users (id, email) values ($1, 'asker@backup.example')`, [MEMBER]);
  await d.exec(`insert into workspace_members (workspace_id, user_id, role, rights) values ($1, $2, 'member', '{ai_spend}')`, [ws, MEMBER]);
}, 180_000);
afterAll(async () => { await d.close(); });

async function as<T>(role: 'cvl_dashboard' | 'cvl_ask_worker', fn: () => Promise<T>): Promise<T> {
  await d.exec(`set role ${role}`);
  try { return await fn(); } finally { await d.exec('reset role'); }
}

/** OpenRouter, scripted, keeping each request body. */
function openRouter(sent: Array<Record<string, unknown>>) {
  const replies = [
    { content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'cvl_kpi', arguments: '{}' } }] },
    { content: 'There were {{c2.kpi.sessions}} visits.' },
  ];
  let n = 0;
  return (async (_u: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    sent.push(body);
    const message = replies[n++];
    if (!message) return new Response('{}', { status: 500 });
    return new Response(JSON.stringify({
      id: `gen-${n}`, model: body.model, usage: { cost: 0.003, prompt_tokens: 1000, completion_tokens: 50 },
      choices: [{ message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }],
    }), { status: 200 });
  }) as unknown as typeof fetch;
}

async function runTurn(id: string, backup?: boolean) {
  const { turnId } = await as('cvl_dashboard', () => enqueueTurn(d, {
    workspaceId: ws, memberId: MEMBER, page: 'home', question: 'How many visits this month?', clientTurnId: id, title: 'q', ...(backup ? { backup } : {}),
  }));
  const sent: Array<Record<string, unknown>> = [];
  const door = fakeToolDoor({ cvl_kpi: { ok: true, payload: { evidence: 'measured', window: { from: '2026-10-01', to: '2026-10-30' }, kpis: { sessions: { state: 'ok', value: 520, display: '520' } } } } });
  const handlers = askWorkerHandlers({ OPENROUTER_API_KEY: 'test-key' }, d, { door, now: () => new Date('2026-10-31T09:00:00Z'), fetchImpl: openRouter(sent) });
  for (let i = 0; i < 5; i += 1) if ((await as('cvl_ask_worker', () => runOnce(d, `backup-${id}`, handlers))) === 'idle') break;
  const rows = await d.query<{ model_requested: string }>(`select model_requested from vendor_calls where action_id = $1 order by id`, [turnId]);
  return { sent, rows: rows.map((r) => r.model_requested) };
}

describe('a turn on its lane\'s backup', () => {
  it('backup on the turn: every call asks the lane\'s backup with no reasoning effort, and vendor_calls names it', async () => {
    const { sent, rows } = await runTurn('b-on', true);
    const backup = ASK_LANES.why.backup;
    expect(backup).toBe('anthropic/claude-sonnet-5.5');
    expect(sent.length).toBeGreaterThan(0);
    for (const b of sent) {
      expect(b.model).toBe(backup);
      expect(b).not.toHaveProperty('reasoning');
    }
    expect(rows.length).toBe(sent.length);
    expect(new Set(rows)).toEqual(new Set([backup]));
  });

  it('no backup on the turn: the lane\'s pick, as before', async () => {
    const { sent, rows } = await runTurn('b-off');
    expect(new Set(sent.map((b) => b.model))).toEqual(new Set([ASK_LANES.why.model]));
    expect(new Set(rows)).toEqual(new Set([ASK_LANES.why.model]));
  });
});

describe('the switch is one site\'s', () => {
  it('the flag name is the workspace\'s own, never a global switch', () => {
    const a = '11111111-1111-4111-8111-111111111111', b = '22222222-2222-4222-8222-222222222222';
    expect(askBackupFlag(a)).toBe('ask_backup_ws_11111111111141118111111111111111');
    expect(askBackupFlag(a)).not.toBe(askBackupFlag(b));
    expect(askBackupFlag(a)).not.toBe(askSiteFlag(a));
  });
  it('an id that is not a whole workspace id reads no flag', async () => {
    expect(await askBackupOnFor('', d)).toBe(false);
    expect(await askBackupOnFor('*', d)).toBe(false);
  });
});
