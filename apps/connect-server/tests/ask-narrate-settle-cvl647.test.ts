/**
 * CVL-647 AC3 (owner, 3 Nov: real bills can drift above the pinned table): a streamed answer that ends with no cost
 * figure (stopped, or cut off before its final chunk) but with its generation id is settled from OpenRouter's own
 * record of that generation (GET /generation?id=), never estimated. The settle runs in the background: the caller (and
 * so what the person sees after a Stop) never waits for it. Its one vendor_calls row is written when the record answers,
 * or with the cost unknown, as before, once SETTLE_CAP_MS has passed. A record whose id or model is not this call's is
 * not this call's cost.
 *
 * Not the Ask runner: its loop calls are not streamed (ask-chat.ts), so a stopped call never learns its generation id.
 * The daily key-usage drift check covers those.
 */
import { describe, expect, it, vi } from 'vitest';
import { narrateAsk } from '../lib/ask-narrate.ts';
import { settleGeneration } from '../lib/openrouter-generation.ts';

const ID = 'gen-1762500000-abc';
const MODEL = 'openai/gpt-5-2025-08-07';
const record = (over: Record<string, unknown> = {}) => new Response(JSON.stringify({ data: { id: ID, model: MODEL, total_cost: 0.0123, ...over } }), { status: 200 });
const notYet = () => new Response(JSON.stringify({ error: { message: 'Generation not found' } }), { status: 404 });
const fast = { capMs: 200, backoffMs: [5, 5, 5, 5] };

describe('settleGeneration: the cost OpenRouter recorded for one generation, or null', () => {
  it('found at once: its total_cost', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => { urls.push(String(url)); return record(); }) as typeof fetch;
    expect(await settleGeneration({ key: 'k', fetchImpl, id: ID, model: MODEL, ...fast })).toBe(0.0123);
    expect(urls).toEqual([`https://openrouter.ai/api/v1/generation?id=${ID}`]);
  });

  it('not ready yet (404), then found: its total_cost', async () => {
    let n = 0;
    const fetchImpl = (async () => (++n < 3 ? notYet() : record())) as typeof fetch;
    expect(await settleGeneration({ key: 'k', fetchImpl, id: ID, model: MODEL, ...fast })).toBe(0.0123);
    expect(n).toBe(3);
  });

  it('never found within the cap: null, and it stops asking at the cap', async () => {
    const started = Date.now();
    const fetchImpl = (async () => notYet()) as typeof fetch;
    expect(await settleGeneration({ key: 'k', fetchImpl, id: ID, model: MODEL, capMs: 60, backoffMs: [5, 5, 5, 5, 5, 5, 5, 5] })).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('a request that hangs past the cap: null at the cap', async () => {
    const started = Date.now();
    const fetchImpl = ((_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    })) as typeof fetch;
    expect(await settleGeneration({ key: 'k', fetchImpl, id: ID, model: MODEL, capMs: 50, backoffMs: [5] })).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it.each([
    ['another generation\'s id', { id: 'gen-other' }],
    ['another model', { model: 'anthropic/claude-x' }],
    ['no total_cost', { total_cost: null }],
    ['a negative total_cost', { total_cost: -1 }],
  ])('a record with %s is not this call\'s cost: null', async (_, over) => {
    const fetchImpl = (async () => record(over)) as typeof fetch;
    expect(await settleGeneration({ key: 'k', fetchImpl, id: ID, model: MODEL, ...fast })).toBeNull();
  });
});

const sse = (lines: string[]) => new ReadableStream({
  start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(`${l}\n`)); c.close(); },
});
const frame = (content: string) => `data: ${JSON.stringify({ id: ID, model: MODEL, choices: [{ delta: { content } }] })}`;
const options = (fetchImpl: typeof fetch, onVendorCall: (f: unknown) => Promise<void>, signal?: AbortSignal) =>
  ({ key: 'k', fetchImpl, spine: 's', brief: 'b', question: 'q', history: [], signal, onVendorCall });

describe('narrateAsk: a stopped stream is settled in the background, once', () => {
  it('Stop returns at once while the record is pending; then one row, with the recorded cost', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const controller = new AbortController();
    let release!: () => void;
    const pending = new Promise<void>((r) => { release = r; });
    let served = 0;
    let generationCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('/generation')) { generationCalls += 1; await pending; return record(); }
      return new Response(new ReadableStream({
        pull(c) {
          served += 1;
          if (served === 1) { c.enqueue(new TextEncoder().encode(`${frame('one ')}\n`)); return; }
          controller.abort();
          c.enqueue(new TextEncoder().encode(`${frame('two ')}\n`));
        },
      }), { status: 200 });
    }) as typeof fetch;

    const result = await narrateAsk(options(fetchImpl, async (f) => { seen.push(f as Record<string, unknown>); }, controller.signal), () => {});

    expect(result.aborted).toBe(true);
    expect(seen).toEqual([]);
    release();
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    expect(seen[0]).toMatchObject({ status: 'aborted', vendorRequestId: ID, costUsd: 0.0123, costSource: 'vendor' });
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toHaveLength(1);
    expect(generationCalls).toBe(1);
  });

  it('a finished stream carries its own cost: no record is asked for', async () => {
    const seen: Array<Record<string, unknown>> = [];
    let generationCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('/generation')) { generationCalls += 1; return record(); }
      return new Response(sse([frame('hi'), `data: ${JSON.stringify({ id: ID, model: MODEL, choices: [{ delta: {}, finish_reason: 'stop' }], usage: { cost: 0.002 } })}`, 'data: [DONE]']), { status: 200 });
    }) as typeof fetch;
    await narrateAsk(options(fetchImpl, async (f) => { seen.push(f as Record<string, unknown>); }), () => {});
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ status: 'ok', costUsd: 0.002 });
    expect(generationCalls).toBe(0);
  });

  it('stopped before any frame: no generation id, so one row with the cost unknown, at once', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const controller = new AbortController();
    controller.abort();
    let generationCalls = 0;
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('/generation')) generationCalls += 1;
      return new Response(sse([frame('x')]), { status: 200 });
    }) as typeof fetch;
    await narrateAsk(options(fetchImpl, async (f) => { seen.push(f as Record<string, unknown>); }, controller.signal), () => {});
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ status: 'aborted', costUsd: null });
    expect(generationCalls).toBe(0);
  });
});
