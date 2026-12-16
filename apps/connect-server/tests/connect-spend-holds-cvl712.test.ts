import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { draftContent } from '../lib/content-draft.ts';
import { draftErrorFix } from '../lib/error-fix-draft.ts';
import { proposeSwapCopy } from '../lib/swap-propose.ts';
import { narrateAskWorstUsd } from '../lib/ask-ledger.ts';
import { spendBlockReason } from '../../../packages/db/src/operator-budget.ts';
import { CART, CART_PATH, DIFF, IN_APP, fakeHost, fx } from './error-fix-fixtures.ts';

/**
 * CVL-712 (owner 3 Nov: the three paths still gated by spendBlock alone): content-draft, error-fix-draft and
 * swap-propose each HOLD their call's worst case on the platform day before the vendor is asked, and let it go once the
 * cost is recorded. spendBlock only checked `day spend >= cap`, so two presses at the cap both passed and both spent.
 * Each test parks caller A inside the vendor call with its hold live, puts the cap at half a worst case above that,
 * and shows caller B is refused (402, the platform sentence) before the vendor is asked: the vendor is called once.
 */
const PLATFORM = spendBlockReason('platform');
const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open };
};
/** An OpenRouter stream, answering `reply` once `wait` opens; counts every call. */
const gatedModel = (reply: string, wait: Promise<void>) => {
  const calls = { n: 0 };
  const fetchImpl = (async (url: string | URL | Request) => {
    if (!String(url).includes('openrouter')) return new Response('{}', { status: 404 });
    calls.n += 1;
    await wait;
    const body = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { cost: 0.001 } })}`,
      'data: [DONE]',
      '',
    ].join('\n');
    return new Response(new Blob([body]).stream(), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
  return { fetchImpl, calls };
};
const liveHold = async (): Promise<number> => {
  const rows = await fx.driver.query<{ usd: string }>(
    `select coalesce(sum(usd_max), 0)::text as usd from platform_spend_holds where created_at > now() - interval '15 minutes'`,
  );
  return Number(rows[0]!.usd);
};
const daySpend = async (): Promise<number> => Number((await fx.driver.query<{ usd: string }>(`select cvl_platform_day_spend()::text as usd`))[0]!.usd);
/** Until caller A's hold is live (it is taken before the vendor is asked). */
const untilHeld = async (): Promise<number> => {
  for (let i = 0; i < 200; i++) {
    const usd = await liveHold();
    if (usd > 0) return usd;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('caller A never held');
};
/** Caller A holds W; the cap moves to half a W above today's spend plus that hold: B's W cannot fit. */
const capBelowSecond = async (held: number) => vi.stubEnv('CVL_PLATFORM_DAILY_COST_CAP_USD', String((await daySpend()) + held * 1.5));

beforeAll(() => fx.open());
afterAll(() => fx.close());
afterEach(() => { vi.unstubAllEnvs(); });

describe('CVL-712: two callers at the cap cannot both spend', () => {
  it('swap-propose: B is refused before the vendor, A spends, and its hold is let go', async () => {
    vi.stubEnv('CVL_PLATFORM_DAILY_COST_CAP_USD', '1000');
    const g = gate();
    const asked: number[] = [];
    const narrate = (async (_opts, onText) => {
      asked.push(1);
      await g.opened;
      onText('1. Try it free');
      return { costUsd: 0.001, finishReason: 'stop', firstTokenMs: 1, aborted: false };
    }) as typeof import('../lib/ask-narrate.ts').narrateAsk;
    const input = { ws: fx.ws, description: 'friendlier', original: 'Buy now', selector: '#buy', siteWords: [] };
    const deps = { env: { OPENROUTER_API_KEY: 'k' }, store: fx.driver as never, fetchImpl: fetch, narrate };
    const a = proposeSwapCopy(deps, input);
    const held = await untilHeld();
    await capBelowSecond(held);
    const b = await proposeSwapCopy(deps, input);
    expect(b).toEqual({ ok: false, status: 402, error: PLATFORM });
    expect(asked).toHaveLength(1);
    g.open();
    expect((await a).ok).toBe(true);
    expect(await liveHold()).toBe(0);
  });

  it('error-fix-draft: B is refused before the vendor, A spends, and its hold is let go', async () => {
    vi.stubEnv('CVL_PLATFORM_DAILY_COST_CAP_USD', '1000');
    const g = gate();
    const model = gatedModel(DIFF, g.opened);
    const host = fakeHost({ [CART_PATH]: CART });
    const deps = fx.depsWith({ fetchImpl: model.fetchImpl, requests: [] }, host);
    const fpA = await fx.issueWithStack(IN_APP);
    const fpB = await fx.issueWithStack(IN_APP);
    const a = draftErrorFix(deps, fx.ws, fpA);
    const held = await untilHeld();
    await capBelowSecond(held);
    const b = await draftErrorFix(deps, fx.ws, fpB);
    expect(b).toMatchObject({ ok: false, status: 402 });
    expect(JSON.stringify(b)).toContain(PLATFORM);
    expect(model.calls.n).toBe(1);
    g.open();
    await a;
    expect(await liveHold()).toBe(0);
  });

  it('content-draft: B is refused before the vendor, A spends, and its hold is let go', async () => {
    vi.stubEnv('CVL_PLATFORM_DAILY_COST_CAP_USD', '1000');
    await fx.driver.exec(
      `insert into seo_audit_runs (workspace_id, task_id, status, provider, finished_at) values ($1, 'run-712', 'done', 'spider', now())`,
      [fx.ws],
    );
    const g = gate();
    const model = gatedModel('{"blocks":[]}', g.opened);
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/api/crawl/content')) {
        return Response.json({ url: 'https://shop.example/cart', title: 'Cart', description: 'Your cart', h1: 'Cart', headings: [], text: 'Your cart holds the items you chose.', wordCount: 7 });
      }
      if (u.includes('/api/crawl/page')) return Response.json({ issues: [] });
      return model.fetchImpl(url, init);
    }) as typeof fetch;
    const env = { OPENROUTER_API_KEY: 'k', SEO_SPIDER_BASE_URL: 'https://spider.test', SEO_SPIDER_CRAWLER_TOKEN: 't' };
    const deps = { env, store: fx.driver as never, fetchImpl };
    const a = draftContent(deps, { ws: fx.ws, path: '/cart' });
    const held = await untilHeld();
    await capBelowSecond(held);
    const b = await draftContent(deps, { ws: fx.ws, path: '/cart' });
    expect(b).toEqual({ ok: false, status: 402, error: PLATFORM });
    expect(model.calls.n).toBe(1);
    g.open();
    await a;
    expect(await liveHold()).toBe(0);
  });
});

/** Each path, ready to press once: its call, and how many times its vendor was asked. */
const paths = (status: number) => {
  const failing = (async (url: string | URL | Request) => {
    const u = String(url);
    if (u.includes('/api/crawl/content')) {
      return Response.json({ url: 'https://shop.example/cart', title: 'Cart', description: 'Your cart', h1: 'Cart', headings: [], text: 'Your cart holds the items you chose.', wordCount: 7 });
    }
    if (u.includes('/api/crawl/page')) return Response.json({ issues: [] });
    vendor.n += 1;
    return new Response('{"error":{"message":"down"}}', { status });
  }) as typeof fetch;
  const vendor = { n: 0 };
  const env = { OPENROUTER_API_KEY: 'k', SEO_SPIDER_BASE_URL: 'https://spider.test', SEO_SPIDER_CRAWLER_TOKEN: 't' };
  const narrate = (async () => { vendor.n += 1; throw new Error('the model call failed'); }) as never;
  return {
    vendor,
    'swap-propose': () => proposeSwapCopy({ env, store: fx.driver as never, fetchImpl: failing, narrate }, { ws: fx.ws, description: 'x', original: 'Buy now', selector: '#b', siteWords: [] }),
    'error-fix-draft': async () => draftErrorFix(fx.depsWith({ fetchImpl: failing, requests: [] }, fakeHost({ [CART_PATH]: CART })), fx.ws, await fx.issueWithStack(IN_APP)),
    'content-draft': () => draftContent({ env, store: fx.driver as never, fetchImpl: failing }, { ws: fx.ws, path: '/cart' }),
  };
};

describe('CVL-712: a worst case that would cross the cap is refused before the vendor is asked', () => {
  for (const name of ['swap-propose', 'error-fix-draft', 'content-draft'] as const) {
    it(name, async () => {
      vi.stubEnv('CVL_PLATFORM_DAILY_COST_CAP_USD', String((await daySpend()) + 1e-9));
      const p = paths(500);
      const out = await p[name]();
      expect(out, name).toMatchObject({ ok: false, status: 402 });
      expect(JSON.stringify(out)).toContain(PLATFORM);
      expect(p.vendor.n, name).toBe(0);
      expect(await liveHold()).toBe(0);
    });
  }
});

describe('CVL-712: a vendor call that fails still lets its hold go', () => {
  for (const name of ['swap-propose', 'error-fix-draft', 'content-draft'] as const) {
    it(name, async () => {
      vi.stubEnv('CVL_PLATFORM_DAILY_COST_CAP_USD', '1000');
      const p = paths(503);
      await p[name]().catch(() => 'threw');
      expect(p.vendor.n, name).toBe(1);
      expect(await liveHold()).toBe(0);
    });
  }
});

describe('CVL-712: narrateAskWorstUsd prices what narrateAsk sends', () => {
  it('max_tokens out (at least the class floor) plus every byte sent in, on the class model; NaN for none it can price', () => {
    const base = { spine: 'S', brief: 'B', question: 'Q', history: [] };
    const small = narrateAskWorstUsd({ ...base, maxTokens: 10 });
    const big = narrateAskWorstUsd({ ...base, brief: 'B'.repeat(100_000), maxTokens: 10 });
    expect(small).toBeGreaterThan(0);
    expect(big).toBeGreaterThan(small);
    expect(narrateAskWorstUsd({ ...base, maxTokens: 50_000 })).toBeGreaterThan(small);
    expect(narrateAskWorstUsd({ ...base, runClass: 'nope' as never })).toBeNaN();
  });
});
