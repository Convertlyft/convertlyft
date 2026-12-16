/**
 * THE FRICTION READINGS — where people click and get nothing, where they click
 * in anger, and which forms they abandon.
 *
 * WHY THIS FILE EXISTS, measured rather than asserted. On 2026-08-31 the owner
 * asked Ask "What are people clicking that does nothing?" — a question this
 * product has a literal event for — and Ask answered with JavaScript errors.
 * Not because it was evading: it had a reader for none of `dead_click`,
 * `rageclick`, `dead_swipe` or `form_abandon`, so errors were the nearest thing
 * it could see. The transcript is in `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md`
 * §1, and §5.1 is the decision to close it.
 *
 * NO NEW SQL LIVES HERE, AND THAT IS THE POINT. `packages/db/src/behavior.ts`
 * has queried all three correctly since CVL-336 — including the subtleties a
 * second implementation would get wrong: a rage burst is counted once at the
 * click that crossed the threshold rather than once per click, and a dead
 * click's response lookup is deliberately NOT scoped by the report window, so
 * narrowing a date range cannot CREATE dead clicks that never happened. This
 * file is exposure and shaping. A second definition of a dead click would be
 * two numbers that drift, and the drift would be invisible — the same argument
 * `ask-tools.ts` makes for running the MCP catalogue in-process rather than
 * writing a second set of readers for Ask.
 *
 * WHAT THE SHAPING IS FOR. The stored rows speak in column names
 * (`target_key`, `count`); a narration quotes them as nouns. `count` in
 * particular means BURSTS for rage and CLICKS for dead, off the same
 * `FrictionTarget` type — so each tool names its own figure and the ambiguity
 * cannot reach a sentence.
 */
import { deadClickTargets, formFunnel, pageEngagement, rageClickTargets } from '../../../../packages/db/src/behavior';
import { ATTENTION_FLOOR_NOTE, FORM_RATE_NOTE, attentionRow, dayInstants, formRow, frictionRow } from '../../../../packages/db/src/behaviour-rules';
import { BadCursor, paginate } from '../paging';
import { ToolFailure, readWindowChecked, spec, type McpTool, type ToolContext } from '../registry';

/** How many rows travel by default, and the most one page may ask for
 *  (backlog 7: `limit` and `cursor` reach the rest). */
const ROWS = 8;
const MAX_ROWS = 200;

/**
 * The window every one of these reads: the site's report days (K2), first
 * instant to last (backlog 49), the zone every other dated tool counts in. `includeInternal:
 * [removed when published: a note that named a real site or a private business detail]
 * visitor in trouble.
 */
async function frictionWindow(args: Record<string, unknown>, ctx: ToolContext, zone: string) {
  const window = await readWindowChecked(args, ctx, zone);
  return { window, opts: { ...dayInstants(window.from, window.to, window.time_zone), includeInternal: false } };
}

/** One page of rows, or the refusal a cursor from somewhere else earns. */
function page<T>(rows: readonly T[], args: Record<string, unknown>) {
  try {
    return paginate(rows, args, ROWS, MAX_ROWS);
  } catch (error) {
    if (!(error instanceof BadCursor)) throw error;
    throw new ToolFailure('cursor is the next_cursor an earlier answer gave, unchanged. Leave it out to start from the first row.', { code: 'bad_cursor' });
  }
}

/** Said in the same breath, per the voice law: nothing recorded is a statement
 *  about what reached us, NOT a statement that the site is free of friction.
 *  Under `note`, not `limit`: `limit` is the argument that sizes a page. */
const NOTHING_RECORDED =
  'No rows of this kind reached us in this window. That is a statement about what was recorded, not proof that the site has none — a tag that is not sending, or a window with no traffic in it, reads exactly the same way. Check cvl_install_verify before concluding the site is clean.';

export const deadClicks: McpTool = {
  ...spec('cvl_dead_clicks'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const { window, opts } = await frictionWindow(args, ctx, ctx.reportZone);
    const rows = await deadClickTargets(ctx.db, ctx.workspaceId, opts);
    const shown = page(rows, args);
    return {
      evidence: 'measured',
      window,
      targets_found: rows.length,
      total_people: rows.reduce((n, r) => n + r.people, 0),
      // `clicks`, not `count`: for a dead click the figure IS clicks that got
      // nothing, and the shared column name means the opposite one row over.
      targets: shown.rows.map((r) => frictionRow(r, 'clicks')),
      truncated: shown.truncated,
      next_cursor: shown.next_cursor,
      ...(rows.length === 0 ? { note: NOTHING_RECORDED } : {}),
    };
  },
};

export const rageClicks: McpTool = {
  ...spec('cvl_rage_clicks'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const { window, opts } = await frictionWindow(args, ctx, ctx.reportZone);
    const rows = await rageClickTargets(ctx.db, ctx.workspaceId, opts);
    const shown = page(rows, args);
    return {
      evidence: 'measured',
      window,
      targets_found: rows.length,
      total_people: rows.reduce((n, r) => n + r.people, 0),
      // BURSTS. `behavior.ts` counts a burst at the click that first crossed
      // the threshold — five clicks in 400ms is one row, not three. Naming the
      // field `clicks` here would publish that as five.
      targets: shown.rows.map((r) => frictionRow(r, 'bursts')),
      truncated: shown.truncated,
      next_cursor: shown.next_cursor,
      ...(rows.length === 0 ? { note: NOTHING_RECORDED } : {}),
    };
  },
};
export const formFriction: McpTool = {
  ...spec('cvl_form_friction'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const { window, opts } = await frictionWindow(args, ctx, ctx.reportZone);
    const rows = await formFunnel(ctx.db, ctx.workspaceId, opts);
    return {
      evidence: 'measured',
      window,
      forms_found: rows.length,
      // A RATE OVER ZERO IS NULL, NOT ZERO — and under the floor it is null
      // too; `formRow` is the one shape both doors publish (backlog 55).
      forms: rows.slice(0, ROWS).map(formRow),
      rates: FORM_RATE_NOTE,
      ...(rows.length === 0 ? { note: NOTHING_RECORDED } : {}),
    };
  },
};

/**
 * HOW FAR DOWN THE PAGE PEOPLE ACTUALLY GET.
 *
 * The reading behind the fold question: where people stop reading, per page.
 * Views come from `pageview`; depth and engaged time are ONE reading per visit
 * (`behavior.ts`, backlog 52), and a median under the floor is null rather than
 * quoted (backlog 50). `path` narrows to one page (backlog 79).
 */
export const pageAttention: McpTool = {
  ...spec('cvl_page_attention'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    const { window, opts } = await frictionWindow(args, ctx, ctx.reportZone);
    const only = typeof args.path === 'string' && args.path.trim() !== '' ? args.path.trim() : null;
    const all = await pageEngagement(ctx.db, ctx.workspaceId, opts);
    const rows = only === null ? all : all.filter((r) => r.path === only);
    const shown = page(rows, args);
    return {
      evidence: 'measured',
      window,
      pages_found: rows.length,
      pages: shown.rows.map(attentionRow),
      truncated: shown.truncated,
      next_cursor: shown.next_cursor,
      medians: ATTENTION_FLOOR_NOTE,
      ...(all.length === 0
        ? { note: NOTHING_RECORDED }
        : only !== null && rows.length === 0
          ? { note: `${only} had no page views in this window, so it has no row. Paths are matched exactly, starting with /.` }
          : {}),
    };
  },
};
