import { TOOL_SPECS } from './registry';
import type { ToolSpec } from './spec';

/**
 * THE THREE PROJECTIONS (docs/DESIGN.md §10d.3).
 *
 *   packages/tools
 *      |
 *      +-- server MCP (OAuth, headless)     Claude Desktop, ChatGPT, Cursor, cron
 *      +-- REST mirror                      scripts, CI
 *      +-- WebMCP (in-tab, session auth)    the agent in the owner own browser
 *
 * EACH ONE IS A FILTER OVER THE SAME ARRAY. That is the whole design: there is
 * no transform here that could lose a field, no second table to keep in step,
 * and nothing a consumer has to remember. A door that wants a tool the registry
 * does not carry gets nothing, and a tool the registry carries reaches every
 * door that declares its surface.
 */

/** The server door's tools, in published order. */
export function mcpSpecs(): readonly ToolSpec[] {
  return TOOL_SPECS.filter((spec) => spec.surfaces.includes('mcp'));
}

/**
 * Path → the tools that answer it over plain HTTP.
 *
 * A LIST PER PATH, not one tool, because `/api/memory` is genuinely two: the
 * GET reads the ledger and the POST appends to it. Collapsing them to one entry
 * would have made the write invisible in exactly the projection a script reads.
 */
export function restMirror(): ReadonlyMap<string, readonly string[]> {
  const out = new Map<string, string[]>();
  for (const spec of TOOL_SPECS) {
    if (!spec.surfaces.includes('rest') || spec.mirrors === undefined) continue;
    const existing = out.get(spec.mirrors);
    if (existing === undefined) out.set(spec.mirrors, [spec.name]);
    else existing.push(spec.name);
  }
  return out;
}

/**
 * What a room may register in a tab.
 *
 * `'*'` on a spec means ANY room that can answer it — Analytics has a date
 * range and Settings does not, so Settings never offers `convertlyft-set-range`
 * even though it is allowed to. The permission is checked in this direction
 * only: a room may not register a name the registry does not give it, which is
 * what stops a room shipping a tool description nobody reviewed.
 */
export function webSpecs(room: string): readonly ToolSpec[] {
  return TOOL_SPECS.filter(
    (spec) => spec.surfaces.includes('web') && (spec.room === '*' || spec.room === room),
  );
}

/** Every tool the browser surface knows about, for a catalogue page. */
export function allWebSpecs(): readonly ToolSpec[] {
  return TOOL_SPECS.filter((spec) => spec.surfaces.includes('web'));
}
