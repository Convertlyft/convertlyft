/**
 * THE VERBS THAT REACH OUTSIDE THIS PRODUCT — split from `ask-actions.ts` at
 * the 500-line ceiling (2026-08-31), by DOMAIN rather than by length.
 *
 * The split is the honest one: everything in `ask-actions.ts` changes something
 * this product owns and can undo — a funnel, a board item, a drafted swap.
 * Everything HERE leaves the building. One queues work against the owner's own
 * repository; the other spends their money. Neither is undoable by us, and both
 * are therefore worth reading together.
 *
 * See `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §4.3, §4.4, D2, D3.
 */
import { ToolFailure, type McpTool, type ToolContext } from '../../mcp-server/lib/registry.ts';
import { queueAction } from '../../../packages/db/src/queued-actions.ts';
import { DEFAULT_CRAWL_PAGES, MAX_CRAWL_PAGES } from '../../../packages/db/src/spider-crawl.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';
import { crawlPages, ONE_CRAWL_CONFIG_FLAG } from '../../web/seo-crawl-config.mjs';
import { CRAWL_DEFAULT } from '../../web/seo-crawl-defaults.mjs';
import type { AskWriteAction } from './ask-actions.ts';
import { PRICING } from '../../../packages/db/src/owner-words.ts';

/**
 * THE PAID PULLS ASK MAY RUN, and the whole menu it may name.
 *
 * D2: "if I tell the Ask Pull the SEO Competition, it doesnt wait it does it".
 * These SPEND, and they are the reason this list is fixed rather than open — a
 * name off a menu cannot become an action nobody costed.
 */
export const SEO_PULLS: Readonly<Record<string, string>> = {
  'refresh-competitors': 'pulling who competes with this site',
  'refresh-backlinks': 'pulling a fresh backlink snapshot',
  'refresh-link-gap': 'looking up who links to rivals but not here',
  'refresh-ai-visibility': 'checking AI assistants for mentions',
  'research-keywords': 'researching keyword ideas',
  'run-audit': 'crawling the site for technical problems',
  'run-rank-now': 'checking where this site ranks now',
  'suggest-keywords': 'suggesting keywords to track',
};

const RANK_MARKET_ARGS = {
  location_code: { type: 'number', description: 'The market’s location code, as the SEO page lists it.' },
  language_code: { type: 'string', description: 'The market’s language code.' },
  device: { type: 'string', description: 'desktop or mobile.' },
} as const;

/**
 * THESE THREE WERE OFF THE MENU FOR A DAY, and the record of why is kept
 * because the decision was REVERSED rather than wrong.
 *
 * They change what this site costs to run every day rather than spending once,
 * and D2 — "a paid pull runs when the owner asks" — did not obviously cover
 * altering a standing bill. The owner's answer settled it: "do what you feel is
 * right and correct for our customers (ignoring costs) ... the end goal is to
 * have an end to end tool". An assistant that can read the rank panel and not
 * change it is not one stop.
 *
 * SO THE GUARD MOVED FROM PERMISSION TO TRANSPARENCY. Ignoring cost is not
 * ignoring the owner: each of these reports exactly what it changed and that it
 * applies from now on, because a standing bill that moves without a sentence
 * about it is the actual failure.
 *
 * `set-rank-targets`, `set-rank-depth` and `remove-rank-market` are SETTINGS,
 * not purchases. Rank tracking is priced per market per check, so adding a
 * target does not spend once — it changes what this site costs to run, every
 * day, until somebody changes it back. D2 says a paid PULL runs when the owner
 * asks for it; reading that as "and may also alter the standing bill" is taking
 * an instruction wider than it was given.
 *
 * They are also the only SEO actions whose cost an owner cannot see at the
 * moment of asking: a pull's price is quoted on its card, while a market's is a
 * line in a monthly total. An agent that could add one would be spending money
 * nobody had put a number to in the conversation.
 *
 * Recorded in §13 as a question for the owner rather than answered here.
 */
export const RANK_SETTINGS: Readonly<Record<string, string>> = {
  'set-rank-targets': 'setting which keywords and markets are tracked',
  'set-rank-depth': 'changing how deep the rank check looks',
  'remove-rank-market': 'stopping tracking for a market',
};

export const OUTWARD_ACTIONS: Readonly<Record<string, AskWriteAction>> = {
  /**
   * THE ONE OUTWARD-FACING VERB, AND IT QUEUES RATHER THAN FIRES (D3).
   *
   * A pull request touches the owner's repository, which is outside this
   * product. So Ask does not open it — it puts the request where the owner can
   * run it, and the owner's own browser calls the same route the Channels
   * button calls. The queue changes WHEN the press happens; it never changes
   * who is pressing.
   *
   * Better than the card it replaces in exactly one way, which is the way that
   * matters: a card dies with the turn, so "open the pull request" said on
   * Tuesday had to be said again on Wednesday. A queued row is still there.
   */
  cvl_queue_push: {
    word: 'queueing the pull request',
    title: 'Queue a pull request with the tracking snippet',
    description:
      'Put a request to open a draft pull request with the tracking snippet into the owner’s queue. It does NOT open it — the owner runs it from the Channels page, and nothing reaches their repository until they do. Say that plainly. Asking twice queues once.',
    inputSchema: { type: 'object', properties: {} },
    async run(ctx) {
      const queued = await queueAction(
        ctx.db as never,
        ctx.workspaceId,
        'push-snippet',
        {},
        'Open a draft pull request with the tracking snippet.',
      );
      return {
        evidence: 'indexed',
        queued: { id: queued.id, already: queued.alreadyQueued },
        applied: {
          surface: 'channels',
          url: '/app/#/channels',
          summary: queued.alreadyQueued
            ? 'That pull request is already waiting in your queue — run it from the Channels page.'
            : 'Queued a draft pull request with the tracking snippet. Nothing reaches your repository until you run it from the Channels page.',
        },
      };
    },
  },

  /**
   * THE PAID PULL, RUN AT ONCE (D2, §4.3).
   *
   * It returns an `execute` instruction rather than performing the pull: the
   * page carries it out with the owner's own session, against the same
   * `/seo/action` route and therefore the same budget gate, the same credit
   * ledger and the same refusals the SEO page's own buttons meet. Nothing about
   * what a pull costs or when it is refused changes — only who asked for it.
   *
   * The MODEL never composes the request. It picks a name from `SEO_PULLS` and
   * that name is checked here; a seed is a string the person said, carried
   * through as an argument the route validates for itself.
   */
  cvl_run_seo_pull: {
    word: 'running the pull',
    title: 'Run a paid SEO pull',
    description:
      `Offer one paid SEO pull against this site. It SPENDS. The pulls are: ${Object.keys(SEO_PULLS).join(', ')}. ` +
      'Use it when the person asks for fresh data and the stored reading is missing or stale. The person is shown a Run now button and nothing is spent until they press it. ' +
      'Say what it will do and that the figures land in the stored readings shortly after they press Run now.',
    inputSchema: {
      type: 'object',
      properties: {
        pull: { type: 'string', description: 'Which pull to run.' },
        seed: { type: 'string', description: 'For research-keywords: the seed phrase the person named.' },
      },
      required: ['pull'],
    },
    async run(_ctx, args) {
      const pull = String(args.pull ?? '');
      const word = SEO_PULLS[pull];
      if (!word) {
        throw new ToolFailure(
          `${pull || 'that'} is not a pull this site can run. The pulls are: ${Object.keys(SEO_PULLS).join(', ')}.`,
          { code: 'unknown_pull' },
        );
      }
      const seed = typeof args.seed === 'string' && args.seed.trim() !== '' ? args.seed.trim().slice(0, 120) : null;
      return {
        evidence: 'indexed',
        pull,
        // The page runs this on the owner's press, with their own session,
        // against the same gate the SEO page's buttons meet. No `applied`
        // receipt: nothing has happened until the press (ask-untrusted.ts).
        execute: { action: pull, args: seed ? { seed } : {}, summary: `${word[0]!.toUpperCase()}${word.slice(1)}.` },
      };
    },
  },
  /**
   * THE RANK SETTINGS. Unlike a pull, nothing is fetched — what changes is what
   * this site TRACKS from tomorrow. The summary always names the change,
   * because the owner waived the cost gate and not the right to be told.
   */
  cvl_set_rank_tracking: {
    word: 'changing what is tracked',
    title: 'Change rank tracking',
    description:
      'Change which keywords and markets this site tracks rankings in, how deep the check looks, or stop tracking a market. ' +
      'This changes what is tracked FROM NOW ON rather than reading anything once — say what will change and that it applies to future checks once the person presses Run now; nothing changes until they do. ' +
      'set-rank-targets REPLACES the tracked list for that market: pass every keyword that should be tracked, not only the new ones.',
    inputSchema: {
      type: 'object',
      properties: {
        change: {
          type: 'string',
          enum: ['set-rank-targets', 'set-rank-depth', 'remove-rank-market'],
          description: 'Which change to make.',
        },
        keywords: { type: 'array', items: { type: 'string' }, description: 'For set-rank-targets: the FULL list to track.' },
        depth: { type: 'number', description: 'How many results to look through.' },
        domain: { type: 'string', description: 'For set-rank-targets: the domain being tracked.' },
        ...RANK_MARKET_ARGS,
      },
      required: ['change', 'location_code', 'language_code', 'device'],
    },
    async run(_ctx: ToolContext, args: Record<string, unknown>) {
      const change = String(args.change ?? '');
      const word = RANK_SETTINGS[change];
      if (!word) {
        throw new ToolFailure(
          `${change || 'that'} is not a tracking change. They are: ${Object.keys(RANK_SETTINGS).join(', ')}.`,
          { code: 'unknown_change' },
        );
      }
      const market = {
        location_code: args.location_code,
        language_code: args.language_code,
        device: args.device,
      };
      // ONLY WHAT THE CHOSEN CHANGE TAKES. Handing `remove-rank-market` a
      // keyword list would give the route arguments it does not read, which is
      // how a caller ends up believing it did something it did not.
      const payload: Record<string, unknown> =
        change === 'set-rank-targets'
          ? { ...market, domain: args.domain, keywords: args.keywords, depth: args.depth }
          : change === 'set-rank-depth'
            ? { ...market, depth: args.depth }
            : market;
      const sentence = `${word[0]!.toUpperCase()}${word.slice(1)}`;
      return {
        evidence: 'indexed',
        change,
        // On the owner's press only (ask-untrusted.ts ALWAYS_PRESS), so no
        // `applied` receipt here — nothing has changed yet.
        execute: {
          action: change,
          args: payload,
          summary: `${sentence} — this changes what is checked from now on, not a one-off reading.`,
        },
      };
    },
  },
};

/**
 * THE CRAWL, ON THE OWNER'S PRESS (SEC-04, 2026-10-16).
 *
 * `cvl_run_crawl` starts the spider in-process and spends up to 5,000 pages (CVL-872) —
 * one a page — with nobody pressing anything, which every other paid pull here
 * stopped doing. So when a PERSON is asking (there is a page to press on), Ask
 * runs this in its place: it crawls nothing and hands the page `run-audit`, the
 * SEO room's own crawl, which waits for Run now (`ALWAYS_PRESS`) and meets the
 * same budget gate on `/seo/action`. A token turn has no page, so it keeps the
 * in-process crawl, and only while the token holds `crawl:run` (ask-tools.ts).
 */
export function crawlOnPress(): McpTool {
  return {
    name: 'cvl_run_crawl',
    title: 'Crawl this site',
    description:
      'Offer a crawl of this workspace’s own site with the Convertlyft spider: every page’s status, title, headings, words and technical issues. ' +
      `Each crawled page counts toward the plan’s “${PRICING.pagesScanned}”, so at most max_pages. The person is shown a Run now button and nothing is crawled or spent until they press it — say so.`,
    inputSchema: {
      type: 'object',
      properties: { max_pages: { type: 'number', description: `How many pages to crawl at most. Defaults to the site’s saved number, else ${CRAWL_DEFAULT.maxPages.toLocaleString('en-US')}; the ceiling is ${MAX_CRAWL_PAGES.toLocaleString('en-US')}.` } },
    },
    class: 'write',
    surfaces: [],
    scopes: [],
    async run(ctx, args) {
      // CVL-461 S18 (seo_one_crawl_config): unasked, the saved page cap the room's button uses (seo-crawl-config.mjs).
      const pages = await isFlagOn(ctx.db as never, ONE_CRAWL_CONFIG_FLAG)
        ? await crawlPages({ query: async (sql: string, p?: unknown[]) => ({ rows: await ctx.db.query(sql, p) }) }, ctx.workspaceId, { asked: args.max_pages, oneConfig: true })
        : Math.min(Math.max(1, Math.trunc(Number(args.max_pages) || DEFAULT_CRAWL_PAGES)), MAX_CRAWL_PAGES);
      return {
        evidence: 'indexed',
        // No `applied`: nothing has been crawled until the press.
        execute: { action: 'run-audit', args: { max_crawl_pages: pages }, summary: `Crawl this site — up to ${pages.toLocaleString('en-US')} pages.` },
      };
    },
  };
}
