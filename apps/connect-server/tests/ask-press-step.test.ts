import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { openDriver, type PgDriver } from '../../../packages/db/src/driver';
import { createWorkspace } from '../../../packages/db/src/seed';
import { argsDigest, writesOf } from '../../../packages/db/src/ask-tool-gate';
import type { CredentialStore } from '../../../packages/db/src/ask-step-credential';
import { ASK_PRESS } from '../../../packages/db/src/owner-words';
import { pressStep } from '../lib/ask-press-step';
import { askWorkerHandlers, stepDoorDeps } from '../lib/ask-loop-worker';
import { cancelTurn, claimNextStep, readSteps } from '../../../packages/db/src/ask-runner';

/**
 * CVL-770 item 5 (S24) S3a: the press step on ask-worker, against 0560's own functions (record → press → lease → the
 * handler's mint, its one door call, its finish). The door is a fake fetch: what reaches the live door is S2's (the
 * .archive 770 tests); here, what the worker sends and how each answer settles the press.
 */
const ROLES = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
`;
const FUNNEL = { name: 'Pricing to sign-up', steps: [{ event: 'pageview', path: '/pricing' }, { event: 'signup' }] };
const DIGEST = argsDigest('cvl_create_funnel', FUNNEL);
const LIVE = { ASK_PRESS_LIVE: '1', ASK_MCP_URL: 'http://127.0.0.1:9' };

let d: PgDriver;
beforeAll(async () => {
  d = await openDriver({ memory: true, beforeMigrations: (x) => x.exec(ROLES) });
}, 180_000);
afterAll(async () => {
  await d.close();
});

async function as<T>(role: string, fn: () => Promise<T>): Promise<T> {
  await d.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    await d.exec('reset role');
  }
}
/** The worker's own connection (cvl_ask_worker), as ask-worker runs. `after` runs after a query naming `when`. */
const worker = (after?: { when: string; run: () => Promise<void> }): CredentialStore => ({
  async query<T>(sql: string, params?: unknown[]) {
    const rows = await as('cvl_ask_worker', () => d.query<T>(sql, params));
    if (after && sql.includes(after.when)) await after.run();
    return rows;
  },
});

/** A pressed card on a site, its apply step leased to w2 (attempt 1). */
async function pressed(args: Record<string, unknown> = FUNNEL, lease = true) {
  const ws = (await createWorkspace(d, `s-${randomUUID().slice(0, 8)}.example`)).workspace_id;
  const member = randomUUID();
  await d.exec(`insert into auth.users (id, email) values ($1, $2)`, [member, `${member}@example.com`]);
  await d.exec(`insert into workspace_members (workspace_id, user_id, email, role, rights) values ($1, $2, $3, 'member', $4)`,
    [ws, member, `${member}@example.com`, ['ai_spend', 'experiments']]);
  const [conv] = await d.query<{ id: string }>(`insert into ask_conversations (workspace_id, title) values ($1, 't') returning id`, [ws]);
  const [turn] = await d.query<{ id: string }>(`insert into ask_turns (conversation_id, workspace_id, position, question, run_state, member_id)
    values ($1, $2, 0, 'Create a funnel', 'running', $3) returning id`, [conv!.id, ws, member]);
  const [step] = await d.query<{ id: string }>(`insert into ask_steps (turn_id, workspace_id, step_no, kind, status, lease_owner, lease_until, attempt, started_at)
    values ($1, $2, 1, 'question', 'running', 'w1', now() + interval '5 minutes', 1, now()) returning id`, [turn!.id, ws]);
  const [rec] = await as('cvl_ask_worker', () => d.query<{ card_id: string }>(
    `select * from ask_record_press_card($1, 'w1', 1, 1, 'cvl_create_funnel', $2::jsonb, $3, $4::jsonb, 'always')`,
    [step!.id, JSON.stringify(args), argsDigest('cvl_create_funnel', args), JSON.stringify(writesOf(args))]));
  const [p] = await as('cvl_dashboard', () => d.query<{ code: string; apply_turn_id: string }>(
    `select * from ask_press_card($1, $2, $3, 'Apply: the new funnel', $4)`, [rec!.card_id, member, argsDigest('cvl_create_funnel', args), 'b'.repeat(64)]));
  expect(p!.code).toBe('ok');
  const [apply] = await d.query<{ id: string }>(`select id from ask_steps where turn_id = $1`, [p!.apply_turn_id]);
  if (!lease) return { ws, member, conv: conv!.id, turn: turn!.id, card: rec!.card_id, applyTurn: p!.apply_turn_id, applyStep: apply!.id };
  await d.exec(`update ask_turns set run_state = 'running' where id = $1`, [p!.apply_turn_id]);
  await d.exec(`update ask_steps set status = 'running', lease_owner = 'w2', lease_until = now() + interval '5 minutes', attempt = 1,
                  started_at = now() where id = $1`, [apply!.id]);
  return { ws, member, conv: conv!.id, turn: turn!.id, card: rec!.card_id, applyTurn: p!.apply_turn_id, applyStep: apply!.id };
}

const cardOf = async (id: string) => (await d.query<{ state: string; result_code: string | null; writes: unknown; spent_at: unknown }>(
  `select state, result_code, writes, spent_at from ask_presses where id = $1`, [id]))[0]!;
const liveTokens = async (card: string) => (await d.query<{ n: number }>(
  `select count(*)::int as n from api_tokens where ask_press_id = $1 and revoked_at is null`, [card]))[0]!.n;

/** A fake live door: records each request; answers `status` and `body`. */
function door(status = 200, body: unknown = { jsonrpc: '2.0', id: 1, result: { structuredContent: { funnel: { id: 'f1', steps: 2 } } } }) {
  const calls: Array<{ url: string; auth: string; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url, auth: String((init.headers as Record<string, string>).authorization), body: JSON.parse(String(init.body)) });
    if (status === 0) throw new TypeError('connect ECONNREFUSED');
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

async function run(f: Awaited<ReturnType<typeof pressed>>, env: Record<string, string>, fetchImpl: typeof fetch, store = worker(), attempt = 1, owner = 'w2') {
  const step = { id: f.applyStep, turn_id: f.applyTurn, workspace_id: f.ws, kind: 'press', input: { card_id: f.card } } as never;
  const ctx = { lease: { stepId: f.applyStep, leaseOwner: owner, attempt }, authority: { ok: true, workspaceId: f.ws } as never, signal: new AbortController().signal };
  return pressStep(env, store, { fetchImpl })(step, ctx as never);
}

describe('CVL-770 S3a: the press step', () => {

  // CVL-770 S24 (#2245's review, story 4): the apply turn's step line is ASK_PRESS.applyStep (GLOSSARY: "the apply
  // turn's step line"). P2's fixture showed it; the server never wrote it (0560 queues the step with no label, and every
  // exit settled visible: null). Written ONLY at settle and only when applied: the pane keeps a label once it has shown
  // it (askPaneRunner merge: shown text is never rewritten) and ticks every finished step Done, so a label noted while
  // the change ran would end "✓ Done Applying…" on a refused press. While it runs, the card itself says Applying….
  it('the apply step says "Applying the new funnel" once applied, and never before or on any other end', async () => {
    const label = ASK_PRESS.applyStep.replace('{change}', 'the new funnel');
    const visibleOf = async (id: string) => (await d.query<{ visible: unknown }>(`select visible from ask_steps where id = $1`, [id]))[0]!.visible;
    const f = await pressed();
    let during: unknown = 'not read';
    const { fetchImpl: answer } = door();
    const fetchImpl = (async (url: string, init: RequestInit) => { during = await visibleOf(f.applyStep); return answer(url, init); }) as typeof fetch;
    const r = await run(f, LIVE, fetchImpl);
    expect(during, 'while the change is out: no label yet (the pane would keep it)').toBeNull();
    expect([r.answer, r.visible]).toEqual([ASK_PRESS.applied.replace('{change}', 'the new funnel'), { label }]);
    const notApplied: Array<[string, () => Promise<{ visible: unknown }>]> = [
      ['press_off', async () => run(await pressed(), { ASK_MCP_URL: LIVE.ASK_MCP_URL }, door().fetchImpl)],
      ['refused by the door', async () => run(await pressed(), LIVE, door(403, { jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'missing_scope' } }).fetchImpl)],
      ['the door unreached', async () => run(await pressed(), LIVE, door(0).fetchImpl)],
    ];
    for (const [why, go] of notApplied) expect((await go()).visible, why).toBeNull();
  });

  it('ASK_PRESS_LIVE unset: refused press_off, nothing minted, nothing sent', async () => {
    const f = await pressed();
    const { calls, fetchImpl } = door();
    const r = await run(f, { ASK_MCP_URL: LIVE.ASK_MCP_URL }, fetchImpl);
    expect([r.outcome, r.answer]).toEqual(['ok', ASK_PRESS.pressOff]);
    expect(calls).toHaveLength(0);
    expect(await cardOf(f.card)).toMatchObject({ state: 'refused', result_code: 'press_off' });
    expect((await d.query<{ n: number }>(`select count(*)::int as n from api_tokens where ask_press_id = $1`, [f.card]))[0]!.n).toBe(0);
  });

  it('live: exactly one call, the card’s tool and args on its press token; applied, the token revoked', async () => {
    const f = await pressed();
    const { calls, fetchImpl } = door();
    const r = await run(f, LIVE, fetchImpl);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`http://127.0.0.1:9/mcp/w/${f.ws}`);
    expect(calls[0]!.auth).toMatch(/^Bearer cvl_pat_[0-9a-f]{12}_[0-9a-f]{64}$/);
    expect(calls[0]!.body).toMatchObject({ method: 'tools/call', params: { name: 'cvl_create_funnel', arguments: FUNNEL } });
    expect(r.answer).toBe(ASK_PRESS.applied.replace('{change}', 'the new funnel'));
    expect(await cardOf(f.card)).toMatchObject({ state: 'applied', result_code: null });
    expect(await liveTokens(f.card)).toBe(0);
  });

  it('a refusal from the door (a 4xx) or the tool settles refused with its code; a seat code reads noSeat', async () => {
    const a = await pressed();
    const r1 = await run(a, LIVE, door(403, { error: 'workspace owner role required', code: 'owner_role_required' }).fetchImpl);
    expect([r1.answer, (await cardOf(a.card)).state, (await cardOf(a.card)).result_code]).toEqual([ASK_PRESS.noSeat, 'refused', 'owner_role_required']);
    const b = await pressed();
    const r2 = await run(b, LIVE, door(200, { result: { isError: true, structuredContent: { code: 'funnel_input' } } }).fetchImpl);
    expect([r2.answer, (await cardOf(b.card)).state, (await cardOf(b.card)).result_code]).toEqual([ASK_PRESS.refused, 'refused', 'funnel_input']);
  });

  it('the door unreached or a 5xx: unknown, what the card showed kept, the token revoked', async () => {
    for (const status of [0, 502]) {
      const f = await pressed();
      const r = await run(f, LIVE, door(status, { error: 'bad gateway' }).fetchImpl);
      expect([status, r.answer]).toEqual([status, ASK_PRESS.unknown.replace('{place}', ASK_PRESS.place.cvl_create_funnel)]);
      expect(await cardOf(f.card)).toMatchObject({ state: 'unknown', writes: writesOf(FUNNEL) });
      expect(await liveTokens(f.card)).toBe(0);
    }
  });

  it('Stop before the mint: cancelled, nothing minted or sent; Stop after the mint: cancelled, nothing sent', async () => {
    const a = await pressed();
    await d.exec(`update ask_turns set run_state = 'cancelled' where id = $1`, [a.applyTurn]);
    const d1 = door();
    expect((await run(a, LIVE, d1.fetchImpl)).answer).toBe(ASK_PRESS.stopped);
    expect([d1.calls.length, (await cardOf(a.card)).state]).toEqual([0, 'cancelled']);
    const b = await pressed();
    const d2 = door();
    const stopAfterMint = worker({ when: 'ask_mint_press_credential', run: () => d.exec(`update ask_turns set run_state = 'cancelled' where id = $1`, [b.applyTurn]) });
    expect((await run(b, LIVE, d2.fetchImpl, stopAfterMint)).answer).toBe(ASK_PRESS.stopped);
    expect([d2.calls.length, (await cardOf(b.card)).state, await liveTokens(b.card)]).toEqual([0, 'cancelled', 0]);
  });

  it('M3: a stored row whose args no longer give its digest or its writes is refused card_mismatch, nothing sent', async () => {
    const f = await pressed();
    await d.exec('alter table ask_presses disable trigger ask_press_moves_forward');
    await d.exec(`update ask_presses set args = jsonb_set(args, '{name}', '"Something else"') where id = $1`, [f.card]);
    await d.exec('alter table ask_presses enable trigger ask_press_moves_forward');
    const { calls, fetchImpl } = door();
    expect((await run(f, LIVE, fetchImpl)).answer).toBe(ASK_PRESS.refused);
    expect([calls.length, (await cardOf(f.card)).result_code, await liveTokens(f.card)]).toEqual([0, 'card_mismatch', 0]);
  });

  it('a worker that died after the mint: attempt 2 is told already_sent and finishes unknown, sending nothing again', async () => {
    const f = await pressed();
    await as('cvl_ask_worker', () => d.query(`select * from ask_mint_press_credential($1, 'w2', 1, 'aaaaaaaaaaaa', $2)`, [f.applyStep, 'c'.repeat(64)]));
    await d.exec(`update ask_steps set lease_owner = 'w3', attempt = 2, lease_until = now() + interval '5 minutes' where id = $1`, [f.applyStep]);
    const { calls, fetchImpl } = door();
    const r = await run(f, LIVE, fetchImpl, worker(), 2, 'w3');
    expect([calls.length, r.answer]).toEqual([0, ASK_PRESS.unknown.replace('{place}', ASK_PRESS.place.anyChange)]);
    expect(await cardOf(f.card)).toMatchObject({ state: 'unknown', result_code: 'already_sent' });
  });

  // Orch's security pass (M4 deviation from design §3.7): Stop on a pressed card cannot update ask_presses (no grant). Its
  // queued press step is cancelled instead, so the card stays `pressed` with nothing that can lease or mint it.
  it('Stop on a pressed card: its press step is never claimed, can never mint, and pressing again replays the same apply', async () => {
    const f = await pressed(FUNNEL, false);
    expect(await cancelTurn(d, f.applyTurn)).toBe('cancelled');
    const claimed = await claimNextStep(d, 'w9');
    expect(claimed?.id === f.applyStep).toBe(false);
    const [m] = await as('cvl_ask_worker', () => d.query<{ refused: string | null }>(
      `select refused from ask_mint_press_credential($1, 'w2', 1, 'dddddddddddd', $2)`, [f.applyStep, 'c'.repeat(64)]));
    expect(m!.refused).not.toBeNull();
    expect((await d.query<{ n: number }>(`select count(*)::int as n from api_tokens where ask_press_id = $1`, [f.card]))[0]!.n).toBe(0);
    expect((await cardOf(f.card)).state).toBe('pressed');
    const turns = async () => (await d.query<{ n: number }>(`select count(*)::int as n from ask_turns where conversation_id = $1`, [f.conv]))[0]!.n;
    const before = await turns();
    const [again] = await as('cvl_dashboard', () => d.query<{ code: string; apply_turn_id: string }>(
      `select * from ask_press_card($1, $2, $3, 'Apply: the new funnel', $4)`, [f.card, f.member, DIGEST, 'b'.repeat(64)]));
    expect([again!.code, again!.apply_turn_id]).toEqual(['replay', f.applyTurn]);
    expect(await turns()).toBe(before);
    const read = (await as('cvl_dashboard', () => readSteps(d, f.applyTurn, 0, f.member)))!;
    expect(read.cards.map((c) => [c.state, c.result_code])).toEqual([['cancelled', 'stopped']]);
  });

  it('the steps read: each turn’s cards, display columns only (never args), pressed_by_me for the reader alone', async () => {
    const f = await pressed();
    await run(f, LIVE, door().fetchImpl);
    for (const turn of [f.turn, f.applyTurn]) {
      const read = (await as('cvl_dashboard', () => readSteps(d, turn, 0, f.member)))!;
      expect(read.cards).toHaveLength(1);
      const c = read.cards[0]!;
      expect(Object.keys(c).sort()).toEqual(['apply_turn_id', 'args_digest', 'finished_at', 'id', 'pressed_at', 'pressed_by_me', 'proposed_at',
        'result_code', 'state', 'tool', 'turn_id', 'why', 'writes']);
      expect(c).toMatchObject({ id: f.card, turn_id: f.turn, apply_turn_id: f.applyTurn, tool: 'cvl_create_funnel', args_digest: DIGEST, why: 'always',
        state: 'applied', result_code: null, pressed_by_me: true });
      expect(c.proposed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    const other = (await as('cvl_dashboard', () => readSteps(d, f.turn, 0, randomUUID())))!;
    expect(other.cards[0]!.pressed_by_me).toBe(false);
  });

  it('ask-worker runs press steps: its handlers include press beside the loop’s', () => {
    const handlers = askWorkerHandlers({ OPENROUTER_API_KEY: 'k' }, d);
    expect(typeof handlers.press).toBe('function');
    expect(Object.keys(handlers)).toEqual(expect.arrayContaining(['question', 'loop', 'press']));
  });

  // Orch's pass on #2158 (MEDIUM 1): "not applied" only for a refusal known to come before the tool ran.
  it('an answer that may follow a write is unknown, never refused: a cut-off 200, a JSON-RPC -32603, a 404, a 429', async () => {
    const answers: Array<[number, unknown]> = [
      [200, '{"jsonrpc":"2.0","id":1,"res'],
      [200, { jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'Internal error' } }],
      [404, { error: 'not found' }],
      [429, { error: 'limit' }],
    ];
    for (const [status, body] of answers) {
      const f = await pressed();
      const r = await run(f, LIVE, door(status, body).fetchImpl);
      expect([JSON.stringify(body).slice(0, 40), r.answer]).toEqual([JSON.stringify(body).slice(0, 40), ASK_PRESS.unknown.replace('{place}', ASK_PRESS.place.cvl_create_funnel)]);
      expect(await cardOf(f.card)).toMatchObject({ state: 'unknown', writes: writesOf(FUNNEL) });
    }
  });

  it('a JSON-RPC refusal of the call itself (unknown_tool, invalid_arguments) is refused with its own code', async () => {
    for (const code of ['unknown_tool', 'invalid_arguments']) {
      const f = await pressed();
      const r = await run(f, LIVE, door(200, { jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'no', data: { code } } }).fetchImpl);
      expect([code, r.answer, (await cardOf(f.card)).state, (await cardOf(f.card)).result_code]).toEqual([code, ASK_PRESS.refused, 'refused', code]);
    }
  });

  it('a later attempt finding the card already final re-settles nothing and never says it was not applied', async () => {
    const f = await pressed();
    await run(f, LIVE, door().fetchImpl);
    expect((await cardOf(f.card)).state).toBe('applied');
    await d.exec(`update ask_steps set lease_owner = 'w3', attempt = 2, lease_until = now() + interval '5 minutes' where id = $1`, [f.applyStep]);
    const again = door();
    const r = await run(f, LIVE, again.fetchImpl, worker(), 2, 'w3');
    expect([again.calls.length, r.answer]).toEqual([0, ASK_PRESS.unknown.replace('{place}', ASK_PRESS.place.anyChange)]);
    expect((await cardOf(f.card)).state).toBe('applied');
  });

  // Orch's pass on #2158 (MEDIUM 2): a throw still settles the press.
  it('a throw before the mint settles refused (worker_error); after the mint, unknown with the token revoked; both fail the step', async () => {
    const throwing = (when: (sql: string, n: number) => boolean): CredentialStore => {
      let n = 0;
      return {
        async query<T>(sql: string, params?: unknown[]) {
          if (sql.includes('select run_state from ask_turns') && when(sql, ++n)) throw new Error('the pooler dropped the connection');
          return as('cvl_ask_worker', () => d.query<T>(sql, params));
        },
      };
    };
    const a = await pressed();
    await expect(run(a, LIVE, door().fetchImpl, throwing((_, n) => n === 1))).rejects.toThrow(/pooler/);
    expect(await cardOf(a.card)).toMatchObject({ state: 'refused', result_code: 'worker_error' });
    const b = await pressed();
    const sent = door();
    await expect(run(b, LIVE, sent.fetchImpl, throwing((_, n) => n === 2))).rejects.toThrow(/pooler/);
    expect([sent.calls.length, (await cardOf(b.card)).state, (await cardOf(b.card)).result_code, await liveTokens(b.card)]).toEqual([0, 'unknown', 'worker_error', 0]);
  });

  it('the read shows a card still applying under a failed apply turn as unknown, never applying forever', async () => {
    const f = await pressed();
    await as('cvl_ask_worker', () => d.query(`select * from ask_mint_press_credential($1, 'w2', 1, 'eeeeeeeeeeee', $2)`, [f.applyStep, 'c'.repeat(64)]));
    expect((await cardOf(f.card)).state).toBe('applying');
    await d.exec(`update ask_turns set run_state = 'failed' where id = $1`, [f.applyTurn]);
    const read = (await as('cvl_dashboard', () => readSteps(d, f.applyTurn, 0, f.member)))!;
    expect(read.cards.map((c) => [c.state, c.result_code])).toEqual([['unknown', 'worker_error']]);
  });

  // Orch's pass on #2158 (MEDIUM 3): M3's other half, the writes the card showed.
  it('M3: stored writes that no longer match the stored args (digest intact) are refused card_mismatch, nothing sent', async () => {
    const f = await pressed();
    await d.exec('alter table ask_presses disable trigger ask_press_moves_forward');
    await d.exec(`update ask_presses set writes = jsonb_set(writes, '{0,text}', '"Something else"') where id = $1`, [f.card]);
    await d.exec('alter table ask_presses enable trigger ask_press_moves_forward');
    const { calls, fetchImpl } = door();
    expect((await run(f, LIVE, fetchImpl)).answer).toBe(ASK_PRESS.refused);
    expect([calls.length, (await cardOf(f.card)).result_code]).toEqual([0, 'card_mismatch']);
  });

  // CVL-770 S24 (S3b, M7): only a turn whose first step said Apply is on gives its door a card recorder.
  it('the step door records cards only for a press turn (state.press), never otherwise', () => {
    const ctx = { lease: { stepId: randomUUID(), leaseOwner: 'w1', attempt: 1 }, authority: { ok: true, workspaceId: randomUUID() } as never, signal: new AbortController().signal };
    const base = { question: 'Make a funnel', messages: [] } as never;
    expect(stepDoorDeps(LIVE, worker(), ctx as never, { ...(base as object), press: true } as never)?.recordCard).toBeTypeOf('function');
    expect(stepDoorDeps(LIVE, worker(), ctx as never, base)?.recordCard).toBeUndefined();
  });

  // Orch's pass on #2159 (MEDIUM 2 ii): a stranger's text read AFTER the card was made still warns on it.
  it('the read says untrusted when the conversation read a stranger’s text after the card, or carries an untimed mark', async () => {
    const whyOf = async (f: Awaited<ReturnType<typeof pressed>>) =>
      (await as('cvl_dashboard', () => readSteps(d, f.turn, 0, f.member)))!.cards[0]!.why;
    const a = await pressed(FUNNEL, false);
    expect(await whyOf(a)).toBe('always');
    await d.exec(`update ask_turns set untrusted_at = (select proposed_at from ask_presses where id = $1) - interval '1 minute' where id = $2`, [a.card, a.turn]);
    expect(await whyOf(a)).toBe('always');
    await d.exec(`update ask_turns set untrusted_at = (select proposed_at from ask_presses where id = $1) + interval '1 second' where id = $2`, [a.card, a.turn]);
    expect(await whyOf(a)).toBe('untrusted');
    const b = await pressed(FUNNEL, false);
    await d.exec(`update ask_turns set untrusted = true, untrusted_at = null where id = $1`, [b.turn]);
    expect(await whyOf(b)).toBe('untrusted');
  });
});

