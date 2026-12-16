import type http from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { handleAskRoute, type AskRouteDeps } from '../lib/ask-routes.ts';

/**
 * ASK IS SWITCHED OFF ON THE SERVER TOO (owner decision, 2026-09-28).
 *
 * Hiding the dashboard's doors is not enough: the connect routes answer any
 * signed-in owner who calls them, and Telegram is a door with no dashboard at
 * all. So every Ask route refuses with `ask_off` unless the deployment sets
 * `CVL_ASK_ENABLED=1` — the same shape the guide lane uses for its own switch.
 *
 * TWO ROUTES STAY OPEN, because they are not Ask: the feed Home renders (rows
 * the product already wrote, no model call) with its Dismiss and Approve, and
 * the day-the-app-was-opened record, which is how anyone can tell whether an
 * invited person came back. Only the feed's `draft` verb is Ask — it runs the
 * turn engine — so it is refused with the rest.
 *
 * The switch is checked BEFORE the role check. It is a fact about the
 * deployment, not about any workspace, so answering it first reveals nothing.
 */

const WS = 'd5d4b31d-62b4-46de-8e7e-85538ab2a53d';

function call(method: string, path: string, env: Record<string, string>, body: Record<string, unknown> | null = null) {
  const out: { status: number | null; body: unknown } = { status: null, body: null };
  const res = {
    headersSent: false,
    writeHead(status: number) {
      out.status = status;
      res.headersSent = true;
      return res;
    },
    setHeader() {},
    end(chunk?: string) {
      if (chunk) out.body = JSON.parse(chunk);
    },
  } as unknown as http.ServerResponse & { headersSent: boolean };
  const req = { method, headers: {}, on() {} } as unknown as http.IncomingMessage;
  const requireRole = vi.fn(async () => ({ ok: false as const, status: 401, error: 'unauthenticated' }));
  const deps = {
    env,
    store: {} as never,
    fetchImpl: fetch,
    readJson: async () => body,
    workspaceFrom: () => WS,
    requireRole,
  } as unknown as AskRouteDeps;
  const url = new URL(`http://x${path}?ws=${WS}`);
  return { out, req, res, url, deps, requireRole };
}

const OFF = { OPENROUTER_API_KEY: 'k' };
const ON = { OPENROUTER_API_KEY: 'k', CVL_ASK_ENABLED: '1' };

const ASK_DOORS: Array<[string, string]> = [
  ['GET', '/connect/ask/list'],
  ['GET', '/connect/ask/thread'],
  ['POST', '/connect/ask/turn'],
  ['POST', '/connect/ask/manage'],
  ['POST', '/connect/ask/share'],
  // CHANGED by CVL-770 (4 Nov): /connect/ask/memory reads and deletes on the role alone and writes where Ask is on for
  // the site, both after its role check; it is in 'what Ask remembers' below and, end to end, in ask-memory-site-switch.test.ts.
  ['GET', '/connect/ask/pins'],
  ['POST', '/connect/ask/pins'],
  ['GET', '/connect/ask/projects'],
];

describe('every Ask route, with the switch off', () => {
  for (const [method, path] of ASK_DOORS) {
    it(`${method} ${path} answers 503 ask_off before any role check`, async () => {
      const c = call(method, path, OFF, { action: 'open' });
      expect(await handleAskRoute(c.req, c.res, c.url, c.deps)).toBe(true);
      expect(c.out).toEqual({ status: 503, body: { error: 'ask_off' } });
      expect(c.requireRole).not.toHaveBeenCalled();
    });
  }
});

describe('with the switch on, the same routes are Ask again', () => {
  for (const [method, path] of ASK_DOORS) {
    it(`${method} ${path} reaches its role check`, async () => {
      const c = call(method, path, ON, { action: 'open' });
      await handleAskRoute(c.req, c.res, c.url, c.deps);
      expect(c.out.body).not.toEqual({ error: 'ask_off' });
    });
  }
});

describe('what Ask remembers, with the global switch off', () => {
  it('reaches its role check first, so a caller who is not a member learns nothing about the site', async () => {
    for (const method of ['GET', 'DELETE']) {
      const c = call(method, '/connect/ask/memory', OFF);
      expect(await handleAskRoute(c.req, c.res, c.url, c.deps)).toBe(true);
      expect(c.requireRole, method).toHaveBeenCalled();
      expect(c.out, method).toEqual({ status: 401, body: { error: 'unauthenticated' } });
    }
  });
});

describe('what is not Ask stays open with the switch off', () => {
  it('the feed Home renders', async () => {
    const c = call('GET', '/connect/ask/feed', OFF);
    await handleAskRoute(c.req, c.res, c.url, c.deps);
    expect(c.requireRole).toHaveBeenCalled();
    expect(c.out.status).toBe(401);
  });

  it('dismissing and approving a feed card', async () => {
    for (const action of ['dismiss', 'approve']) {
      const c = call('POST', '/connect/ask/feed', OFF, { action, card: `trip:${WS}` });
      await handleAskRoute(c.req, c.res, c.url, c.deps);
      expect(c.out.status, action).toBe(401);
    }
  });

  it('the day the app was opened', async () => {
    const c = call('POST', '/connect/ask/open', OFF, {});
    await handleAskRoute(c.req, c.res, c.url, c.deps);
    expect(c.out.status).toBe(401);
  });

  it('but NOT a model-drafted change from a feed card, which runs the turn engine', async () => {
    const c = call('POST', '/connect/ask/feed', OFF, { action: 'draft', card: `insight:${WS}`, subject: '/pricing' });
    await handleAskRoute(c.req, c.res, c.url, c.deps);
    expect(c.out).toEqual({ status: 503, body: { error: 'ask_off' } });
    expect(c.requireRole).not.toHaveBeenCalled();
  });
});

// Telegram is tested with the switch off in telegram-bot.test.ts: its turns go,
// its link (which a Telegram destination needs) stays.
