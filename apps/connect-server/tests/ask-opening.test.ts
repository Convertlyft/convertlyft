import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type http from 'node:http';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import { executeTurn } from '../lib/ask-turn.ts';
import { handleTurn } from '../lib/ask-door.ts';
import { sink } from '../lib/ask-stream.ts';
import { renderCitation, type Citation, type CitationPayload } from '../lib/ask-gate.ts';
import { READINGS_ON_FRAME, sheetReadings } from '../lib/ask-citations.ts';
import { ROUTE_STATUS } from '../lib/ask-copy.ts';
import type { PgDriver } from '../lib/connections-store.ts';

/**
 * WHAT THE PAGE IS TOLD, AND WHEN.
 *
 * Measured on staging over ten turns, 2026-08-31: NOTHING reached the wire for
 * the first 1.64 to 4.21 seconds of a turn (median 1.68s), because opening the
 * thread, reading it back, recording the turn and summing the day's ledger all
 * ran before the first frame. And the readings pane stayed empty for the whole
 * of the narration's time to first token — a median 8.7 seconds of dead air
 * between the write step opening and the first word — because a reading only
 * reached the page when the model happened to QUOTE it.
 *
 * Both are ordering, not speed. This file pins the two orderings:
 *
 *   1. The first frame leaves before the database is touched.
 *   2. The readings the turn took reach the page the moment they exist, on the
 *      `meta` frame, not when a sentence mentions one.
 *
 * Nothing here is a new measurement. The rows on `meta.readings` are the same
 * sheet rows the citation gate resolves from, with the same values.
 */

const ENV = { OPENROUTER_API_KEY: 'test-key' };

let db: ConvertlyftDb;
let driver: PgDriver;
/** A workspace with room on its ceiling. */
let ws: string;
/** A workspace whose day is already spent. */
let capped: string;

/** What the routing call replies with, set per test. */
let routeReply = '{"tools":[{"name":"cvl_recall","args":{}}],"skills":[]}';
/** What the narration streams back. Fixed per test, never a real call. */
let narration = 'Nothing to report.';
/** Every prompt the narration call was handed — the brief among them, which is
 *  the only place the WHOLE sheet is visible from outside the turn. */
let prompts: string[] = [];

const encoder = new TextEncoder();
const sse = (lines: string[]): Response =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const line of lines) c.enqueue(encoder.encode(`${line}\n`));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

const fetchImpl = (async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  if (url.includes('openrouter')) {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    if (body.stream === true) {
      prompts = (body.messages as Array<{ content: string }>).map((m) => m.content);
      return sse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: narration } }] })}`,
        `data: ${JSON.stringify({ choices: [{ finish_reason: 'stop' }], usage: { cost: 0.0001 } })}`,
        'data: [DONE]',
      ]);
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: routeReply } }], usage: { cost: 0.0001 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }
  throw new Error(`unexpected fetch: ${url}`);
}) as unknown as typeof fetch;

/** A response nobody is listening to; `sink` collects the frames either way. */
function silent(): http.ServerResponse {
  return { writableEnded: true, destroyed: false, writeHead() {}, write() {}, end() {} } as unknown as http.ServerResponse;
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * it was entered. This is the claim's only honest shape: a test of the finished
 * frame list cannot tell "sent first" from "sent before the store was touched".
 */
function recording(out: ReturnType<typeof sink>): { at: number[]; store: PgDriver } {
  const at: number[] = [];
  const note = (): void => {
    at.push(out.frames.length);
  };
  return {
    at,
    store: {
      query: (sql: string, params?: unknown[]) => {
        note();
        return driver.query(sql, params);
      },
      exec: (sql: string, params?: unknown[]) => {
        note();
        return driver.exec(sql, params);
      },
      transaction: (fn: (tx: PgDriver) => Promise<unknown>) => {
        note();
        return driver.transaction(fn);
      },
    } as unknown as PgDriver,
  };
}

async function run(
  workspace: string,
  question: string,
  store: PgDriver = driver,
): Promise<{ frames: Array<{ event: string; data: unknown }>; payload: Record<string, unknown> }> {
  const out = sink(silent(), false);
  const outcome = await executeTurn(
    { env: ENV, store, fetchImpl },
    { ws: workspace, question, conversationId: null, surface: null, context: null },
    out,
  );
  if (outcome.kind !== 'answered') throw new Error(`expected an answered turn, got ${outcome.kind}`);
  return { frames: out.frames, payload: outcome.payload };
}

const metaOf = (frames: Array<{ event: string; data: unknown }>): Record<string, unknown> =>
  frames.find((f) => f.event === 'meta')?.data as Record<string, unknown>;

/** Every row of the citation sheet, read from the brief the model was given —
 *  the sheet's own line format, `{{id}} = value — label (evidence, from tool)`.
 *  The brief is the only place the WHOLE sheet is visible from outside the turn,
 *  which is what makes it the right thing to hold the frame against. */
const sheetRows = (): Array<{ id: string; tool: string }> =>
  [...prompts.join('\n').matchAll(/^\{\{([\w.]+)\}\} = .*\((?:measured|indexed|modelled), from (\w+)/gm)].map((m) => ({
    id: m[1] as string,
    tool: m[2] as string,
  }));

/** The sheet as the frame is meant to carry it: one row per reading, round the
 *  readings, in the sheet's own order within each, stopping at the bound. */
const expectedOrder = (rows: Array<{ id: string; tool: string }>, cap = READINGS_ON_FRAME): string[] => {
  const lanes = new Map<string, string[]>();
  for (const r of rows) lanes.set(r.tool, [...(lanes.get(r.tool) ?? []), r.id]);
  const out: string[] = [];
  const all = [...lanes.values()];
  for (let depth = 0; depth < Math.max(0, ...all.map((l) => l.length)) && out.length < cap; depth += 1) {
    for (const lane of all) {
      if (lane[depth] !== undefined) out.push(lane[depth] as string);
      if (out.length === cap) break;
    }
  }
  return out;
};

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('room on the ceiling', 'https://room.example')).workspace_id;
  capped = (await db.createWorkspace('at the ceiling', 'https://capped.example')).workspace_id;
  await driver.query(`update workspaces set operator_daily_cost_cap_usd = 1 where id = $1`, [capped]);
  await driver.query(
    `insert into operator_runs (workspace_id, run_date, run_type, status, cost_usd)
     values ($1, current_date, 'seo_nightly_digest', 'published', 1.50)`,
    [capped],
  );
});

afterAll(async () => {
  await db.close();
});

beforeEach(() => {
  routeReply = '{"tools":[{"name":"cvl_recall","args":{}}],"skills":[]}';
  narration = 'Nothing to report.';
  prompts = [];
});

describe('the first frame leaves before the database is touched', () => {
  it('one frame is already on the wire when the store is first entered', async () => {
    const out = sink(silent(), false);
    const { at, store } = recording(out);
    const outcome = await executeTurn(
      { env: ENV, store, fetchImpl },
      { ws, question: 'how is the site doing?', conversationId: null, surface: null, context: null },
      out,
    );
    if (outcome.kind !== 'answered') throw new Error(`expected an answered turn, got ${outcome.kind}`);
    expect(at.length, 'the turn made no store call at all').toBeGreaterThan(0);
    // Exactly one: the opening status, sent before `openConversation` runs.
    expect(at[0]).toBe(1);
    expect(out.frames[0]).toEqual({ event: 'status', data: { text: ROUTE_STATUS } });
  });

  it('names what is being worked out — the opening frame is not a generic word', async () => {
    const { frames } = await run(ws, 'how is the site doing?');
    expect((frames[0]?.data as { text: string }).text).toBe('Working out which readings answer this…');
    expect(JSON.stringify(frames[0])).not.toMatch(/thinking/i);
  });
});

/**
 * A GATE THAT REFUSES STILL ENDS THE WAY A REFUSAL ENDS. Sending a status line
 * before the ledger is read is only safe because nothing about the refusal
 * moved: no model is called, and the frames still finish `refused` then `done`.
 */
describe('a turn refused by the daily ceiling', () => {
  it('opens with the status line and still ends refused, then done', async () => {
    const { frames, payload } = await run(capped, 'and now?');
    const events = frames.map((f) => f.event);
    expect(events[0]).toBe('status');
    expect(events.slice(-2)).toEqual(['refused', 'done']);
    expect(payload.status).toBe('refused');
    // CVL-446 #7: the refusal names today's limit for paid search data, never a dollar ceiling.
    expect(String(payload.refusal)).toMatch(/today’s limit|today's limit/i);
    expect(String(payload.refusal)).not.toMatch(/\$\d/);
    // Nothing was sent to the model: the gate still stands in front of the spend.
    expect(prompts).toEqual([]);
  });
});

describe('the readings arrive when they are read, not when they are quoted', () => {
  it('meta.readings carries every row of the sheet, with the values the gate later emits', async () => {
    routeReply = '{"tools":[{"name":"cvl_recall","args":{}},{"name":"cvl_kpi","args":{}}],"skills":[]}';
    narration = 'What is on file here: {{recall.total}}.';
    const { frames } = await run(ws, 'how is the site doing?');
    const readings = metaOf(frames).readings as Array<Record<string, unknown>>;
    const rows = sheetRows();
    expect(rows.length, 'the sheet held nothing to send').toBeGreaterThan(1);
    // The sheet's own rows — not the ones the answer reached for — bounded and
    // ordered as `sheetReadings` promises.
    expect(readings.map((r) => r.id)).toEqual(expectedOrder(rows));

    const cited = frames.filter((f) => f.event === 'citation').map((f) => f.data as Record<string, unknown>);
    expect(cited).toHaveLength(1);
    // The sheet is larger than what the answer quoted, which is the whole point:
    // the page shows what was read, not what the sentence happened to mention.
    expect(readings.length).toBeGreaterThan(cited.length);

    const quoted = cited[0] as { id: string; text: string; label: string; evidence: string; tool: string; window: string | null };
    const same = readings.find((r) => r.id === quoted.id) as Record<string, unknown>;
    expect(same).toBeTruthy();
    expect(same).toMatchObject({
      id: quoted.id,
      label: quoted.label,
      evidence: quoted.evidence,
      tool: quoted.tool,
      window: quoted.window,
    });
    // The same value, rendered by the same renderer the gate uses — a page that
    // paints the reading early cannot paint a different figure than the gate.
    expect(renderCitation(same as unknown as Citation)).toBe(quoted.text);
    expect(same.text).toBe(quoted.text);
  });

  it('a conversational turn carries an empty readings array', async () => {
    routeReply = '{"tools":[],"skills":[]}';
    narration = 'Hello.';
    const { frames } = await run(ws, 'hi there');
    expect(metaOf(frames).readings).toEqual([]);
    // And no reading step was ever opened for it.
    expect(frames.filter((f) => f.event === 'step').map((f) => (f.data as { id: string }).id)).toEqual(['route', 'route']);
  });

  /**
   * A LEDGER NOBODY CAN READ IS NOT EVIDENCE. Counted from `METRICS`: the
   * four-reading floor alone declares up to 47 citable rows on a workspace with
   * data in it, and a full turn up to 139. The frame carries a readable
   * preview of them; the brief, the gate and the `citation` frames still carry
   * every one.
   */
  describe('the preview is bounded', () => {
    const sheet = (tools: number, rowsEach: number): CitationPayload => {
      const map: CitationPayload = {};
      for (let t = 0; t < tools; t += 1) {
        for (let r = 0; r < rowsEach; r += 1) {
          const id = `t${t}.row${r}`;
          map[id] = {
            id,
            value: String(r),
            unit: r % 2 === 0 ? 'count' : 'percent',
            label: `row ${r} of reading ${t}`,
            evidence: 'measured',
            tool: `cvl_tool_${t}`,
            window: null,
          };
        }
      }
      return map;
    };

    it('caps the rows, and shows every reading before it shows any reading twice', () => {
      const full = sheet(4, 20);
      const rows = sheetReadings(full);
      expect(Object.keys(full)).toHaveLength(80);
      expect(rows).toHaveLength(READINGS_ON_FRAME);
      // One per reading, round the readings: the first four rows are the four
      // readings' first figures, and no reading appears twice before that.
      expect(rows.slice(0, 4).map((r) => r.tool)).toEqual(['cvl_tool_0', 'cvl_tool_1', 'cvl_tool_2', 'cvl_tool_3']);
      expect(rows.map((r) => r.id)).toEqual([
        't0.row0', 't1.row0', 't2.row0', 't3.row0',
        't0.row1', 't1.row1', 't2.row1', 't3.row1',
        't0.row2', 't1.row2', 't2.row2', 't3.row2',
      ]);
    });

    it('keeps a small sheet whole, and every kept row carries the sheet’s own values', () => {
      const small = sheet(2, 2);
      const rows = sheetReadings(small);
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        const source = small[row.id as string] as Citation;
        // The bound drops rows; it never edits one. A row on the frame and the
        // same row on a later `citation` frame cannot disagree.
        expect(row).toMatchObject({
          id: source.id,
          label: source.label,
          value: source.value,
          unit: source.unit,
          evidence: source.evidence,
          tool: source.tool,
          window: null,
        });
        expect(row.text).toBe(renderCitation(source));
      }
    });

    it('an empty sheet is an empty array, never a missing field', () => {
      expect(sheetReadings({})).toEqual([]);
    });
  });

  /**
   * THE FRAME GREW; THE ROW DID NOT. `meta.readings` is what a page needs while
   * it waits, and a reopened thread already carries the citations the answer
   * used. Storing the sheet as well would be a second copy of the same reading
   * with no reader.
   *
   * THE LIST IS A PIN, AND IT HAS MOVED THREE TIMES, each time with a migration.
   * `applied` and `proposals` (0153, 2026-09-13): the cards a turn painted,
   * so a reopened thread shows what changed and what was offered (expired).
   * `skills` (0150, 2026-09-13): the expertise packs were the only part of a
   * turn with no telemetry, streamed to the browser and dropped. `asked`
   * (0151, 2026-09-13): the one question a turn may put to the owner, and the
   * answer — the question verb that replaces a guess about which window was
   * meant. Both are different facts from the readings sheet, which is still
   * not stored and still has no reader. Anything else appearing here is the
   * regression this test is for: update the list only with the migration that
   * earned it.
   */
  it('the stored row grows no column', async () => {
    narration = 'Nothing to report.';
    const { payload } = await run(ws, 'how is the site doing?');
    const rows = await driver.query<Record<string, unknown>>(`select * from ask_turns where id = $1`, [
      payload.turn_id as string,
    ]);
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual([
      'answer',
      'applied',
      'asked',
      'cannot_measure',
      'citations',
      // CVL-644 (0529): the turn runner's four columns, NULL on every turn The Chat writes (this one).
      'client_turn_id',
      'conversation_id',
      'cost_usd',
      'created_at',
      // D13a (0158): where the question started. One column, one word, no figure.
      'entry',
      'feedback',
      'first_token_ms',
      'id',
      // CVL-648 (0534): who asked a runner turn, for its step credential; NULL on every turn The Chat writes (this one).
      'member_id',
      'mode',
      'page',
      'parts',
      'position',
      'proposals',
      'question',
      'refusal',
      'related',
      'run_error',
      'run_state',
      'share_token',
      'skills',
      'status',
      'steps',
      'tools_used',
      // SEC-02 (0339): this turn, or the thread before it, read a stranger's
      // text — what the next turn's write gate reads.
      'untrusted',
      // CVL-770 S24 (0560): when the conversation was marked untrusted, the press handler's carry; NULL on The Chat's turns.
      'untrusted_at',
      // D17 (0162): the ids this answer drew on, so the receipt can be
      // rendered without the answer quoting the notes back.
      'used_notes',
      'workspace_id',
    ]);
    const row = rows[0] as Record<string, unknown>;
    expect([row.client_turn_id, row.page, row.run_state, row.run_error]).toEqual([null, null, null, null]);
  });
});

/**
 * A STALE THREAD ID, ON THE STREAMING DOOR.
 *
 * The frames start before the thread is known to exist — that is the whole
 * point of the opening status line — so by the time the turn discovers the id
 * belongs to nobody, the response has already begun. Answering that with a
 * fresh `writeHead(404)` throws ERR_HTTP_HEADERS_SENT, and the person watching
 * gets a dead socket instead of a sentence. The stream says what happened and
 * ends; the JSON door, which has written nothing, still answers 404.
 */
describe('a thread id that does not exist', () => {
  /** A response that counts its own writeHead calls, as node does. */
  function strict(): http.ServerResponse & { headCalls: number; body: string } {
    const res = {
      headCalls: 0,
      body: '',
      writableEnded: false,
      destroyed: false,
      writeHead(this: { headCalls: number }) {
        this.headCalls += 1;
        if (this.headCalls > 1) throw new Error('ERR_HTTP_HEADERS_SENT');
      },
      write(chunk: string) {
        (this as unknown as { body: string }).body += chunk;
      },
      end(chunk?: string) {
        if (chunk) (this as unknown as { body: string }).body += chunk;
        (this as unknown as { writableEnded: boolean }).writableEnded = true;
      },
    };
    return res as unknown as http.ServerResponse & { headCalls: number; body: string };
  }

  const missing = '11111111-2222-3333-4444-555555555555';

  /** The dispatcher's own dependencies, with the role gate open. */
  const routeDeps = () =>
    ({
      env: ENV,
      store: driver,
      fetchImpl,
      readJson: async () => ({ ws, question: 'what changed?', conversationId: missing }),
      workspaceFrom: () => ws,
      requireRole: async () => ({ ok: true }) as const,
    }) as unknown as Parameters<typeof handleTurn>[3];

  it('ends the stream with a refusal rather than writing a second set of headers', async () => {
    const res = strict();
    const req = { headers: { accept: 'text/event-stream' } } as unknown as http.IncomingMessage;
    await handleTurn(req, res, new URL('http://x/connect/ask/turn'), routeDeps());
    expect(res.headCalls).toBe(1);
    expect(res.body).toMatch(/event: refused/);
    expect(res.body.trimEnd().endsWith('}')).toBe(true);
  });

  it('still answers 404 on the JSON door, which has written nothing', async () => {
    const res = strict();
    const req = { headers: { accept: 'application/json' } } as unknown as http.IncomingMessage;
    await handleTurn(req, res, new URL('http://x/connect/ask/turn'), routeDeps());
    expect(res.headCalls).toBe(1);
    expect(res.body).toContain('no_such_thread');
  });
});
