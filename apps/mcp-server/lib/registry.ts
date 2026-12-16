/**
 * WHAT A TOOL IS. Types and shared failure shapes only — the catalogue itself
 * is assembled in `catalogue.ts` from the per-domain tool files, so that no one
 * file in this port carries what the archive's 1,462-line `registry.ts` did.
 *
 * THE HONESTY CONTRACT IS STRUCTURAL HERE, not requested, and this is the
 * single most important thing carried across from the archive. `CLAUDE.md` and
 * `.claude/rules/voice.md` bind every agent in this repo to never invent a
 * number and to state the evidence class beside it. A third-party model has
 * never read either file. So every tool result carries `evidence` in the
 * payload itself: a tool that cannot say where its number came from does not
 * get to return one.
 */
import type { ToolSpec } from '../../../packages/tools/src/index';
import type { PgDriver } from '../../../packages/db/src/driver';
import type { PatPrincipal, ResolvedPrincipal } from './principal';
import { refuseArchived } from '../../../apps/web/kpi-sql.mjs';

/**
 * THE SECOND CALLER OF THIS CATALOGUE, and the reason `principal` is a union.
 *
 * The Ask seat (apps/connect-server/lib/ask-tools.ts) runs these same read
 * tools in-process, behind that service's own `owner` role check, so an owner
 * asking a question gets the answers the MCP door already computes rather than a
 * second set of readers that could drift from them.
 *
 * It is NOT a personal access token and it must not pretend to be one.
 * `principal.ts` argues at length that a syntactic token id is not an identity
 * and refuses to let a caller mint audit rows on an id it made up; an Ask
 * context carrying a fabricated `tokenId` would be doing exactly that. So Ask
 * says what it is, and `cvl_whoami` — the one tool whose whole answer is about
 * the credential — refuses a principal it cannot introspect instead of
 * reporting fields nobody issued.
 */
export interface AskPrincipal {
  kind: 'ask';
  name: string;
}

/**
 * WHERE A NUMBER CAME FROM.
 *
 *   measured  counted from events this workspace actually received.
 *   indexed   read from a table we maintain about the workspace — a roster, a
 *             board, a connection row. True of our records, which is a weaker
 *             claim than measured and a stronger one than modelled.
 *   modelled  derived, estimated or inferred. Nothing in this catalogue
 *             returns one yet; the value exists so that the first tool that
 *             does has to say so rather than passing as measured.
 */
export type Evidence = 'measured' | 'indexed' | 'modelled';

export interface ToolContext extends Omit<ResolvedPrincipal, 'principal'> {
  /** A real personal access token, or the in-process Ask seat. Every tool but
   *  `cvl_whoami` reads only `workspaceId`, `scopes` and `db`, so the union is
   *  invisible to them — and `cvl_whoami` is made to say so rather than to
   *  guess. */
  principal: PatPrincipal | AskPrincipal;
  db: PgDriver;
  /** Non-null only on the workspace-scoped endpoint. CVL-401 C14: nothing is
   *  hidden there any more. `cvl_workspaces_list` was, but it is the only read of
   *  `funnel_wiring`, and four skills call it first. */
  scopedWorkspaceId: string | null;
  /** K2: the zone this site's report days are counted in (`workspaces.report_timezone`), read once per
   *  call where the context is built (dispatch, REST, Ask). Every dated tool counts and names these days. */
  reportZone: string;
}

/**
 * WHAT A TOOL IS ON THIS DOOR: the registry's spec, plus the one thing only
 * this server can supply.
 *
 * NAME, TITLE, DESCRIPTION, JSON SCHEMA, SCOPES, `mirrors`, `narrowWith` and
 * `keepFields` MOVED TO `packages/tools` (docs/DESIGN.md §10d.3, 2026-08-27).
 * They used to be declared here, tool by tool, and WebMCP would have needed the
 * same strings in the browser — two copies and a parity suite to keep them
 * equal, which `rest.ts` argues at length is the arrangement that drifts.
 *
 * So the fields are gone and every tool now spreads `spec('cvl_...')`. What is
 * left below is `run`, which is genuinely this door's: it takes a Postgres
 * driver and a resolved principal, neither of which exists in a tab.
 *
 * The doc comments those fields carried moved with them, except the ones that
 * explain a DECISION about a particular tool — those stayed in the tool file,
 * above the spread, where the person changing that tool will read them.
 */
export interface McpTool extends ToolSpec {
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown>;
}

/**
 * A refusal a MODEL can act on, as distinct from a fault the model cannot.
 *
 * Thrown by a tool and turned into an `isError` tool result by the transport —
 * NOT into a JSON-RPC error. The distinction is the whole point: a JSON-RPC
 * error is eaten by the client library and surfaces to the calling CODE, while
 * an `isError` result reaches the model, which is the only party that can act
 * on "that workspace has no funnel, here is the id of one that does".
 */
export class ToolFailure extends Error {
  readonly detail?: Record<string, unknown>;
  constructor(message: string, detail?: Record<string, unknown>) {
    super(message);
    this.name = 'ToolFailure';
    this.detail = detail;
  }
}

/** Re-exported from the registry so there is ONE empty schema object in the
 *  process. Two would be equal and not identical, and the drift test asserts
 *  identity — which is the only assertion a second copy cannot satisfy. */
export { NO_ARGS, spec } from '../../../packages/tools/src/index';

const DAY = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_WINDOW_DAYS = 400;

/** The last 30 days, as the default any windowed tool falls back to.
 *  A trailing window belongs to nobody in particular, which is the point — an
 *  absolute default date is one workspace's start date imposed on every other. */
export function defaultWindow(now = new Date()): { from: string; to: string } {
  return {
    from: new Date(now.getTime() - 30 * DAY).toISOString().slice(0, 10),
    to: now.toISOString().slice(0, 10),
  };
}

/**
 * The window a caller asked for, refused rather than coerced when it is junk.
 *
 * A silently corrected date is a number attributed to a range the caller did
 * not ask about, which on a measurement product is the one failure mode that
 * cannot be allowed to be quiet.
 */
export function readWindow(args: Record<string, unknown>, zone: string): { from: string; to: string; time_zone: string } {
  // CVL-863 C2 (review of #2442 R2): all_time is production's four report tools'. A reading here is at most
  // MAX_WINDOW_DAYS, so the flag is refused out loud, never read silently as the last 30 days.
  if (args.all_time === true) {
    throw new ToolFailure(`all_time is not something this reading takes: it reads at most ${MAX_WINDOW_DAYS} days. Send from and to.`, {
      code: 'bad_window',
      max_days: MAX_WINDOW_DAYS,
    });
  }
  const fallback = defaultWindow();
  const from = typeof args.from === 'string' ? args.from : fallback.from;
  const to = typeof args.to === 'string' ? args.to : fallback.to;
  if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) {
    throw new ToolFailure(
      'from and to must be plain dates like 2026-08-01. Send them that way, or omit both for the last 30 days.',
      { code: 'bad_window', expected: 'YYYY-MM-DD' },
    );
  }
  if (from > to) {
    throw new ToolFailure(`the window runs backwards: from ${from} is after to ${to}.`, {
      code: 'bad_window',
    });
  }
  // K2: one cap for every dated tool. A longer window is a full-history scan the rooms never ask for.
  if ((Date.parse(to) - Date.parse(from)) / DAY + 1 > MAX_WINDOW_DAYS) {
    throw new ToolFailure(`a window is at most ${MAX_WINDOW_DAYS} days. Narrow from and to.`, {
      code: 'bad_window',
      max_days: MAX_WINDOW_DAYS,
    });
  }
  // Owner 2026-10-16: the doors pass UTC, so every tool counts UTC days, and the answer says which.
  return { from, to, time_zone: zone };
}

/**
 * CVL-582 S17c (review #1836): readWindow, refused also when the window reaches a month whose raw events this site has
 * archived (dropped from Postgres): these tools read raw events, so that month would count as zero. The 400-day cap
 * bounds a window's length, not how far back it starts. cvl_kpi reads the rollups there and checks its own raw paths.
 */
export async function readWindowChecked(args: Record<string, unknown>, ctx: Pick<ToolContext, 'db' | 'workspaceId'>, zone: string): Promise<{ from: string; to: string; time_zone: string }> {
  const window = readWindow(args, zone);
  try {
    await refuseArchived((sql, params) => ctx.db.query<Record<string, unknown>>(sql, params), ctx.workspaceId, window.from, window.to);
  } catch (error) {
    const e = error as { code?: string; message?: string; months?: string[] };
    if (e?.code === 'archived') throw new ToolFailure(String(e.message), { code: 'archived', months: e.months ?? [] });
    throw error;
  }
  return window;
}

/** A bounded row count. A caller may ask for fewer, never for more: the cap is
 *  the product's, not the caller's, and an argument that could raise it is an
 *  argument that will be raised. */
export function readLimit(args: Record<string, unknown>, fallback: number, ceiling: number): number {
  const asked = typeof args.limit === 'number' ? Math.trunc(args.limit) : fallback;
  return Math.max(1, Math.min(asked, ceiling));
}
