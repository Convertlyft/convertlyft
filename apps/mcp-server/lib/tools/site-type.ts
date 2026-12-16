/**
 * YOUR SITE'S TYPE over MCP (Page types epic, slice PT27).
 *
 *   siteTypeField      summary.site_type of cvl_page_types: {type, type_name, status, status_name,
 *                      reason, evidence}, candidates while it needs the owner, set_by once confirmed.
 *   cvl_set_site_type  pages:write, MCP only: `type`, and `dry_run` — a PREVIEW unless the call says
 *                      dry_run:false, as every PT19 write. Applied, the type is Confirmed, set by the app
 *                      by name (set_by 'app', the token's api_tokens.id stored, never answered).
 *
 * One implementation: the store's own setSiteType / previewSetSiteType (packages/db/src/page-types/
 * site-type.ts), the ones the room's route calls. No answer carries the job's internal columns (the
 * mix, the question asked, its answer) or says how a type was reached; the evidence class follows the
 * status, as for a page: confirmed is a record (indexed), estimated and needs-you are estimates.
 */
import {
  SITE_TYPES, SITE_TYPE_LABELS, SITE_TYPE_ONE, previewSetSiteType, readSiteType, setSiteType,
  type SiteType, type SiteTypeView,
} from '../../../../packages/db/src/page-types/site-type';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { STATUS_NAMES, typeEvidence } from './page-types';
import { appActor } from './page-type-writes';

const ASK = 'Show the owner this preview and ask before applying. Apply only on their yes in this chat, with dry_run:false.';

/** The site's type as an answer carries it; null when the site has none yet. */
export function siteTypeField(v: SiteTypeView | null) {
  if (!v) return null;
  const confirmed = v.status === 'confirmed';
  const by = confirmed && (v.setBy === 'you' || v.setBy === 'teammate' || v.setBy === 'app') ? v.setBy : null;
  return {
    type: v.type,
    type_name: v.type ? SITE_TYPE_LABELS[v.type] : null,
    status: v.status,
    status_name: STATUS_NAMES[v.status],
    ...(v.status === 'needs_you' && v.candidates
      ? { candidates: [...v.candidates], candidate_names: v.candidates.map((c) => SITE_TYPE_LABELS[c]) }
      : {}),
    reason: v.reason,
    ...(by ? { set_by: by } : {}),
    ...(by === 'app' && v.setByLabel ? { set_by_name: v.setByLabel } : {}),
    evidence: typeEvidence(v.status) as 'indexed' | 'modelled',
  };
}

/** summary.site_type of cvl_page_types. */
export async function siteTypeSummary(ctx: ToolContext) {
  return siteTypeField(await readSiteType(ctx.db, ctx.workspaceId));
}

export const setSiteTypeTool: McpTool = {
  ...spec('cvl_set_site_type'),
  async run(ctx: ToolContext, args: Record<string, unknown>) {
    if (!(SITE_TYPES as readonly string[]).includes(args.type as string)) {
      throw new ToolFailure(`type must be one of: ${SITE_TYPES.join(', ')}.`, { code: 'bad_type', allowed: SITE_TYPES });
    }
    const type = args.type as SiteType;
    const actor = await appActor(ctx);
    const head = {
      evidence: 'indexed' as const, type, type_name: SITE_TYPE_LABELS[type],
      sentence: `Set your site to ${SITE_TYPE_ONE[type]}`,
    };
    // Apply ONLY on an explicit boolean false.
    if (args.dry_run !== false) {
      const p = await previewSetSiteType(ctx.db, ctx.workspaceId, type);
      return {
        ...head, dry_run: true, applied: false, now: siteTypeField(p.now), would_change: p.wouldChange,
        next: [{ tool: 'cvl_set_site_type', args_prefilled: { type, dry_run: false }, why: ASK }],
      };
    }
    const r = await setSiteType(ctx.db, ctx.workspaceId, type, actor);
    return { ...head, dry_run: false, applied: true, changed: r.changed, status: 'confirmed' as const, set_by: 'app' as const, set_by_name: actor.label };
  },
};
