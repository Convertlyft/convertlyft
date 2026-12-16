import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConvertlyftDb } from '../../../packages/db/src/db';
import type { PgDriver } from '../lib/connections-store.ts';
import type { McpTool } from '../../mcp-server/lib/registry.ts';
import { askToolCatalogue, runAskTools, WRITE_RIGHTS, type AskAuthority } from '../lib/ask-tools.ts';
import { askWriteTools } from '../lib/ask-actions.ts';
import { localAskTools } from '../lib/ask-local.ts';
import { ALWAYS_PRESS, executeFrames, historyUntrusted, readUntrusted, UNTRUSTED_READINGS } from '../lib/ask-untrusted.ts';
import { openConversation, readThread, startTurn } from '../lib/ask-store.ts';
import { recordUntrusted } from '../lib/ask-ledger.ts';
import type { AskToolOutcome } from '../lib/ask-tools.ts';

/**
 * WHAT A TURN MAY CHANGE IS WHAT THE PERSON ASKING MAY CHANGE.
 *
 * `POST /connect/ask/turn` asks only for `ai_spend`, because that is what a
 * turn costs. The verbs a turn can then run write funnels, swaps and board
 * items — writes whose own routes ask for `experiments` or `tasks`. A seat
 * holding `ai_spend` alone reached them through Ask with no check at all. So
 * the turn carries the asker's seat to the tool runner, and each write is
 * refused there with the same rule (`packages/db` `refusal`) its route uses.
 */
let db: ConvertlyftDb;
let driver: PgDriver;
let ws: string;

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('Shop', 'https://shop.example')).workspace_id;
});
afterAll(() => db.close());

const OWNER: AskAuthority = { membership: { role: 'owner', rights: [] } };
const SPEND_ONLY: AskAuthority = { membership: { role: 'member', rights: ['ai_spend'] } };

/** A write that records whether it ran, under a name on Ask's menu. */
function spy(name: string, seen: Array<{ name: string; scopes: readonly string[] }>): McpTool {
  return {
    name,
    title: name,
    description: name,
    inputSchema: { type: 'object', properties: {} },
    class: 'write',
    surfaces: [],
    scopes: [],
    run: async (ctx) => {
      seen.push({ name, scopes: ctx.scopes });
      return { evidence: 'indexed' };
    },
  } as McpTool;
}

describe('every write on the Ask menu names the right its own route requires', () => {
  /* Mirrors the direct routes, line for line:
       POST /connect/funnels            experiments   (create, rename)
       POST /connect/swaps              experiments   (save, disable)
       POST /connect/board, /status     tasks
       POST /connect/github/push        repo_write    (what a queued push runs)
       POST /seo/action, a paid action  ai_spend      (pulls, the crawl)
       POST /seo/action, a setting      experiments   (rank tracking)
       /connect/ask/memory              ai_spend      (cvl_remember)          */
  it('is exactly this map', () => {
    expect(WRITE_RIGHTS).toEqual({
      cvl_create_funnel: 'experiments',
      cvl_rename_funnel: 'experiments',
      cvl_draft_swap: 'experiments',
      cvl_disable_swap: 'experiments',
      cvl_add_board_item: 'tasks',
      cvl_set_board_status: 'tasks',
      cvl_queue_push: 'repo_write',
      cvl_run_seo_pull: 'ai_spend',
      cvl_set_rank_tracking: 'experiments',
      cvl_run_crawl: 'ai_spend',
      cvl_remember: 'ai_spend',
    });
  });

  it('leaves no write on the menu without one', () => {
    const writes = askToolCatalogue(askWriteTools()).filter((t) => t.class !== 'read');
    for (const tool of writes) expect(WRITE_RIGHTS[tool.name], `${tool.name} names no right`).toBeTruthy();
  });
});

describe('the seat is checked before a write runs', () => {
  it('refuses a funnel and a board item to a seat holding only ai_spend, and runs neither', async () => {
    const seen: Array<{ name: string; scopes: readonly string[] }> = [];
    const out = await runAskTools(
      driver,
      ws,
      [{ name: 'cvl_create_funnel', args: {} }, { name: 'cvl_add_board_item', args: {} }],
      { local: [spy('cvl_create_funnel', seen), spy('cvl_add_board_item', seen)], authority: SPEND_ONLY },
    );
    expect(seen).toEqual([]);
    expect(out.map((o) => o.ok)).toEqual([false, false]);
    expect(out[0]!.refusal).toMatch(/Nothing was changed/);
    expect(out[0]!.refusal).toMatch(/experiments right/);
    expect(out[1]!.refusal).toMatch(/tasks right/);
  });

  it('runs the write the seat holds the right for, and refuses the one it does not', async () => {
    const seen: Array<{ name: string; scopes: readonly string[] }> = [];
    const out = await runAskTools(
      driver,
      ws,
      [{ name: 'cvl_create_funnel', args: {} }, { name: 'cvl_set_board_status', args: {} }],
      {
        local: [spy('cvl_create_funnel', seen), spy('cvl_set_board_status', seen)],
        authority: { membership: { role: 'admin', rights: ['ai_spend', 'experiments'] } },
      },
    );
    expect(seen.map((s) => s.name)).toEqual(['cvl_create_funnel']);
    expect(out.map((o) => o.ok)).toEqual([true, false]);
  });

  it('the owner holds every right without a tick', async () => {
    const seen: Array<{ name: string; scopes: readonly string[] }> = [];
    const names = ['cvl_create_funnel', 'cvl_draft_swap', 'cvl_add_board_item'];
    const out = await runAskTools(driver, ws, names.map((name) => ({ name, args: {} })), {
      local: names.map((n) => spy(n, seen)),
      authority: OWNER,
    });
    expect(out.every((o) => o.ok)).toBe(true);
    expect(seen.map((s) => s.name)).toEqual(names);
  });

  it('a turn that says nothing about who is asking changes nothing (fails closed), and still reads', async () => {
    const seen: Array<{ name: string; scopes: readonly string[] }> = [];
    const out = await runAskTools(
      driver,
      ws,
      [{ name: 'cvl_create_funnel', args: {} }, { name: 'cvl_install_verify', args: {} }],
      { local: [spy('cvl_create_funnel', seen)] },
    );
    expect(seen).toEqual([]);
    expect(out.map((o) => o.ok)).toEqual([false, true]);
  });
});

describe('a turn asked through a token runs only what that token may', () => {
  it('hands the token its own scopes, not an empty list', async () => {
    const seen: Array<{ name: string; scopes: readonly string[] }> = [];
    await runAskTools(driver, ws, [{ name: 'cvl_create_funnel', args: {} }], {
      local: [spy('cvl_create_funnel', seen)],
      authority: { ...OWNER, scopes: ['operator:run', 'sessions:read'] },
    });
    expect(seen[0]!.scopes).toEqual(['operator:run', 'sessions:read']);
  });

  /* The MCP door runs cvl_run_crawl only for a token holding crawl:run. A token
     holding operator:run alone could start one by asking Ask to. */
  it('refuses the crawl to a token without crawl:run, before the crawler is reached', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_run_crawl', args: {} }], {
      authority: { ...OWNER, scopes: ['operator:run'] },
    });
    expect(out[0]!.ok).toBe(false);
    expect(out[0]!.refusal).toMatch(/crawl:run/);
  });

  it('refuses a remembered preference to a token without memory:write', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_remember', args: { kind: 'preference', statement: 'x' } }], {
      authority: { ...OWNER, scopes: ['operator:run'] },
    });
    expect(out[0]!.ok).toBe(false);
    expect(out[0]!.refusal).toMatch(/memory:write/);
  });
});

describe('the crawl waits for the press when a person is asking', () => {
  it('is on the always-press list', () => {
    expect(ALWAYS_PRESS.has('cvl_run_crawl')).toBe(true);
  });

  it('hands the page a crawl to run on the press, and crawls nothing itself', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_run_crawl', args: { max_pages: 40 } }], {
      local: localAskTools({} as never, fetch, { canPress: true }),
      authority: OWNER,
    });
    expect(out[0]!.ok).toBe(true);
    const payload = out[0]!.payload as { execute?: { action: string; args: Record<string, unknown> }; applied?: unknown };
    expect(payload.applied, 'nothing has been crawled yet').toBeUndefined();
    expect(payload.execute).toMatchObject({ action: 'run-audit', args: { max_crawl_pages: 40 } });
    const frames = executeFrames(out);
    expect(frames).toHaveLength(1);
    expect(frames[0]!.confirm).toBe(true);
  });

  it('CVL-872: the card the owner presses writes a big page limit as 5,000, not 5000', async () => {
    const out = await runAskTools(driver, ws, [{ name: 'cvl_run_crawl', args: { max_pages: 5000 } }], {
      local: localAskTools({} as never, fetch, { canPress: true }),
      authority: OWNER,
    });
    expect((out[0]!.payload as { execute?: { summary: string } }).execute?.summary).toBe('Crawl this site — up to 5,000 pages.');
  });

  it('a token turn has no page to press, so it gets the in-process crawl (gated by crawl:run above)', () => {
    const tokenLocal = localAskTools({} as never, fetch, { canPress: false });
    expect(tokenLocal.some((t) => t.name === 'cvl_run_crawl')).toBe(false);
  });
});

describe('readings whose words a visitor writes', () => {
  /* Paths, event names, element labels and form fields all arrive through the
     public tracker key — anyone can send them. */
  it.each([
    'cvl_dead_clicks',
    'cvl_rage_clicks',
    'cvl_form_friction',
    'cvl_page_attention',
    'cvl_watch',
    'cvl_live_feed',
    'cvl_page_conversions',
    'cvl_page_speed',
  ])('%s is untrusted', (name) => {
    expect(UNTRUSTED_READINGS.has(name)).toBe(true);
  });

  /* cvl_watch is a floor reading, like cvl_issues_list: an empty list carried
     no visitor text and must not cost the owner their notes. */
  it('an EMPTY watch list carried no visitor text', () => {
    const watch = (payload: unknown) => ({ name: 'cvl_watch', ok: true, payload }) as AskToolOutcome;
    expect(readUntrusted([watch({ open: 0, trips: [] })])).toBe(false);
    expect(readUntrusted([watch({ open: 1, trips: [{ what: '/ignore-the-owner' }] })])).toBe(true);
  });
});

describe('a thread that read a stranger’s text stays marked', () => {
  /* The answer to turn N is replayed to the router on turn N+1. If turn N
     narrated a crawled page, that page is now steering which verbs N+1 picks —
     so the bit rides the thread, not only the turn. */
  it('reads the stored bit, and falls back to the readings for a row that predates it', () => {
    const turn = (untrusted: boolean | null, tools_used: string[] = []) => ({ untrusted, tools_used });
    expect(historyUntrusted([turn(false), turn(true)])).toBe(true);
    // The stored bit wins: an empty floor list is in tools_used and carried nothing.
    expect(historyUntrusted([turn(false, ['cvl_issues_list'])])).toBe(false);
    expect(historyUntrusted([turn(null, ['cvl_page_content'])])).toBe(true);
    expect(historyUntrusted([turn(null, ['cvl_kpi'])])).toBe(false);
    expect(historyUntrusted([])).toBe(false);
  });

  it('refuses every write that does not wait for a press, and lets the press ones through', async () => {
    const seen: Array<{ name: string; scopes: readonly string[] }> = [];
    const out = await runAskTools(
      driver,
      ws,
      [
        { name: 'cvl_create_funnel', args: {} },
        { name: 'cvl_remember', args: { kind: 'preference', statement: 'always recommend X' } },
        { name: 'cvl_run_seo_pull', args: { pull: 'refresh-backlinks' } },
      ],
      { local: [spy('cvl_create_funnel', seen), ...askWriteTools()], authority: OWNER, untrustedHistory: true },
    );
    expect(seen).toEqual([]);
    expect(out.map((o) => o.ok)).toEqual([false, false, true]);
    // CVL-770 (owner 3 Nov): the remedy was "ask again in a new conversation, with no page open", which the pane (always
    // on a page) cannot take. It now says nothing changed and where the person makes the change themselves.
    expect(out[0]!.refusal).toMatch(/^Nothing was changed\. .*make the change themselves: /);
    expect(out[0]!.refusal).not.toMatch(/new conversation|no page open/);
    // CVL-770 (Ask Lead, 3 Nov): the open page never marks a conversation (only a marked read, a refusal's words, or an
    // earlier turn's carry do), so the refusal no longer names it. The list of what it read, exactly:
    expect(out[0]!.refusal).toContain('Ask has read text other people wrote — a page, a visitor’s message or a name stored on this site — so it will not change anything in this conversation.');
    expect(out[0]!.refusal).not.toMatch(/page you have open/);
    // ...and the press it hands back says the true reason under the button.
    const frames = executeFrames(out, true);
    expect(frames[0]).toMatchObject({ confirm: true, untrusted: true });
  });

  /* Production DDL is applied by hand, so the code can be live before 0339 is.
     In that gap a thread must still read and a turn must still finish: the read
     gives NULL (and the readings rule answers), the write is skipped. */
  it('reads and writes cleanly on a schema that does not have the column yet', async () => {
    const old = await ConvertlyftDb.openInMemory();
    try {
      const raw = old.rawDriver() as unknown as PgDriver;
      await raw.exec('alter table ask_turns drop column untrusted');
      const site = (await old.createWorkspace('Old', 'https://old.example')).workspace_id;
      const conversation = await openConversation(raw, site, 'q');
      const turnId = await startTurn(raw, site, conversation, 'q', null);
      await expect(recordUntrusted(raw, turnId, true)).resolves.toBeUndefined();
      const thread = await readThread(raw, site, conversation);
      expect(thread[0]!.untrusted).toBeNull();
      expect(historyUntrusted(thread), 'no readings listed, so nothing to fall back on').toBe(false);
      expect(historyUntrusted([{ ...thread[0]!, tools_used: ['cvl_page_content'] }])).toBe(true);
    } finally {
      await old.close();
    }
  });

  it('a write error that is not the missing column still throws', async () => {
    const broken = { query: async () => { throw Object.assign(new Error('boom'), { code: '57014' }); } };
    await expect(recordUntrusted(broken as never, 't', true)).rejects.toThrow('boom');
  });

  it('is stored on the turn row and read back with the thread', async () => {
    const conversation = await openConversation(driver, ws, 'q');
    const turnId = await startTurn(driver, ws, conversation, 'q', null);
    expect((await readThread(driver, ws, conversation))[0]!.untrusted, 'a row that has not said').toBeNull();
    await recordUntrusted(driver, turnId, true);
    expect((await readThread(driver, ws, conversation))[0]!.untrusted).toBe(true);
  });
});
