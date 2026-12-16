import { SERVER_TOOL_SPECS } from './server-tools';
import { WEB_TOOL_SPECS } from './web-tools';
import type { ToolSpec } from './spec';

/**
 * ONE REGISTRY (docs/DESIGN.md §10d.3).
 *
 * Assembled from two files for the reason `apps/mcp-server/lib/catalogue.ts`
 * gives for splitting its own: this repo caps a file at 500 lines and a
 * catalogue that grows by one tool per ticket is the file that grows fastest.
 * The split is by DOOR rather than by line count, so it survives the next ten
 * tools — a new server tool lands in `server-tools.ts` and this file gains
 * nothing.
 *
 * ORDER IS PUBLISHED for the server half and irrelevant for the web half: a
 * tab's tool list is whatever is registered at that moment, and the browser
 * reports it in registration order, not ours.
 */
export const TOOL_SPECS: readonly ToolSpec[] = [...SERVER_TOOL_SPECS, ...WEB_TOOL_SPECS];

const BY_NAME: ReadonlyMap<string, ToolSpec> = new Map(
  TOOL_SPECS.map((spec) => [spec.name, spec]),
);

/**
 * The spec for a name, or `undefined`.
 *
 * The forgiving lookup. Tests use it to say "this name has no spec" as a
 * finding rather than as a crash; `spec()` below is the one production code
 * uses, and it throws.
 */
export function specFor(name: string): ToolSpec | undefined {
  return BY_NAME.get(name);
}

/**
 * The spec for a name, or a throw AT MODULE LOAD.
 *
 * Every consumer spreads this into its own object literal at module scope, so a
 * name that is not in the registry takes the door down on boot rather than
 * producing one tool with `undefined` for a description. That is the same
 * choice `rest.ts` made for its bindings and for the same reason: a renamed
 * tool should break the server's start, not one caller's runtime.
 */
export function spec(name: string): ToolSpec {
  const found = BY_NAME.get(name);
  if (found === undefined) {
    throw new Error(
      `No tool spec named ${name}. Tool definitions live in packages/tools — a door may not invent one.`,
    );
  }
  return found;
}

/** Every name in the registry, for a test or a catalogue page. */
export function toolNames(): readonly string[] {
  return TOOL_SPECS.map((s) => s.name);
}
