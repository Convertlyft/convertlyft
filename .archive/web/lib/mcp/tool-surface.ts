import { executesImmediately } from '../../../../packages/tools/src/classes';
import { PUBLIC_TOOL_NAMES } from '../../../../packages/tools/src/public-tool-specs';
import type { ToolOutputSchema } from '../../../../packages/tools/src/output-schemas';
import { annotationsOf, classOf, publishedInputSchema } from './door-shape';
import { ToolFailure, visibleTools, type McpTool } from './registry';
import { withFieldsArgument } from './response-budget';
import { provideUnlistedReads, SKILL_OUTPUT_SCHEMAS, SKILL_READ, SKILL_TOOLS } from './skill-tools';
import { holdsScope } from './scopes';
import { skillIndex } from './skills';
import { oneLine, rank } from './tool-search';
import { didYouMean } from '../../../../packages/tools/src/arg-check';

/**
 * AGENT SURFACE S10 (D14) — FEWER TOOLS LOADED UP FRONT.
 *
 * `tools/list` used to publish every tool (67 on production, 2026-10-09). A
 * client loads every schema into the model's context before the first word, so
 * the default list is now a CORE SET: the start-here reads, every write and
 * spend tool (D14: a write is never hidden behind a runner — a person must see
 * it), the four no-account tools, and two helpers:
 *
 *   cvl_search_tools  returns the full schema of any tool on this connection.
 *   cvl_call_read     runs a READ-class tool by name. The transport re-enters
 *                     its own `callTool` with the inner name, so scope, the
 *                     class gate and `checkArguments` are the direct call's,
 *                     not a copy of them.
 *
 * The connection URL can widen or narrow the list:
 *   ?features=seo,behaviour,errors,site,workspace (or all)  adds whole groups.
 *   ?read_only=true  lists no write or spend tool and refuses one called directly.
 *
 * Leaving a tool out of the list does not make it unreachable by a direct call:
 * a client that cached yesterday's full list keeps working.
 */

export const SEARCH_TOOLS = 'cvl_search_tools';
export const CALL_READ = 'cvl_call_read';

/** The reads loaded up front. Writes and spends join by class, so a new one cannot be left out. */
const CORE_READS = new Set([
  'cvl_whoami',
  'cvl_kpi',
  'cvl_explain',
  'cvl_behavior_report',
  'cvl_check_claim',
  'cvl_change_preview',
  // CVL-340 Story 10: which channels earned the sales, and the paths buyers took.
  'cvl_attribution',
  'cvl_conversion_paths',
  // CVL-388 S9: What to do, the first thing an agent should read about what to fix.
  'cvl_todos_list',
  // CVL-399 item 2: the improving-search-rankings skill's own reads, listed rather than behind cvl_call_read.
  'cvl_seo_flow',
  'cvl_seo_audit',
  'cvl_site_pages',
  'cvl_seo_opportunities',
  'cvl_seo_backlinks',
  // CVL-878: what the owner says the site is and wants, read before advice or copy.
  'cvl_site_context',
  // CVL-878: what was already found and decided here (the notes Ask and the owner keep), read before advice too.
  'cvl_recall',
  ...PUBLIC_TOOL_NAMES,
]);

/** One group per read tool outside the core set. `?features=` names groups. */
const GROUP: Record<string, string> = {
  cvl_sessions_search: 'behaviour', cvl_sessions_summary: 'behaviour', cvl_replays_list: 'behaviour',
  cvl_dead_clicks: 'behaviour', cvl_rage_clicks: 'behaviour', cvl_form_friction: 'behaviour',
  cvl_page_attention: 'behaviour', cvl_page_conversions: 'behaviour', cvl_funnels_list: 'behaviour',
  cvl_replay_moment: 'behaviour', cvl_funnel_report: 'behaviour', cvl_paths: 'behaviour',
  // CVL-889 S6: the visits that stopped at a funnel step.
  cvl_funnel_stopped: 'behaviour',
  // CVL-898: one page's clicks, element by element.
  cvl_click_map: 'behaviour',
  // CVL-994 C8 S2: the workbench's reads the door did not have.
  cvl_breakdown: 'behaviour', cvl_breakdown_fields: 'behaviour', cvl_visitors_list: 'behaviour', cvl_visitor_trail: 'behaviour', cvl_outbound_links: 'behaviour',
  cvl_heatmap: 'behaviour', cvl_live_feed: 'behaviour', cvl_watch: 'behaviour',
  cvl_attribution: 'behaviour', cvl_conversion_paths: 'behaviour',
  // CVL-474: the shop-journey reads, reached through cvl_call_read.
  cvl_page_baselines: 'behaviour', cvl_checkout_values: 'behaviour', cvl_traffic_breakdown: 'behaviour',
  cvl_site_search: 'behaviour', cvl_checkout_health: 'behaviour',
  cvl_issues_list: 'errors', cvl_issue_detail: 'errors', cvl_error_brief: 'errors',
  cvl_site_pages: 'site', cvl_page_content: 'site', cvl_page_speed: 'site', cvl_page_types: 'site', cvl_page_type_rules: 'site', cvl_forms: 'site', cvl_event_meanings: 'site',
  cvl_crawl_status: 'site', cvl_crawl_page: 'site', cvl_install_verify: 'site',
  cvl_workspaces_list: 'workspace', cvl_connections_list: 'workspace', cvl_recall: 'workspace',
  cvl_proposals_list: 'workspace',
  // CVL-388 S9: one to-do (the list is core).
  cvl_todo_detail: 'workspace',
  cvl_ask: 'workspace',
  // Agent Surface S11: usage and the budget, on request.
  cvl_usage: 'workspace',
  // CVL-878: what the owner wrote about the site (SEO › Settings).
  cvl_site_context: 'workspace',
};

export const FEATURES = ['behaviour', 'seo', 'errors', 'site', 'workspace', 'all'] as const;

/** The group a tool belongs to, or undefined for one nobody has placed (a test fails on that). */
export function featureOf(name: string): string | undefined {
  return GROUP[name] ?? (name.startsWith('cvl_seo_') ? 'seo' : undefined);
}

export const isWriteTool = (tool: McpTool): boolean => !executesImmediately(classOf(tool));
const inCore = (tool: McpTool) => CORE_READS.has(tool.name) || isWriteTool(tool);

export interface Surface {
  features: ReadonlySet<string>;
  readOnly: boolean;
}

export type SurfaceParse = { ok: true; surface: Surface } | { ok: false; unknown: string[] };

/** `?features=` and `?read_only=` off the connection URL. Any read_only value but false/0 is read-only. */
export function parseSurface(url: URL): SurfaceParse {
  const asked = (url.searchParams.get('features') ?? '').split(',').map((f) => f.trim().toLowerCase()).filter(Boolean);
  const unknown = asked.filter((f) => !(FEATURES as readonly string[]).includes(f));
  if (unknown.length) return { ok: false, unknown };
  const ro = url.searchParams.get('read_only');
  return { ok: true, surface: { features: new Set(asked), readOnly: ro !== null && ro !== 'false' && ro !== '0' } };
}

/** Whether `tools/list` on this connection shows the tool. */
export function isListed(tool: McpTool, surface: Surface): boolean {
  if (surface.readOnly && isWriteTool(tool)) return false;
  if (surface.features.has('all') || inCore(tool)) return true;
  const group = featureOf(tool.name);
  return group !== undefined && surface.features.has(group);
}

// ── The two helpers ───────────────────────────────────────────────────────

const NO_RUN = async (): Promise<never> => {
  // The transport answers cvl_call_read itself (it re-enters callTool); run() is never the path.
  throw new ToolFailure('cvl_call_read is answered by the door, not run as a tool.', { code: 'not_runnable' });
};

const searchSchema = {
  type: 'object' as const,
  properties: {
    query: { type: 'string', maxLength: 200, description: 'Words for what you want to know, like "rage clicks on a page" or "keyword rankings". A tool name works too.' },
    limit: { type: 'integer', minimum: 1, description: 'How many tools to return, at most 10. Default 5.' },
    schema: { type: 'boolean', description: 'true adds each tool’s full inputSchema, scopes and labels. Default false: name, title and one line.' },
  },
  required: ['query'],
};

const callReadSchema = {
  type: 'object' as const,
  properties: {
    name: { type: 'string', description: 'The read tool to run, as cvl_search_tools named it.' },
    arguments: { type: 'object', description: 'Its arguments, as its inputSchema describes them.' },
  },
  required: ['name'],
};

export const SURFACE_OUTPUT_SCHEMAS: Record<string, ToolOutputSchema> = {
  [SEARCH_TOOLS]: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      tools_on_this_connection: { type: 'integer', description: 'How many tools this connection can reach, listed or not.' },
      matches: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string', description: 'The first sentence; schema:true for the inputSchema.' },
            class: { type: 'string', enum: ['read', 'view', 'write', 'spend'] },
            listed: { type: 'boolean', description: 'Already in this connection’s tool list.' },
            call_with: { type: 'string', enum: ['direct', 'cvl_call_read'], description: 'direct: call it by name. cvl_call_read: run it through that tool.' },
            feature: { type: 'string', description: 'With schema:true. The ?features= group that lists it, or core.' },
            scopes: { type: 'array', items: { type: 'string' }, description: 'With schema:true.' },
            inputSchema: { type: 'object', description: 'With schema:true.' },
            annotations: { type: 'object', description: 'With schema:true.' },
          },
          required: ['name', 'title', 'description', 'class', 'listed', 'call_with'],
        },
      },
      already_listed: {
        type: 'array',
        items: { type: 'string' },
        description: 'Tools in your list that also match. They are left out of matches: call them directly.',
      },
      skills: {
        type: 'array',
        description: 'Skills (step-by-step playbooks) that match. Open one with cvl_skill_read.',
        items: {
          type: 'object',
          properties: { name: { type: 'string' }, description: { type: 'string' }, read_with: { type: 'string' } },
          required: ['name', 'description', 'read_with'],
        },
      },
    },
    required: ['query', 'tools_on_this_connection', 'matches', 'already_listed', 'skills'],
  },
  // Whatever the inner read tool returns: its own schema is in cvl_search_tools' answer.
  // `next` is the inner tool's own: hints on most, a page cursor on the SEO reads.
  [CALL_READ]: { type: 'object', properties: { next: { description: 'The inner tool’s own `next`: follow-up hints, or a page cursor.' } }, required: [] },
  ...SKILL_OUTPUT_SCHEMAS,
};

const SKILL_DOCS = skillIndex().map((s) => ({ name: s.name, title: s.name.replace(/-/g, ' '), description: s.description, changes: false }));

/** The helpers, built for this connection: the tools it can reach and the list it shows. Skills last (backlog 20). */
export function surfaceTools(reachable: readonly McpTool[], surface: Surface): McpTool[] {
  const searchable = reachable.filter((t) => !(surface.readOnly && isWriteTool(t)));
  const search: McpTool = {
    name: SEARCH_TOOLS,
    title: 'Find a tool',
    description:
      'Find a Convertlyft tool that is not in your tool list, and the skills (step-by-step playbooks) that fit. Your list holds a core set; ' +
      'behaviour, SEO, errors, site and workspace reads are here. Answers name, title and one line per tool; schema:true adds the input schema. ' +
      'Run a read it finds with cvl_call_read. Writes are always in your list already: call them directly.',
    inputSchema: searchSchema,
    scopes: [],
    class: 'read',
    async run(_ctx, args) {
      const query = String(args.query ?? '');
      const limit = Math.min(10, Math.max(1, Number.isInteger(args.limit) ? (args.limit as number) : 5));
      const full = args.schema === true;
      const exact = query.trim().toLowerCase();
      const ranked = rank(searchable.map((tool) => ({ name: tool.name, title: tool.title, description: tool.description, changes: isWriteTool(tool), tool })), query);
      // Backlog 18: a tool already in the list is named, not described again, unless asked for by name.
      const listedHits = ranked.filter(({ doc }) => isListed(doc.tool, surface) && doc.name !== exact);
      const matches = ranked
        .filter((m) => !listedHits.includes(m))
        .slice(0, limit)
        .map(({ doc: { tool } }) => {
          const listed = isListed(tool, surface);
          const { title: _title, ...labels } = annotationsOf(tool);
          return {
            name: tool.name,
            title: tool.title,
            description: oneLine(tool.description),
            class: classOf(tool),
            listed,
            call_with: !isWriteTool(tool) && !listed ? 'cvl_call_read' : 'direct',
            ...(full
              ? {
                  feature: inCore(tool) ? 'core' : (featureOf(tool.name) ?? 'core'),
                  scopes: [...tool.scopes],
                  inputSchema: publishedInputSchema(withFieldsArgument(tool.inputSchema)),
                  annotations: labels,
                }
              : {}),
          };
        });
      const skills = rank(SKILL_DOCS, query)
        .filter((m) => m.score >= 3)
        .slice(0, 3)
        .map(({ doc }) => ({ name: doc.name, description: oneLine(doc.description), read_with: SKILL_READ }));
      return {
        query,
        tools_on_this_connection: searchable.length,
        matches,
        already_listed: listedHits.slice(0, 5).map(({ doc }) => doc.name),
        skills,
      };
    },
  };
  const callRead: McpTool = {
    name: CALL_READ,
    title: 'Run a read tool',
    description:
      'Run a Convertlyft READ tool that is not in your tool list, by name, with its arguments. It answers exactly as ' +
      'calling that tool directly would, with the same permissions. It refuses every write or spend tool: those are in ' +
      'your list and are called directly. Use cvl_search_tools to find the name and arguments.',
    inputSchema: callReadSchema,
    scopes: [],
    class: 'read',
    run: NO_RUN,
  };
  return [search, callRead, ...SKILL_TOOLS];
}

export type RunnerTarget = { ok: true; name: string; arguments: Record<string, unknown> } | { ok: false; code: string; message: string };

/**
 * What cvl_call_read may run. Only a READ-class tool, never a public one (their
 * per-address limits live on their own path) and never the runner itself.
 *
 * Backlog item 4: a top-level `fields` is the inner call's `fields` (sent in
 * both places, it is refused rather than one silently winning). `names` is
 * what an unknown name is compared against for a suggestion (item 106).
 */
export function runnerTarget(args: Record<string, unknown>, find: (name: string) => McpTool | undefined, names: readonly string[] = []): RunnerTarget {
  const name = typeof args.name === 'string' ? args.name : '';
  const inner = args.arguments;
  const asked = typeof inner === 'object' && inner !== null && !Array.isArray(inner) ? (inner as Record<string, unknown>) : {};
  if (args.fields !== undefined && asked.fields !== undefined) {
    return { ok: false, code: 'invalid_arguments', message: 'fields was sent twice, at the top level and inside arguments. Send it once.' };
  }
  const given = args.fields !== undefined ? { ...asked, fields: args.fields } : asked;
  if (PUBLIC_TOOL_NAMES.has(name)) {
    return { ok: false, code: 'call_directly', message: `${name} is always in your tool list and works without an account. Call it directly.` };
  }
  if (name === CALL_READ || name === SEARCH_TOOLS) {
    return name === SEARCH_TOOLS
      ? { ok: false, code: 'call_directly', message: `${SEARCH_TOOLS} is in your tool list. Call it directly.` }
      : { ok: false, code: 'not_a_read_tool', message: `${CALL_READ} cannot run itself.` };
  }
  // CVL-853: the skill tools are in every tool list, not behind the runner: say so instead of "no tool named".
  if (SKILL_TOOLS.some((t) => t.name === name)) {
    return { ok: false, code: 'call_directly', message: `${name} is in your tool list. Call it directly.` };
  }
  const tool = find(name);
  if (!tool) {
    const near = name ? didYouMean(name, names) : [];
    const hint = near.length ? ` Did you mean ${near.join(' or ')}?` : ' cvl_search_tools finds the right name.';
    return { ok: false, code: 'unknown_tool', message: `There is no tool named ${name || '(none given)'} on this connection.${hint}` };
  }
  if (classOf(tool) !== 'read') {
    return {
      ok: false,
      code: 'not_a_read_tool',
      message: `${name} changes something or spends, so ${CALL_READ} will not run it. It is in your tool list: call it directly, and it will ask for the owner's approval where it needs it.`,
    };
  }
  return { ok: true, name, arguments: given };
}

// CVL-446 #18: the reads a skill names that the default list leaves out, that this caller can run (cvl_skill_read).
provideUnlistedReads((text, ctx) => {
  const byName = new Map(visibleTools(ctx.scopedWorkspaceId).map((t) => [t.name, t]));
  const plain: Surface = { features: new Set(), readOnly: false };
  return [...new Set(text.match(/\bcvl_[a-z_]+/g) ?? [])].filter((name) => {
    const tool = byName.get(name);
    return tool !== undefined && name !== CALL_READ && name !== SEARCH_TOOLS && !isListed(tool, plain)
      && tool.scopes.every((scope) => holdsScope(ctx.scopes, scope));
  }).sort();
});
