/**
 * CVL-647, prod check of #2324 (8 Nov): prod serves /connect/* from a Vercel function
 * (staging/api/connect/[provider].mjs), and Vercel freezes the function once it returns.
 * There is no waitUntil (telegram-bot.ts, 10-11: "a detached reply never ran on prod").
 *
 * #2324 settles a costless stream's cost in the background, so its one vendor_calls row was written after the
 * reply, i.e. after the freeze. The settle is now KEPT until that row is written, and the wrapper awaits
 * `settlesWritten`, which is bounded, before it returns.
 */
import { describe, expect, it } from 'vitest';
import { narrateAsk } from '../lib/ask-narrate.ts';
import * as gen from '../lib/openrouter-generation.ts';

const ID = 'gen-1762600000-kept';
const MODEL = 'openai/gpt-5-2025-08-07';
const frame = (content: string) => `data: ${JSON.stringify({ id: ID, model: MODEL, choices: [{ delta: { content } }] })}\n`;
const tick = () => new Promise((r) => setTimeout(r, 30));
const api = gen as unknown as {
  settlesWritten?: (capMs?: number) => Promise<void>;
  keepUntilWritten?: (p: Promise<unknown>, capMs?: number) => void;
};

describe('a background settle is kept until its row is written', () => {
  it('a stream cut off mid-way: settlesWritten waits for the settle and its row, then returns', async () => {
    expect(typeof api.settlesWritten).toBe('function');
    const seen: Array<Record<string, unknown>> = [];
    let release!: () => void;
    const recorded = new Promise<void>((r) => { release = r; });
    let served = 0;
    const fetchImpl = (async (url: string) => {
      if (String(url).includes('/generation')) {
        await recorded;
        return new Response(JSON.stringify({ data: { id: ID, model: MODEL, total_cost: 0.0042 } }), { status: 200 });
      }
      return new Response(new ReadableStream({
        pull(c) {
          served += 1;
          if (served === 1) { c.enqueue(new TextEncoder().encode(frame('one '))); return; }
          c.error(new Error('connection reset'));
        },
      }), { status: 200 });
    }) as typeof fetch;

    await expect(narrateAsk({ key: 'k', fetchImpl, spine: 's', brief: 'b', question: 'q', history: [],
      onVendorCall: async (f: unknown) => { seen.push(f as Record<string, unknown>); } } as never, () => {})).rejects.toThrow();

    let returned = false;
    const written = api.settlesWritten!().then(() => { returned = true; });
    await tick();
    expect(returned).toBe(false);
    expect(seen).toEqual([]);
    release();
    await written;
    // The row is written by the time settlesWritten returns, not later.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ status: 'transport', vendorRequestId: ID, costUsd: 0.0042, costSource: 'vendor' });
  });

  it('nothing pending: settlesWritten returns at once', async () => {
    const started = Date.now();
    await api.settlesWritten!();
    expect(Date.now() - started).toBeLessThan(50);
  });

  it('a settle that never finishes: settlesWritten returns at its cap', async () => {
    let end!: () => void;
    api.keepUntilWritten!(new Promise<void>((r) => { end = r; }));
    const started = Date.now();
    await api.settlesWritten!(40);
    expect(Date.now() - started).toBeLessThan(1000);
    end();
  }, 3_000);

  it('a kept write that never settles is let go at the cap: later waits do not run into it (review of #2369, LOW)', async () => {
    // A row write that hangs (pool exhausted, a connect that never answers) must not stay pending forever, or every
    // later request on that warm instance would wait out the full cap after its reply.
    api.keepUntilWritten!(new Promise<void>(() => {}), 30);
    await new Promise((r) => setTimeout(r, 60));
    const started = Date.now();
    await api.settlesWritten!(500);
    expect(Date.now() - started).toBeLessThan(100);
  });

  it('server.ts hands the Vercel wrapper this same settlesWritten', async () => {
    const server = (await import('../server.ts')) as unknown as { settlesWritten?: unknown };
    expect(server.settlesWritten).toBeTypeOf('function');
    expect(server.settlesWritten).toBe(api.settlesWritten);
  });
});
