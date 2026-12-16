import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { createRelatedSplitter, parseRelated } from '../lib/ask-related.ts';
import { parseNotes } from '../lib/ask-related.ts';
import { JWT_SECRET, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * THE RELATED TAIL (DESIGN.md D5): stripped from the stream BEFORE the gate,
 * sent as its own frame after the answer, stored on the row.
 *
 * The property that matters is the second half of the route test: the
 * follow-ups carry digits, and the answer is still `ready`. Fed to the gate
 * they would have withheld the whole answer for a numeral nobody claimed.
 */

/** Everything the splitter forwards for a sequence of chunks, plus its end. */
function run(chunks: string[]) {
  const splitter = createRelatedSplitter();
  const forwarded = chunks.map((c) => splitter.push(c)).join('');
  const end = splitter.end();
  return { forwarded: forwarded + end.rest, items: end.items };
}

describe('createRelatedSplitter', () => {
  it('splits a marker that straddles two chunks and keeps the digit-bearing line', () => {
    const out = run(['The tag is sending.\n\nRELA', 'TED:\n- Which 3 pages lost rank?']);
    expect(out.forwarded).toBe('The tag is sending.');
    expect(out.items).toEqual(['Which 3 pages lost rank?']);
  });

  it('flushes a held partial prefix as text when the stream ends without the marker', () => {
    const out = run(['Fix the checkout form OR', ' the REL']);
    expect(out.forwarded).toBe('Fix the checkout form OR the REL');
    expect(out.items).toEqual([]);
  });

  it('forwards nothing after the marker, and never more than three items', () => {
    const splitter = createRelatedSplitter();
    expect(splitter.push('Answer.\nRELATED:\n')).toBe('Answer.');
    expect(splitter.push('- one\n- two\n')).toBe('');
    expect(splitter.push('- three\n- four\n')).toBe('');
    // `notes` joined the shape on 2026-09-13 (T3.3): the same held tail now
    // carries what the turn may keep, after the follow-ups. Empty here.
    expect(splitter.end()).toEqual({ rest: '', items: ['one', 'two', 'three'], notes: [] });
  });

  it('keeps only non-empty "- " lines, trimmed and capped in length', () => {
    expect(parseRelated('\n- \n  - I use Shop Pay  \nnot a bullet\n- ' + 'x'.repeat(161) + '\n')).toEqual([
      'I use Shop Pay',
    ]);
  });

  it('holds a trailing word that could still become the marker, then releases it', () => {
    const splitter = createRelatedSplitter();
    // The whitespace before the candidate is held with it, so a marker the
    // model put on its own line leaves no stray newline behind.
    expect(splitter.push('so R')).toBe('so');
    expect(splitter.push('ead more')).toBe(' Read more');
    expect(splitter.end()).toEqual({ rest: '', items: [], notes: [] });
  });
});

/* ------------------------------------------------------------------------ */
/* Through the route                                                         */
/* ------------------------------------------------------------------------ */

const ENV = {
  // Ask is switched off unless the deployment says otherwise
  // (packages/db/src/ask-switch.ts); this suite exercises it switched on.
  CVL_ASK_ENABLED: '1',
  PREVIEW_BASE_URL: 'http://localhost:3000',
  OPENROUTER_API_KEY: 'test-key',
  SUPABASE_JWT_SECRET: JWT_SECRET,
};

let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;
let server: Server;
let base: string;
let owner: Principal;
const authed: Record<string, string> = { 'content-type': 'application/json' };

let stream: string[] = [];
let routeReply = '{"tools":[{"name":"cvl_install_verify","args":{}}]}';
const encoder = new TextEncoder();
const delta = (text: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`;
const finish = (reason: string) =>
  `data: ${JSON.stringify({ choices: [{ finish_reason: reason }], usage: { cost: 0.001 } })}`;

const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  if (body.stream !== true) {
    return new Response(JSON.stringify({ choices: [{ message: { content: routeReply } }], usage: { cost: 0.0001 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new Response(
    new ReadableStream({
      start(c) {
        for (const line of stream) c.enqueue(encoder.encode(`${line}\n`));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );
}) as unknown as typeof fetch;

const frames = (text: string): Array<{ event: string; data: Record<string, unknown> }> =>
  [...text.matchAll(/^event: (\w+)\ndata: (.*)$/gm)].map((m) => ({ event: m[1]!, data: JSON.parse(m[2]!) }));

const streamed = async (question: string) => {
  const res = await fetch(`${base}/connect/ask/turn`, {
    method: 'POST',
    headers: { ...authed, accept: 'text/event-stream' },
    body: JSON.stringify({ ws, question }),
  });
  return frames(await res.text());
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('ask related', 'https://shop.example')).workspace_id;
  owner = await seedPrincipal(db, 'owner@example.com');
  await grant(db, ws, owner, 'owner');
  authed.cookie = owner.cookie;
  server = createConnectServer({ env: ENV, store: driver, fetchImpl });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(() => {
  routeReply = '{"tools":[{"name":"cvl_install_verify","args":{}}]}';
});

describe('the related frame', () => {
  it('strips the block from the answer, sends it as a frame, and stores it on the row', async () => {
    stream = [
      delta('The tag is sending: {{install.installed}}.\n\nRELA'),
      delta('TED:\n- Which 3 pages lost rank?\n- I use the default checkout'),
      delta(' with Shop Pay\n- Show me the last 7 days\n'),
      finish('stop'),
      'data: [DONE]',
    ];
    const all = await streamed('is the tag sending?');
    const done = all[all.length - 1]!;
    expect(done.event).toBe('done');
    expect(done.data.status).toBe('ready');
    expect(done.data.answer).toBe('The tag is sending: not sending yet.');
    const related = all.find((f) => f.event === 'related');
    const items = ['Which 3 pages lost rank?', 'I use the default checkout with Shop Pay', 'Show me the last 7 days'];
    expect(related?.data.items).toEqual(items);
    expect(done.data.related).toEqual(items);
    // After the answer's last frame, before done.
    expect(all.indexOf(related!)).toBeGreaterThan(all.findIndex((f) => f.event === 'citation'));
    // No digit from the block ever reached the paint.
    expect(all.filter((f) => f.event === 'text').map((f) => f.data.text).join('')).not.toMatch(/\d/);

    const thread = (await (
      await fetch(`${base}/connect/ask/thread?ws=${ws}&id=${done.data.conversation_id}`, { headers: authed })
    ).json()) as { turns: Array<{ related: string[]; answer: string }> };
    expect(thread.turns[0]?.related).toEqual(items);
    expect(thread.turns[0]?.answer).toBe('The tag is sending: not sending yet.');
  });

  it('offers none on a stream that ran out of room', async () => {
    stream = [delta('The tag is sending: {{install.installed}}.\nRELATED:\n- Which 3'), finish('length'), 'data: [DONE]'];
    const all = await streamed('is the tag sending?');
    const done = all[all.length - 1]!.data;
    expect(done.status).toBe('truncated');
    expect(done.related).toEqual([]);
    expect(all.find((f) => f.event === 'related')?.data.items).toEqual([]);
  });

  it('sends no related frame on a conversational turn', async () => {
    routeReply = '{"tools":[],"skills":[]}';
    stream = [delta('Hello!\nRELATED:\n- Show me my site'), finish('stop'), 'data: [DONE]'];
    const all = await streamed('hi');
    expect(all.find((f) => f.event === 'related')).toBeUndefined();
    const done = all[all.length - 1]!.data;
    expect(done.status).toBe('ready');
    expect(done.answer).toBe('Hello!');
    expect(done.related).toEqual([]);
  });
});

/**
 * T3.3 — THE NOTES SLOT rides the same held tail as the follow-ups. Never
 * painted, never gated; validated later by `ask-notes.ts`. The follow-ups stop
 * where the notes begin, so a note line cannot leak in as a fourth RELATED.
 */
describe('the notes slot', () => {
  it('parses kind, statement and an optional cite off the tail, after the follow-ups', () => {
    const s = createRelatedSplitter();
    s.push('Sessions were {{kpi.sessions}}.\n\nRELATED:\n- Why?\n- Which pages?\n- Since when?\nNOTES:\n');
    s.push('- finding | The tag is not installed. | cite: {{install.installed}}\n- preference | Weekly summaries, not daily.\n');
    const end = s.end();
    expect(end.items).toEqual(['Why?', 'Which pages?', 'Since when?']);
    expect(end.notes).toEqual([
      { kind: 'finding', statement: 'The tag is not installed.', cite: 'install.installed' },
      { kind: 'preference', statement: 'Weekly summaries, not daily.', cite: null },
    ]);
  });

  it('a notes line never becomes a follow-up, and a tail with no marker has no notes', () => {
    expect(parseRelated('- a\n- b\nNOTES:\n- decision | c')).toEqual(['a', 'b']);
    expect(parseNotes('- a\n- b')).toEqual([]);
    expect(createRelatedSplitter().end().notes).toEqual([]);
  });

  it('caps at three and drops a line with no statement', () => {
    const notes = parseNotes('NOTES:\n- decision | one\n- decision |\n- decision | two\n- decision | three\n- decision | four');
    expect(notes.map((n) => n.statement)).toEqual(['one', 'two', 'three']);
  });
});
