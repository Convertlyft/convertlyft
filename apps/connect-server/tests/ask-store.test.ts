import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../lib/connections-store.ts';
import {
  ASK_TURN_STATUSES,
  archiveConversation,
  askSpendToday,
  findSharedTurn,
  findTurnShare,
  finishTurn,
  listConversations,
  openConversation,
  priorQuestions,
  readThread,
  renameConversation,
  setFeedback,
  setShareToken,
  startTurn,
} from '../lib/ask-store.ts';
import { searchConversations } from '../lib/ask-search.ts';

/**
 * SAVED CONVERSATIONS. Ask stopped being a question box the moment answers
 * survived a reload, and this is the table that does it.
 *
 * Over a REAL migrated schema (pglite), so the status vocabulary asserted here
 * is the one migration 0122's CHECK constraint actually permits rather than a
 * string a mock agreed to.
 *
 * The workspace scoping is asserted rather than assumed: this service writes to
 * the production database, and a thread leaking across workspaces would be one
 * site's numbers shown under another site's name.
 */

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let otherWs: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('ask store', 'https://shop.example')).workspace_id;
  otherWs = (await db.createWorkspace('somebody else')).workspace_id;
});

afterAll(async () => {
  await db.close();
});

describe('conversations', () => {
  it('opens one, titled from the question, and lists it', async () => {
    const id = await openConversation(driver, ws, 'Where do people drop out of checkout?');
    const rows = await listConversations(driver, ws);
    expect(rows.map((r) => r.id)).toContain(id);
    expect(rows.find((r) => r.id === id)?.title).toBe('Where do people drop out of checkout?');
  });

  it('never shows another workspace its threads', async () => {
    const mine = await openConversation(driver, ws, 'mine');
    const theirs = await openConversation(driver, otherWs, 'theirs');
    expect((await listConversations(driver, ws)).map((r) => r.id)).toContain(mine);
    expect((await listConversations(driver, ws)).map((r) => r.id)).not.toContain(theirs);
    // A thread read with the wrong workspace is empty, not somebody else's.
    expect(await readThread(driver, ws, theirs)).toEqual([]);
  });

  it('lists newest activity first', async () => {
    const older = await openConversation(driver, ws, 'older');
    const newer = await openConversation(driver, ws, 'newer');
    const turn = await startTurn(driver, ws, older, 'a question');
    await finishTurn(driver, turn, {
      status: 'ready',
      answer: 'an answer',
      citations: [],
      toolsUsed: [],
      costUsd: null,
      firstTokenMs: 12,
      refusal: null,
      mode: 'model',
      cannotMeasure: [],
    });
    const ids = (await listConversations(driver, ws)).map((r) => r.id);
    expect(ids.indexOf(older)).toBeLessThan(ids.indexOf(newer));
  });

  it('renames and archives in place, and an archived thread leaves the list', async () => {
    const id = await openConversation(driver, ws, 'first name');
    await renameConversation(driver, ws, id, 'second name');
    expect((await listConversations(driver, ws)).find((r) => r.id === id)?.title).toBe('second name');
    await archiveConversation(driver, ws, id);
    expect((await listConversations(driver, ws)).map((r) => r.id)).not.toContain(id);
  });
});

describe('turns', () => {
  it('starts streaming, then records what actually happened', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'How many sessions?');
    const streaming = await readThread(driver, ws, conversation);
    expect(streaming[0]?.status).toBe('streaming');
    expect(streaming[0]?.answer).toBe('');

    await finishTurn(driver, turn, {
      status: 'ready',
      answer: 'You had 1,204 sessions.',
      citations: [{ id: 'kpi.sessions', value: '1,204', unit: 'count', label: 'Sessions', evidence: 'measured', tool: 'cvl_kpi' }],
      toolsUsed: ['cvl_kpi'],
      costUsd: 0.0123,
      firstTokenMs: 640,
      refusal: null,
      mode: 'model',
      cannotMeasure: [],
    });
    const done = await readThread(driver, ws, conversation);
    expect(done[0]?.status).toBe('ready');
    expect(done[0]?.answer).toBe('You had 1,204 sessions.');
    expect(done[0]?.cost_usd).toBe(0.0123);
    expect(done[0]?.first_token_ms).toBe(640);
    expect(done[0]?.citations[0]?.id).toBe('kpi.sessions');
  });

  it('keeps turns in the order they were asked', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const one = await startTurn(driver, ws, conversation, 'first');
    const two = await startTurn(driver, ws, conversation, 'second');
    expect(one).not.toBe(two);
    expect((await readThread(driver, ws, conversation)).map((t) => t.question)).toEqual([
      'first',
      'second',
    ]);
  });

  /**
   * A STOPPED STREAM COSTS AN UNKNOWN AMOUNT, AND THE COLUMN SAYS SO.
   *
   * OpenRouter reports spend only in the final chunk of a stream, so a turn the
   * owner stopped has no cost figure at all. Writing 0 there would under-report
   * real spend into the very gate meant to stop it. NULL is the honest value
   * and the on-screen line says the word "unknown".
   */
  it('records a stopped turn with an unknown cost, never zero', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'stop me');
    await finishTurn(driver, turn, {
      status: 'stopped',
      answer: 'half a sen',
      citations: [],
      toolsUsed: [],
      costUsd: null,
      firstTokenMs: 300,
      refusal: null,
      mode: 'model',
      cannotMeasure: [],
    });
    const row = (await readThread(driver, ws, conversation))[0];
    expect(row?.status).toBe('stopped');
    expect(row?.cost_usd).toBeNull();
  });

  it('refuses a status the schema does not carry', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'q');
    await expect(
      finishTurn(driver, turn, {
        // Deliberately outside the vocabulary — the CHECK constraint is the gate.
        status: 'finished' as never,
        answer: 'x',
        citations: [],
        toolsUsed: [],
        costUsd: null,
        firstTokenMs: null,
        refusal: null,
        mode: 'model',
        cannotMeasure: [],
      }),
    ).rejects.toThrow();
  });

  it('publishes exactly the statuses the schema permits', () => {
    expect([...ASK_TURN_STATUSES]).toEqual([
      'streaming',
      'ready',
      'stopped',
      'refused',
      'truncated',
      'failed',
    ]);
  });
});

/**
 * ONE LEDGER, TWO TABLES.
 *
 * Ask's spend lands in `ask_turns.cost_usd` and the nightly operator's lands in
 * `operator_runs.cost_usd`, and both are judged against the SAME
 * `workspaces.operator_daily_cost_cap_usd`. A gate that summed only one of them
 * would silently double the cap. This is Ask's half of that sum.
 */
describe('the day of spend Ask itself has done', () => {
  it('sums only this workspace, only today, and treats a null as unknown rather than zero', async () => {
    const fresh = (await db.createWorkspace('spend')).workspace_id;
    const conversation = await openConversation(driver, fresh, 'q');
    const today = new Date().toISOString().slice(0, 10);
    expect(await askSpendToday(driver, fresh, today)).toBe(0);

    const paid = await startTurn(driver, fresh, conversation, 'q');
    await finishTurn(driver, paid, {
      status: 'ready',
      answer: 'a',
      citations: [],
      toolsUsed: [],
      costUsd: 0.25,
      firstTokenMs: 10,
      refusal: null,
      mode: 'model',
      cannotMeasure: [],
    });
    const stopped = await startTurn(driver, fresh, conversation, 'q');
    await finishTurn(driver, stopped, {
      status: 'stopped',
      answer: '',
      citations: [],
      toolsUsed: [],
      costUsd: null,
      firstTokenMs: null,
      refusal: null,
      mode: 'model',
      cannotMeasure: [],
    });

    expect(await askSpendToday(driver, fresh, today)).toBe(0.25);
    expect(await askSpendToday(driver, ws, today)).not.toBe(0.25);
    expect(await askSpendToday(driver, fresh, '2020-01-01')).toBe(0);
  });
});

/**
 * THE LIMITS ARE PART OF THE ANSWER, SO THEY ARE PART OF THE ROW.
 *
 * Ask refuses to publish a figure it cannot measure and says why instead —
 * "the event that marks a conversion has never arrived", "we have nothing from
 * this site before 2026-08-08". That sentence rode the live frames and nothing
 * else, so reopening the thread a day later showed the same answer with the
 * limit gone: an answer about an absence, reading as if nothing were missing,
 * in the version an owner is most likely to reread before deciding something.
 *
 * STORED AS WRITTEN, NEVER RECOMPUTED. What was true at the turn is what the
 * turn keeps. If that event starts arriving next week the old answer must
 * still say it never had — reading the coverage again on open would rewrite
 * history quietly, which is the same defect wearing a different coat.
 */
describe('what a turn could not measure, kept with the turn', () => {
  const LIMIT =
    'We cannot measure conversions on this site. The event that marks one has never arrived.';

  it('carries its limits back out of a reopened thread, word for word', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'what is my conversion rate?');
    await finishTurn(driver, turn, {
      status: 'ready',
      answer: 'You had 1,057 sessions.',
      citations: [],
      toolsUsed: ['cvl_kpi'],
      costUsd: 0.002,
      firstTokenMs: 400,
      refusal: null,
      mode: 'model',
      cannotMeasure: [LIMIT],
    });
    expect((await readThread(driver, ws, conversation))[0]?.cannot_measure).toEqual([LIMIT]);
  });

  it('leaves a turn that had none clean, rather than inventing one', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'how many sessions?');
    await finishTurn(driver, turn, {
      status: 'ready',
      answer: 'You had 2 sessions.',
      citations: [],
      toolsUsed: ['cvl_kpi'],
      costUsd: 0.002,
      firstTokenMs: 400,
      refusal: null,
      mode: 'model',
      cannotMeasure: [],
    });
    expect((await readThread(driver, ws, conversation))[0]?.cannot_measure).toEqual([]);
  });

  /**
   * A ROW WRITTEN BEFORE THE COLUMN EXISTED HAS NO RECORD OF ITS LIMITS, and
   * that is exactly what NULL means here — the same distinction `cost_usd`
   * already draws between "nothing" and "unknown". It reads back as an empty
   * list because there is nothing honest to show, and it must not throw.
   */
  it('reads an old row that predates the column without crashing or fabricating', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'asked last month');
    await driver.query(`update ask_turns set cannot_measure = null where id = $1`, [turn]);
    const row = (await readThread(driver, ws, conversation))[0];
    expect(row?.cannot_measure).toEqual([]);
    expect(row?.question).toBe('asked last month');
  });
});

/**
 * THE CHAT (0142). A turn keeps the shape of its answer — where each citation
 * sat (`parts`), what ran while it was written (`steps`), what the person might
 * ask next (`related`) — plus a thumb and a share token. All five columns are
 * additive and nullable: an old row reads back as empty lists and nulls, never
 * as a claim nobody made.
 */
describe('the chat columns', () => {
  const base = {
    status: 'ready' as const,
    citations: [],
    toolsUsed: ['cvl_kpi'],
    costUsd: 0.001,
    firstTokenMs: 200,
    refusal: null,
    mode: 'model' as const,
    cannotMeasure: [],
  };

  it('writes parts, steps and related, and reads them back with feedback and share_token empty', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'how many sessions?');
    const parts = [
      { t: 'text' as const, s: 'You had ' },
      { t: 'cite' as const, id: 'kpi.sessions', s: '1,204' },
      { t: 'text' as const, s: ' sessions.' },
    ];
    const steps = [{ id: 'route', label: 'Thinking', state: 'done' as const, ms: 12 }];
    const related = ['I use the default checkout'];
    await finishTurn(driver, turn, { ...base, answer: 'You had 1,204 sessions.', parts, steps, related });
    const row = (await readThread(driver, ws, conversation))[0];
    expect(row?.parts).toEqual(parts);
    expect(row?.steps).toEqual(steps);
    expect(row?.related).toEqual(related);
    expect(row?.feedback).toBeNull();
    expect(row?.share_token).toBeNull();
  });

  it('defaults the three lists to empty when a writer passes none', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'q');
    await finishTurn(driver, turn, { ...base, answer: 'a' });
    const row = (await readThread(driver, ws, conversation))[0];
    expect(row?.parts).toEqual([]);
    expect(row?.steps).toEqual([]);
    expect(row?.related).toEqual([]);
  });

  it('reads a row written before the columns existed as empty lists', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'old');
    await finishTurn(driver, turn, { ...base, answer: 'a' });
    await driver.query(`update ask_turns set parts = null, steps = null, related = null where id = $1`, [turn]);
    const row = (await readThread(driver, ws, conversation))[0];
    expect(row?.parts).toEqual([]);
    expect(row?.steps).toEqual([]);
    expect(row?.related).toEqual([]);
  });

  it('records a member\'s Helpful / Not helpful, clears it with 0, and touches nothing in another workspace', async () => {
    const member = '00000000-0000-4000-8000-00000000f664';
    await db.createAuthUser(member, 'feedback-store@example.com', null);
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'q');
    await finishTurn(driver, turn, { ...base, answer: 'a' });
    const shown = async (viewer: string | null = member) => (await readThread(driver, ws, conversation, viewer))[0]?.feedback;
    expect(await setFeedback(driver, ws, turn, member, 1)).toBe(true);
    expect(await shown()).toBe(1);
    expect(await shown(null)).toBeNull(); // nobody's view: no member's press
    expect(await setFeedback(driver, ws, turn, member, -1)).toBe(true);
    expect(await shown()).toBe(-1);
    expect(await setFeedback(driver, ws, turn, member, 0)).toBe(true);
    expect(await shown()).toBeNull();
    expect(await setFeedback(driver, otherWs, turn, member, 1)).toBe(false);
  });

  it('shares only a finished turn of its own workspace, and revokes with null', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'q');
    // Still streaming: nothing to share yet.
    expect(await setShareToken(driver, ws, turn, 'abcDEF123456')).toBe(0);
    await finishTurn(driver, turn, { ...base, answer: 'a' });
    expect(await setShareToken(driver, otherWs, turn, 'abcDEF123456')).toBe(0);
    expect(await setShareToken(driver, ws, turn, 'abcDEF123456')).toBe(1);
    expect((await readThread(driver, ws, conversation))[0]?.share_token).toBe('abcDEF123456');
    expect(await setShareToken(driver, ws, turn, null)).toBe(1);
    expect((await readThread(driver, ws, conversation))[0]?.share_token).toBeNull();
  });

  it('shares a truncated turn too, and refuses a refused one', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const cut = await startTurn(driver, ws, conversation, 'q');
    await finishTurn(driver, cut, { ...base, status: 'truncated', answer: 'a' });
    expect(await setShareToken(driver, ws, cut, 'AAAAAAAAAAA1')).toBe(1);
    const refused = await startTurn(driver, ws, conversation, 'q');
    await finishTurn(driver, refused, { ...base, status: 'refused', answer: '', refusal: 'no' });
    expect(await setShareToken(driver, ws, refused, 'AAAAAAAAAAA2')).toBe(0);
  });

  it('holds the token to twelve base62 characters, unique across the table', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const one = await startTurn(driver, ws, conversation, 'q');
    const two = await startTurn(driver, ws, conversation, 'q');
    await finishTurn(driver, one, { ...base, answer: 'a' });
    await finishTurn(driver, two, { ...base, answer: 'b' });
    await expect(setShareToken(driver, ws, one, 'too-short')).rejects.toThrow();
    await expect(setShareToken(driver, ws, one, 'has a space!')).rejects.toThrow();
    expect(await setShareToken(driver, ws, one, 'ZZZZZZZZZZZ9')).toBe(1);
    await expect(setShareToken(driver, ws, two, 'ZZZZZZZZZZZ9')).rejects.toThrow();
  });

  it('tells the share route what state a turn is in, scoped to the workspace', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turn = await startTurn(driver, ws, conversation, 'q');
    expect(await findTurnShare(driver, ws, turn)).toEqual({ status: 'streaming', share_token: null });
    await finishTurn(driver, turn, { ...base, answer: 'a' });
    await setShareToken(driver, ws, turn, 'lookMeUp0001');
    expect(await findTurnShare(driver, ws, turn)).toEqual({ status: 'ready', share_token: 'lookMeUp0001' });
    expect(await findTurnShare(driver, otherWs, turn)).toBeNull();
  });

  it('resolves a shared token to the turn, its site, and the questions before it', async () => {
    const conversation = await openConversation(driver, ws, 'first');
    const first = await startTurn(driver, ws, conversation, 'first question');
    await finishTurn(driver, first, { ...base, answer: 'first answer' });
    const second = await startTurn(driver, ws, conversation, 'second question');
    const parts = [{ t: 'text' as const, s: 'second answer' }];
    await finishTurn(driver, second, { ...base, answer: 'second answer', parts });
    await setShareToken(driver, ws, second, 'shareToken01');

    const shared = await findSharedTurn(driver, 'shareToken01');
    expect(shared).toEqual({
      question: 'second question',
      answer: 'second answer',
      parts,
      citations: [],
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/),
      workspace_name: 'ask store',
      site_url: 'https://shop.example',
      conversation_id: conversation,
      position: 1,
    });
    expect(await priorQuestions(driver, conversation, 1)).toEqual(['first question']);
    expect(await priorQuestions(driver, conversation, 0)).toEqual([]);
    expect(await findSharedTurn(driver, 'nobodyHasIt1')).toBeNull();
    // Revoked is gone from the public side the same instant.
    await setShareToken(driver, ws, second, null);
    expect(await findSharedTurn(driver, 'shareToken01')).toBeNull();
  });
});

/**
 * T5.1 — FINDING A THREAD YOU REMEMBER HAVING.
 *
 * `listConversations` had no text predicate, no cursor and no offset, capped at
 * 200. Past 200 threads an older conversation was unreachable through the API
 * at all — not slow, not paginated, unreachable.
 *
 * RUNG ONE, AND THAT IS A MEASURED DECISION, NOT A SHORTCUT. The ladder in
 * `JARVIS-BASELINE.md §3` is SQL, then trigram, then vectors above two hundred
 * rows. Measured 2026-09-07: 167 turns across 109 conversations. The first rung
 * is not yet left, so this is ordered SQL and nothing more.
 *
 * THE QUERY IS A LITERAL PHRASE. `strpos` and not `like`, so `%`, `_` and every
 * other pattern character is an ordinary character that matches itself. There
 * is no escaping to get wrong, because there is no pattern language to escape
 * into.
 */
describe('searching your own conversations', () => {
  let hay: string;
  beforeAll(async () => {
    hay = (await db.createWorkspace('search me', 'https://search.example')).workspace_id;
    const checkout = await openConversation(driver, hay, 'Where do people drop out of checkout?');
    const pricing = await openConversation(driver, hay, 'Is the pricing page working?');
    const odd = await openConversation(driver, hay, 'A 100% literal_match test');
    const turn = await startTurn(driver, hay, pricing, 'why is nobody clicking the pricing CTA?');
    await finishTurn(driver, turn, {
      status: 'ready',
      answer: 'The button sits below the fold on a phone.',
      citations: [],
      toolsUsed: [],
      costUsd: null,
      firstTokenMs: null,
      refusal: null,
      mode: 'model',
      cannotMeasure: [],
    });
    // A thread in another workspace that would match every query below.
    await openConversation(driver, ws, 'checkout pricing literal_match');
    expect([checkout, pricing, odd].every(Boolean)).toBe(true);
  });

  it('matches a title, case-insensitively, and never another workspace', async () => {
    const { conversations } = await searchConversations(driver, hay, 'CHECKOUT');
    expect(conversations.map((c) => c.title)).toEqual(['Where do people drop out of checkout?']);
  });

  it('treats the query as a literal phrase, not as pattern syntax', async () => {
    // `%` matches a per-cent sign. Under LIKE this would match everything.
    expect((await searchConversations(driver, hay, '100%')).conversations).toHaveLength(1);
    // `_` matches an underscore, not any single character.
    expect((await searchConversations(driver, hay, 'literal_match')).conversations).toHaveLength(1);
    expect((await searchConversations(driver, hay, 'literalxmatch')).conversations).toHaveLength(0);
  });

  it('does not read the turns unless it is asked to', async () => {
    // The word appears only in a turn's answer, never in a title.
    expect((await searchConversations(driver, hay, 'below the fold')).conversations).toHaveLength(0);
    const deep = await searchConversations(driver, hay, 'below the fold', { deep: true });
    expect(deep.conversations.map((c) => c.title)).toEqual(['Is the pricing page working?']);
  });

  it('finds a thread by what was asked in it, not only by its title', async () => {
    const deep = await searchConversations(driver, hay, 'nobody clicking', { deep: true });
    expect(deep.conversations.map((c) => c.title)).toEqual(['Is the pricing page working?']);
  });

  it('an empty query matches nothing, rather than matching everything', async () => {
    expect((await searchConversations(driver, hay, '')).conversations).toEqual([]);
    expect((await searchConversations(driver, hay, '   ')).conversations).toEqual([]);
  });

  it('caps the result and says it capped, without handing out an offset', async () => {
    const many = (await db.createWorkspace('lots of threads')).workspace_id;
    for (let i = 0; i < 5; i += 1) await openConversation(driver, many, `report number ${i}`);
    const narrow = await searchConversations(driver, many, 'report', { limit: 3 });
    expect(narrow.conversations).toHaveLength(3);
    expect(narrow.capped).toBe(true);
    // No cursor, no offset, nothing a caller could page itself through.
    expect(Object.keys(narrow).sort()).toEqual(['capped', 'conversations']);
    const wide = await searchConversations(driver, many, 'report', { limit: 50 });
    expect(wide.conversations).toHaveLength(5);
    expect(wide.capped).toBe(false);
  });
});
