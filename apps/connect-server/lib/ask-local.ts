/**
 * READINGS THAT LIVE IN THIS SERVICE, NOT IN THE MCP CATALOGUE.
 *
 * Every other reading Ask can run is an `apps/mcp-server` tool, resolved by
 * name in `askToolCatalogue`. A reading that needs something only this service
 * holds — the GitHub App's private key, the connections table's custody rows —
 * cannot live there, so it is built here and merged into the catalogue FIRST
 * (`runAskTools(…, { local })`), with the same `McpTool` shape and the same
 * response budget applied on the way out.
 *
 * ONE TOOL TODAY: `cvl_github_access` from `lib/ask-github.ts` (DESIGN.md
 * D6). It reads the github connection row, mints an installation token
 * through `mintInstallationToken`, probes the chosen repository, and answers
 * `{installed, status, repository, can_push}` — never the repository's name,
 * never the token. `env` and `fetchImpl` are the two things it needs and
 * nothing in the MCP context carries.
 */
import type { EnvMap } from './config.ts';
import type { McpTool } from '../../mcp-server/lib/registry.ts';
import { githubAccessTool } from './ask-github.ts';
import { askWriteTools } from './ask-actions.ts';
import { crawlOnPress } from './ask-actions-outward.ts';
import { experimentResultsTool, exploreTool, pageElementsTool } from './ask-explore.ts';
import { GITHUB_CONNECTOR } from '../../../packages/db/src/features.ts';
import { GITHUB_ONLY_ASK_TOOLS } from './ask-tools.ts';

export function localAskTools(env: EnvMap, fetchImpl: typeof fetch, opts: { canPress?: boolean } = {}): McpTool[] {
  // THE VERBS RIDE THE SAME SEAM AS THE LOCAL READING (2026-08-31), so a write
  // gets the step frames, the response budget, the honest principal and the
  // refusal shape that `runAskTools` already gives every tool — rather than a
  // second execution path with its own half of each.
  const tools = [githubAccessTool(env, fetchImpl), exploreTool(), experimentResultsTool(), pageElementsTool(), ...askWriteTools()];
  // A person can press, so the crawl waits for them (ask-actions-outward.ts) and
  // stands in for the catalogue's in-process one. Only a token turn says it cannot.
  if (opts.canPress ?? true) tools.unshift(crawlOnPress());
  // The GitHub connector is off (owner ruling 2026-10-14): its two tools stay written, unregistered.
  return GITHUB_CONNECTOR ? tools : tools.filter((t) => !GITHUB_ONLY_ASK_TOOLS.has(t.name));
}
