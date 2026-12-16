import LOCK from './route-lock.json';

/**
 * CVL-388 S0b: THE ROUTE LOCK. `route-lock.json` lists every tool the door
 * publishes, in published order, with the REST mirrors that reach it, plus
 * every route a token reaches. `scripts/tests/route-lock.test.ts` fails CI when
 * the live list drifts from it, and when llms.txt, llms-full.txt, the in-app
 * Developer page or /developers names a tool or route that is not live.
 *
 * A tool is retired in three steps, never by deleting its line: `deprecated`
 * (it keeps working and answers with Deprecation + Sunset), then on or after
 * `sunset` (at least 30 days later) `removed`.
 */
export interface LockedTool {
  name: string;
  mirrors?: string[];
  /** A spec-declared mirror the live door does not serve (only the undeployed apps/mcp-server REST does).
   *  The docs may not name it; wiring it or dropping it is S32's call. */
  mirrors_unserved?: string[];
  /** Published only with this env switch on (`cvl_ask`). */
  only_when?: string;
  deprecated?: string;
  sunset?: string;
  successor?: string;
  removed?: string;
}
export interface RouteLock {
  tools: LockedTool[];
  routes: string[];
  /** The MCP door's own helpers, which `tools/list` shows last. */
  helpers?: string[];
  /** Routes outside the token allowlist that the docs may name (device login). */
  documented?: string[];
}

export const ROUTE_LOCK = LOCK as RouteLock;

const midnight = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** RFC 9745 Deprecation, RFC 8594 Sunset, and the successor, for a deprecated tool; else nothing. */
export function deprecationHeaders(name: string, lock: RouteLock = ROUTE_LOCK): Record<string, string> {
  const tool = lock.tools.find((t) => t.name === name);
  if (!tool?.deprecated || !tool.sunset) return {};
  const headers: Record<string, string> = {
    Deprecation: `@${midnight(tool.deprecated) / 1000}`,
    Sunset: new Date(midnight(tool.sunset)).toUTCString(),
  };
  if (tool.successor) headers.Link = `</api/tools/${tool.successor}>; rel="successor-version"`;
  return headers;
}

/** The same response, carrying a deprecated tool's headers. */
export function withDeprecation(res: Response, name: string, lock: RouteLock = ROUTE_LOCK): Response {
  for (const [key, value] of Object.entries(deprecationHeaders(name, lock))) res.headers.set(key, value);
  return res;
}
