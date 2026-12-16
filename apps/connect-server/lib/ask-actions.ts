/**
 * THE VERBS — what Ask may DO, as distinct from what it may say.
 *
 * WHY THIS FILE EXISTS, measured rather than argued. Until now the model could
 * only NOMINATE a card and the browser pressed it; "the agent holds no way to
 * press" is written into `AskProposals.jsx`. On 2026-08-31 the owner asked for
 * a filtered list of replays and Ask answered "I'm applying the rage-click +
 * home page filter now", then applied nothing, then invented a product feature
 * to explain where the result had gone. It was not lying. It had no verb, and
 * an agent with no actions hallucinates actions.
 *
 * WHAT SURVIVES THE INVERSION, and it was never the press: the model picks a
 * NAME from a fixed menu and supplies validated arguments. It never composes a
 * request, never picks a route, never chooses a workspace. That property is the
 * whole safety story and it is unchanged — an action here is exactly as narrow
 * as the card it replaces.
 *
 * AND NO ACTION REIMPLEMENTS ITS ROUTE. `cvl_create_funnel` calls
 * `createStepFunnel`, which is the same function `POST /connect/funnels` calls,
 * with the same validation and the same errors. A second write path would be
 * two behaviours that drift, and the drift would only show up in a customer's
 * workspace.
 *
 * WHAT IS NOT HERE (D1). Nothing account-structural: no `github/revoke`, no
 * disconnecting a channel, no OAuth start, no archiving the owner's own
 * threads. Ask changes what the product measures and does; it cannot change who
 * the product is connected to or who can reach it. An agent that can revoke its
 * own access is a support ticket.
 *
 * See `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §4.
 */
import { CONTACT_METHODS, createStepFunnel, listFunnels, renameFunnel, toFunnelSteps } from '../../../packages/db/src/funnels.ts';
import { createUserBoardItem, listBoardItems, setUserItemStatus, BOARD_STATUSES, isBoardStatus } from '../../../packages/db/src/board.ts';
import { listSwaps, saveSwap, SWAP_TERM_IDS, isSwapTermId, type SwapTerm } from '../../../packages/db/src/swaps.ts';
import { resolveOne } from './ask-resolve.ts';
import { OUTWARD_ACTIONS, RANK_SETTINGS, SEO_PULLS } from './ask-actions-outward.ts';
import { ToolFailure, type McpTool, type ToolContext } from '../../mcp-server/lib/registry.ts';
import type { ToolInputSchema } from '../../../packages/tools/src/spec.ts';
import type { AskToolOutcome } from './ask-tools.ts';
import { ROOMS } from '../../../packages/db/src/owner-words.ts';

/**
 * HOW MANY THINGS ONE TURN MAY CHANGE (§4.6).
 *
 * Three is a turn doing a job. A turn that keeps writing is a turn nobody
 * asked for, and the cost of it lands in a customer's workspace rather than in
 * a log. The companion rule is not a number and lives in `ask-turn.ts`: an
 * action's RESULT never triggers another action, so there is no path by which
 * a turn can walk itself into a fourth write.
 */
export const MAX_WRITES_PER_TURN = 3;

// The spend menu lives with the verbs that spend (`ask-actions-outward.ts`);
// re-exported here so callers keep one import surface.
export { SEO_PULLS, RANK_SETTINGS } from './ask-actions-outward.ts';

/** What a write hands back so the page can show what changed and where. */
export interface Applied {
  /** The room this belongs to — the client refetches it if it is open. */
  surface: string;
  /** Where the owner goes to see it. Built here, never by the model. */
  url: string;
  /** One line, ours, in the owner's words. */
  summary: string;
}

/**
 * AN INSTRUCTION FOR THE PAGE TO CARRY OUT, IMMEDIATELY AND WITHOUT A PRESS.
 *
 * WHY THE BROWSER AND NOT THIS SERVER. `/seo/action` is a separate serverless
 * function, not an in-process sibling of the Ask route, so this service cannot
 * call it the way it calls `/connect/*`. The alternative — threading the
 * owner's session into the turn so the server could act as them — would give a
 * turn a credential that reaches every same-origin route, which is a far larger
 * change to what a turn HOLDS than to what it can do.
 *
 * The browser already has that session. It is the party the route was built to
 * accept, it is where every other paid pull in this product is triggered from,
 * and it spends against the SAME gate with the SAME refusals. So the turn names
 * the action and the page performs it, at once — which is what D2 asked for:
 * not a card to press, not a queue to visit, just the thing happening.
 *
 * IT IS NOT A PRESS AND IT IS NOT A CARD. The distinction from
 * `AskProposals.jsx` matters: a card is an OFFER awaiting a decision the owner
 * has not made. This is a decision they have already made, out loud, in the
 * sentence that started the turn.
 */
export interface AskExecute {
  /** A name from `SEO_PULLS`, `RANK_SETTINGS` or `SWAP_SWITCHES`, validated here and never composed by the model. */
  readonly action: string;
  readonly args: Record<string, unknown>;
  /** Ours, in the owner's words, shown while it runs. */
  readonly summary: string;
}

export interface AskWriteAction {
  /** The reading-style word shown while it runs, and in the step list after. */
  word: string;
  title: string;
  /** What the model is told this verb does, and what it does NOT do. */
  description: string;
  inputSchema: ToolInputSchema;
  /** Either a receipt for what it changed (`applied`), or — for the actions
   *  that wait for the owner's press — the instruction the page runs on that
   *  press (`execute`), and no receipt, because nothing has changed yet. */
  run(
    ctx: ToolContext,
    args: Record<string, unknown>,
  ): Promise<({ applied: Applied } | { execute: AskExecute }) & Record<string, unknown>>;
}

export const ASK_WRITE_ACTIONS: Readonly<Record<string, AskWriteAction>> = {
  ...OUTWARD_ACTIONS,
  /**
   * The funnel the conversation drafted, saved exactly as the card would have
   * saved it. FREE AND REVERSIBLE, which is why it is the first verb: it
   * changes what the product MEASURES and nothing a visitor can see, and the
   * owner can rename or delete it on the Funnels page.
   */
  cvl_create_funnel: {
    word: 'creating the funnel',
    title: 'Create a funnel',
    description:
      'Save a steps funnel on this workspace, exactly as the Funnels page saves one. Each step is an event key and, optionally, a path the page must contain and, on a contact_click step, how the person got in touch. Free and reversible — it changes what is measured from the next visit onward and nothing a visitor sees. It does not backfill: a funnel counts forward, never over history.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'What to call it, in the owner’s words.' },
        steps: {
          type: 'array',
          description: 'The steps in order. Two or more.',
          items: {
            type: 'object',
            properties: {
              event: { type: 'string', description: 'The event key for this step, e.g. pageview or add_to_cart.' },
              path: { type: 'string', description: 'Optional: the page path this step must contain.' },
              method: { type: 'string', enum: [...CONTACT_METHODS], description: 'Optional, contact_click steps only: count only contact clicks made this way — a WhatsApp link, a phone number (tel), an email address (mailto), a text message (sms) or a Messenger link (messenger). Omit to count every way.' },
            },
            required: ['event'],
          },
        },
      },
      required: ['name', 'steps'],
    },
    async run(ctx, args) {
      const created = await createStepFunnel(ctx.db, ctx.workspaceId, {
        name: args.name,
        steps: toFunnelSteps(args.steps),
        // NOT taken from the model, for the same reason the route does not take
        // it from the browser: `source` says who authored a funnel, and a
        // caller that could declare it could launder a draft into a record of
        // the owner's own decision.
        source: 'suggested',
      });
      return {
        evidence: 'indexed',
        funnel: { id: created.id, name: created.name, steps: created.steps.length },
        applied: {
          surface: 'funnels',
          url: `/app/#/funnels?id=${encodeURIComponent(created.id)}`,
          summary: `Created the funnel “${created.name}” with ${created.steps.length} steps. It counts from the next visit; rename or delete it on the Funnels page.`,
        },
      };
    },
  },

  /**
   * THE SWAP, AND IT LANDS DISABLED (D4).
   *
   * This is the one verb whose blast radius a toggle cannot undo, because by
   * the time you turn it off the visitors have already read it. `refuseSwap`
   * runs inside `saveSwap` and guards CATEGORIES — price, stock, legal text,
   * non-text elements — but nothing anywhere judges whether a sentence is TRUE
   * about the business or any good. So the owner's own rule for pull requests
   * applies: a swap is a pull request against their homepage. Ask writes it,
   * the owner flips it.
   *
   * DISABLED IN THE INSERT, not disabled afterwards. Save-then-disable would
   * bake the swap into `tracker_config` and unbake it a moment later, and in
   * that window the tag serves it to real people.
   */
  cvl_draft_swap: {
    word: 'drafting the swap',
    title: 'Draft a swap',
    description:
      `Draft a text change to one element on this site. It is SAVED BUT NOT LIVE — the owner turns it on from the ${ROOMS.swaps.menu} page after reading it. Say so when you report it. Never use this for a price, a stock level, legal wording, or a claim about the business; those are refused. The element selector must be one this site actually has.`,
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'What to call this swap, for the owner’s list.' },
        element: { type: 'string', description: 'CSS selector for the element to change.' },
        text: { type: 'string', description: 'The new text.' },
        page_path: { type: 'string', description: 'Optional: only on pages whose path starts with this.' },
        audience: {
          type: 'array',
          description: `Who sees it. Empty array means everybody, and saying so is required. Terms: ${SWAP_TERM_IDS.join(', ')}.`,
          items: {
            type: 'object',
            properties: {
              t: { type: 'string', description: 'The term id.' },
              op: { type: 'string', description: 'is, is_not, contains or starts_with.' },
              v: { type: 'string', description: 'The value to compare.' },
            },
            required: ['t', 'op', 'v'],
          },
        },
      },
      required: ['name', 'element', 'text'],
    },
    async run(ctx, args) {
      const path = typeof args.page_path === 'string' ? args.page_path.trim() : '';
      // `null` audience is REFUSED on create by saveSwap, and rightly — "not
      // stated" must never resolve to "everybody". An empty array IS everybody
      // and the model has to say so explicitly.
      const audience: SwapTerm[] = Array.isArray(args.audience)
        ? (args.audience as SwapTerm[]).filter((t) => t && isSwapTermId(t.t))
        : [];
      const saved = await saveSwap(ctx.db as never, ctx.workspaceId, {
        name: String(args.name ?? ''),
        pageKind: path === '' ? 'any' : 'prefix',
        pageValue: path,
        elementSelector: String(args.element ?? ''),
        changeKind: 'text',
        changeValue: String(args.text ?? ''),
        audience,
        createdBy: 'ask',
        // D4. The whole point of this verb.
        enabled: false,
      });
      if (!saved.ok) {
        // The owner's own sentence, handed back unchanged — `refuseSwap` writes
        // it for a person, and rewording it here would be this file inventing
        // copy about a rule it does not own.
        throw new ToolFailure(saved.refusal.because, { code: 'swap_refused', field: saved.refusal.field });
      }
      return {
        evidence: 'indexed',
        swap: { id: saved.id, live: false },
        applied: {
          surface: 'swaps',
          url: '/app/#/swaps',
          summary: `Drafted the swap “${String(args.name ?? '')}”. It is NOT live — read it on the ${ROOMS.swaps.menu} page and turn it on there if you want it.`,
        },
      };
    },
  },

  /**
   * TURNING A SWAP OFF, ON THE OWNER'S PRESS. D4 keeps the decision to put
   * words on a live homepage with the owner, and this tool cannot turn one ON.
   * It used to switch the swap off in-process with no press — but a live swap
   * may be a running experiment, and a turn steered by text a visitor wrote
   * could take it down. So it resolves the swap by name and hands the page an
   * `execute` instruction; the page turns it off through the Swaps route, with
   * the owner's own session, when they press (ask-untrusted.ts ALWAYS_PRESS).
   */
  cvl_disable_swap: {
    word: 'turning the swap off',
    title: 'Turn a swap off',
    description:
      `Offer to turn one swap OFF by name, so it stops being served. Use it whenever the person wants a swap stopped. The person is shown a Run now button and the swap goes off when they press it — say so. It cannot turn one ON — going live is the owner’s decision and is made on the ${ROOMS.swaps.menu} page.`,
    inputSchema: {
      type: 'object',
      properties: { swap: { type: 'string', description: 'The swap’s name, as the person says it.' } },
      required: ['swap'],
    },
    async run(ctx, args) {
      const rows = await listSwaps(ctx.db as never, ctx.workspaceId);
      // A swap's name is nullable. One without a name cannot be resolved BY
      // name, so it is left out rather than coerced to '' — an empty string
      // would match a containment test against anything and make the nameless
      // row the answer to every question.
      const named = rows.flatMap((r) => (r.name ? [{ id: r.id, name: r.name }] : []));
      const swap = resolveOne(named, String(args.swap ?? ''), 'swap');
      // NOTHING IS WRITTEN HERE. No `applied` either: nothing has changed yet,
      // and the page must never say something changed when nothing did.
      return {
        evidence: 'indexed',
        swap: { id: swap.id, name: swap.name },
        execute: {
          action: 'disable-swap',
          args: { id: swap.id },
          summary: `Turn the swap “${swap.name}” off, so it is no longer served to anybody.`,
        },
      };
    },
  },

  /** Where a board item has got to. The owner's own vocabulary, resolved by
   *  name — a status is a word they already use about work they already see. */
  cvl_set_board_status: {
    word: 'moving it on the board',
    title: 'Move a board item',
    description:
      `Change one board item’s status by name. The statuses are: ${BOARD_STATUSES.join(', ')}. Only items the person put on the board themselves can be moved from here.`,
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: 'The board item, as the person names it.' },
        status: { type: 'string', enum: [...BOARD_STATUSES], description: 'Where it has got to.' },
      },
      required: ['item', 'status'],
    },
    async run(ctx, args) {
      const status = String(args.status ?? '');
      if (!isBoardStatus(status)) {
        throw new ToolFailure(`${status} is not one of the board's states. They are: ${BOARD_STATUSES.join(', ')}.`, {
          code: 'bad_status',
        });
      }
      const all = await listBoardItems(ctx.db as never, ctx.workspaceId);
      // ONLY THE OWNER'S OWN ROWS. `setUserItemStatus` writes rows whose source
      // is 'you' and nothing else, so resolving against the whole board would
      // let a name match a row this verb then silently fails to move.
      // A board item's title is nullable too, and the same reasoning applies:
      // a row with no title cannot be named, so it is not offered as a match.
      const mine = all
        .filter((i) => i.source === 'you')
        .flatMap((i) => (i.title ? [{ id: i.ref, name: i.title }] : []));
      const item = resolveOne(mine, String(args.item ?? ''), 'board item');
      const moved = await setUserItemStatus(ctx.db as never, ctx.workspaceId, item.id, status, new Date().toISOString());
      if (!moved) throw new ToolFailure(`“${item.name}” could not be moved — it may have been removed.`, { code: 'gone' });
      return {
        evidence: 'indexed',
        item: { title: moved.title, status: moved.status },
        applied: {
          surface: 'board',
          url: '/app/#/insights', // S9-3: the board is What to do now (#/tasks only redirects there)
          summary: `Moved “${moved.title}” to ${moved.status.replace(/_/g, ' ')}.`,
        },
      };
    },
  },

  /** Renaming is the safest write there is: nothing measured changes, and the
   *  owner can read the new name and change it back. */
  cvl_rename_funnel: {
    word: 'renaming the funnel',
    title: 'Rename a funnel',
    description:
      'Rename one funnel. It changes the label only — the steps, and everything counted against them, are untouched.',
    inputSchema: {
      type: 'object',
      properties: {
        funnel: { type: 'string', description: 'The funnel as it is called now.' },
        name: { type: 'string', description: 'What to call it instead.' },
      },
      required: ['funnel', 'name'],
    },
    async run(ctx, args) {
      const funnels = await listFunnels(ctx.db as never, ctx.workspaceId);
      const funnel = resolveOne(funnels, String(args.funnel ?? ''), 'funnel');
      const renamed = await renameFunnel(ctx.db as never, ctx.workspaceId, funnel.id, String(args.name ?? ''));
      return {
        evidence: 'indexed',
        funnel: { id: funnel.id, name: renamed?.name ?? String(args.name ?? '') },
        applied: {
          surface: 'funnels',
          url: `/app/#/funnels?id=${encodeURIComponent(funnel.id)}`,
          summary: `Renamed “${funnel.name}” to “${renamed?.name ?? String(args.name ?? '')}”.`,
        },
      };
    },
  },

  /** A note on the board. Free, reversible, and the thing an owner asks for
   *  when they want something remembered as WORK rather than as a decision
   *  (`cvl_remember` keeps the second kind). */
  cvl_add_board_item: {
    word: 'adding it to the board',
    title: 'Add an item to the board',
    description:
      'Put one item on this workspace board, open, in the owner’s own words. Use it when they ask you to track, note or remember something to DO. For a decision or a preference rather than a task, use cvl_remember instead.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The item, in one line.' },
        path: { type: 'string', description: 'Optional: the page it is about.' },
      },
      required: ['title'],
    },
    async run(ctx, args) {
      const created = await createUserBoardItem(ctx.db as never, ctx.workspaceId, {
        title: String(args.title ?? ''),
        path: typeof args.path === 'string' && args.path.trim() !== '' ? args.path.trim() : null,
        at: new Date().toISOString(),
      });
      return {
        evidence: 'indexed',
        item: { id: created.id, title: created.title },
        applied: {
          surface: 'board',
          url: '/app/#/insights', // S9-3: the board is What to do now (#/tasks only redirects there)
          summary: `Added “${created.title}” to the board.`,
        },
      };
    },
  },
};

/**
 * The write menu as tools, so they ride `runAskTools` — same step frames, same
 * response budget, same honest principal, same refusal shape. Registered
 * through `ask-local.ts` exactly as `cvl_github_access` is.
 *
 * THE VERBS ARE ASK'S SEAT, NOT A PUBLIC CAPABILITY — `surfaces: []`, declared
 * inline, exactly as `cvl_github_access` is. Putting them in the shared
 * registry would publish them on MCP and REST, where a personal access token
 * could reach them; `registry-drift.test.ts` caught that on the first attempt.
 * A spec that is not in the registry cannot be listed, cannot be mirrored, and
 * cannot be called by anything but the seat that builds it.
 */
export function askWriteTools(): McpTool[] {
  return Object.entries(ASK_WRITE_ACTIONS).map(([name, action]) => ({
    name,
    title: action.title,
    description: action.description,
    inputSchema: action.inputSchema,
    class: 'write' as const,
    surfaces: [],
    scopes: [],
    run: (ctx: ToolContext, args: Record<string, unknown>) => action.run(ctx, args),
  }));
}

/** The word each action shows while it runs, for `TOOL_WORDS`. */
export const ASK_WRITE_WORDS: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(ASK_WRITE_ACTIONS).map(([name, a]) => [name, a.word]),
);

/**
 * WHAT CHANGED, FOR THE PAGE (D15). Read off the outcomes rather than tracked
 * separately, so a write that refused or failed produces no frame by
 * construction — there is no path where the page says something changed and
 * nothing did.
 */
/**
 * WHAT THE PAGE MUST CARRY OUT, read off the outcomes exactly as `appliedFrom`
 * reads what already happened — so a pull whose tool REFUSED emits no
 * instruction, by construction rather than by remembering to check.
 */
/** The one swap change the page runs on a press — never `enable` (D4). */
export const SWAP_SWITCHES: Readonly<Record<string, string>> = { 'disable-swap': 'turning the swap off' };

export function executeFrom(outcomes: readonly AskToolOutcome[]): AskExecute[] {
  const out: AskExecute[] = [];
  for (const outcome of outcomes) {
    if (!outcome.ok) continue;
    const instruction = (outcome.payload as { execute?: AskExecute } | null)?.execute;
    // THE NAME IS CHECKED AGAIN ON THE WAY OUT. It was checked when the tool
    // ran; checking here too means the frame cannot carry a name that is not on
    // the menu even if a future action forgets to validate its own.
    // CHECKED AGAINST BOTH MENUS on the way out, as it was on the way in, so
    // the frame cannot carry a name that is not on one of them even if a future
    // action forgets to validate its own.
    if (!instruction || !(SEO_PULLS[instruction.action] || RANK_SETTINGS[instruction.action] || SWAP_SWITCHES[instruction.action])) continue;
    out.push(instruction);
  }
  return out;
}

export function appliedFrom(outcomes: readonly AskToolOutcome[]): Array<{ action: string } & Applied> {
  const out: Array<{ action: string } & Applied> = [];
  for (const outcome of outcomes) {
    if (!outcome.ok) continue;
    const applied = (outcome.payload as { applied?: Applied } | null)?.applied;
    if (!applied || typeof applied.url !== 'string') continue;
    out.push({ action: outcome.name, surface: applied.surface, url: applied.url, summary: applied.summary });
  }
  return out;
}
