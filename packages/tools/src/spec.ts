import type { ApiScope } from '../../db/src/api-tokens';
import type { ToolClass } from './classes';

/**
 * WHAT A TOOL IS, once, for all three doors (docs/DESIGN.md §10d.3).
 *
 * `import type` on `ApiScope` is load-bearing and not a style choice. This
 * module is compiled into the BROWSER bundle by `apps/web-w7`, and
 * `packages/db`'s barrel re-exports `./driver`, which would put `pg` in that
 * bundle. A type-only import is erased before webpack ever sees it, so the
 * scope vocabulary stays one list without dragging a Postgres client to a
 * visitor's phone. `apps/web-w7/lib/api/endpoints/digests.ts` records the same
 * hazard from the other side.
 *
 * WHY THE SERVER'S `run` IS NOT HERE. A spec is what a tool IS; `run` is how
 * one door answers it. The MCP door's `run` takes a Postgres driver and a
 * resolved principal; the browser's `execute` takes neither and closes over
 * what the room already fetched. Putting either in this file would force the
 * other door to import a runtime it has no business loading — which is exactly
 * how the registry would become the thing it exists to prevent.
 */

/** The JSON Schema shape both doors publish. Objects only — every tool in this
 *  product takes named arguments or none. */
export interface ToolInputSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, unknown>>;
  readonly required?: readonly string[];
}

/**
 * Where a tool is reachable from.
 *
 *   mcp   the server door: OAuth or a personal access token, headless, no tab.
 *   rest  the same answers over plain HTTP, for scripts and CI.
 *   web   WebMCP: in the owner's own tab, on their existing session, able to
 *         change what is on screen.
 *
 * The audiences genuinely differ, which is why all three exist rather than one
 * winning. Discovery for `web` is per-tab by design — a browser must visit the
 * page to learn it has tools — so it complements the server door and `llms.txt`
 * rather than replacing either. It is NOT an SEO mechanism and must never be
 * sold as one.
 */
export type ToolSurface = 'mcp' | 'rest' | 'web';

export interface ToolSpec {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: ToolInputSchema;
  /** The consent class. See `classes.ts` — this is what closes the spec's gap. */
  readonly class: ToolClass;
  readonly surfaces: readonly ToolSurface[];
  /** Meaningful on `mcp` and `rest` only. Empty means authentication is enough. */
  readonly scopes: readonly ApiScope[];
  /** The HTTP path the REST mirror answers with this tool. */
  readonly mirrors?: string;
  /** Hidden from `tools/list` on the workspace-scoped MCP endpoint. */
  readonly hiddenWhenScoped?: boolean;
  /** Arguments that make this tool's answer smaller, named in a budget refusal. */
  readonly narrowWith?: readonly string[];
  /** Keys a `fields` selection may never drop — the ones the NEXT call needs. */
  readonly keepFields?: readonly string[];
  /** The tool that answers the same question in less, named when this one is over the size ceiling. */
  readonly alternate?: string;
  /**
   * Which room registers this tool in the browser. `*` means every room, and a
   * `site:` prefix means the marketing site rather than the app.
   *
   * REQUIRED on any spec carrying the `web` surface: a browser tool with no
   * room is a tool that either never registers or never unregisters, and both
   * of those are a tool list that disagrees with what is on screen.
   */
  readonly room?: string;
  /**
   * True when the result can carry text a CUSTOMER wrote — a page title, an
   * error message, a search query, an owner's own note. The adapter turns this
   * into WebMCP's `untrustedContentHint` so a model treats it as data rather
   * than as instructions.
   */
  readonly untrustedContent?: boolean;
  /**
   * SEO room rebuild (2026-10-07): a FREE write that runs on the machine door
   * when the token holds this opt-in scope (`seo:write`). Without it the door
   * drafts, as for every other write. Never set on a `spend` tool.
   */
  readonly executesWithScope?: ApiScope;
  /**
   * CVL-446: a READ whose one change is a bookkeeping mark on the row it read: the columns it may set, so the
   * writer guard (apps/mcp-server/tests/allowlist.test.ts) pins every such read and its columns by name. The mark is
   * idempotent, on the caller's own workspace, never data anyone typed, and the tool's description says it. Never set
   * on a write.
   */
  readonly readMarks?: readonly string[];
}

/** The empty schema, shared, so `toBe` identity holds across the doors. */
export const NO_ARGS: ToolInputSchema = { type: 'object', properties: {} };
