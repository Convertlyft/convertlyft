import type http from 'node:http';
import { describe, expect, it } from 'vitest';
import { handleTelegramWebhook, type TelegramDeps } from '../lib/telegram-bot.ts';

/**
 * On Vercel the function is frozen once the response is sent, and nothing in
 * this stack can keep it running after that (no waitUntil). The webhook used to
 * answer 200 first and reply in a detached promise, so on prod the bot never
 * answered anyone: /start to @convertlyft_bot got 200 and silence (2026-10-11).
 * The reply now goes out BEFORE the 200. A Telegram retry is harmless: updates
 * dedupe on update_id and link codes are consumed atomically.
 */
const SECRET = 'webhook-secret';

describe('the webhook on a serverless host', () => {
  it('has sent its reply by the time it answers Telegram', async () => {
    const sent: string[] = [];
    let sentAtResponse: string[] | null = null;
    const deps = {
      env: { CVL_TELEGRAM_BOT_TOKEN: 'tok', CVL_TELEGRAM_BOT_USERNAME: 'b', CVL_TELEGRAM_WEBHOOK_SECRET: SECRET },
      store: { query: async () => [], exec: async () => {} },
      fetchImpl: async (url: string) => {
        await new Promise((r) => setTimeout(r, 5)); // a real network hop
        sent.push(String(url).split('/').pop() ?? '');
        return new Response('{"ok":true}', { status: 200 });
      },
      readJson: async () => ({ update_id: 1, message: { chat: { id: 7 }, text: '/start' } }),
      workspaceFrom: () => null,
      requireRole: async () => ({ ok: false }),
    } as unknown as TelegramDeps;
    const req = { method: 'POST', headers: { 'x-telegram-bot-api-secret-token': SECRET } } as unknown as http.IncomingMessage;
    let status = 0;
    const res = {
      writeHead: (code: number) => { status = code; },
      setHeader: () => {},
      end: () => { sentAtResponse = [...sent]; },
    } as unknown as http.ServerResponse;

    await handleTelegramWebhook(req, res, new URL('http://x/connect/telegram/webhook'), deps);
    expect(status).toBe(200);
    expect(sentAtResponse).toContain('sendMessage');
  });
});
