import { afterEach, describe, expect, it, vi } from 'vitest';
import { SAMPLE_FINDING_PAYLOAD } from '../../../packages/db/src/destination-payload.ts';
import type { DestinationRow } from '../../../packages/db/src/destination-store.ts';
import { createTransports } from '../lib/destination-transports.ts';
import { WEBHOOK_TIMEOUT_MS } from '../lib/destination-webhook.ts';

/**
 * Errors room, final review item 15 — the Telegram transport's fetch had no timeout. The 5-minute
 * watch sweep sends error notifications through it, and a Telegram that accepts the connection and
 * never answers held the sweep (and every row it had claimed) until the platform killed it. It now
 * stops waiting after the same 10 seconds the webhook transport allows, and says so in its sentence.
 */

const DESTINATION = {
  id: 'dest-telegram', workspace_id: 'ws-telegram', kind: 'telegram', label: 'The team chat', config: {},
  target_key: 'telegram', severity_threshold: 'everything', enabled: true, last_attempt_at: null,
  created_at: '2026-09-30T00:00:00.000Z', updated_at: '2026-09-30T00:00:00.000Z',
} as unknown as DestinationRow;

/** The linked chat, as `telegram_links` answers it. */
const store = { query: async () => [{ chat_id: '4242' }], exec: async () => {}, transaction: async () => undefined } as never;

describe('the Telegram transport never waits forever', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it(`stops waiting after ${WEBHOOK_TIMEOUT_MS / 1000} seconds, delivers nothing, and says Telegram did not answer in time`, async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const hangs = ((_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        signal = init?.signal ?? undefined;
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })));
      })) as typeof fetch;
    const transports = createTransports({ store, env: { CVL_TELEGRAM_BOT_TOKEN: 'bot-token' }, fetchImpl: hangs, appBaseUrl: null });

    const sending = transports.telegram(DESTINATION, SAMPLE_FINDING_PAYLOAD);
    await vi.advanceTimersByTimeAsync(WEBHOOK_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await sending;

    expect(signal?.aborted).toBe(true);
    expect(result).toMatchObject({ ok: false, statusCode: null });
    expect(result.ok ? '' : result.because).toContain('Telegram did not answer in time');
  });

  it('an answer inside the window is delivered as before, and leaves no timer running', async () => {
    vi.useFakeTimers();
    const answers = (async () => new Response('{"ok":true}', { status: 200 })) as typeof fetch;
    const transports = createTransports({ store, env: { CVL_TELEGRAM_BOT_TOKEN: 'bot-token' }, fetchImpl: answers, appBaseUrl: null });
    expect(await transports.telegram(DESTINATION, SAMPLE_FINDING_PAYLOAD)).toEqual({ ok: true, statusCode: 200 });
    expect(vi.getTimerCount()).toBe(0);
  });
});
