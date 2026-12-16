/**
 * CVL-340 Story 10 — attribution and conversion paths over MCP (docs/EPIC-attribution-module.md).
 * Same engine and argument contract as /api/reports/attribution and /api/reports/conversion-paths.
 * Every figure is measured: counted from this site's own visits, with `conversions` as its denominator.
 */
import { attributeConversions, conversionPaths, loadJourneys, MODELS, parseAttributionParams, type Model } from '../../../../packages/db/src/attribution';
import { notAVisitSessions } from '../../../../packages/db/src/reports';
import { dayInstants } from '../../../../packages/db/src/behaviour-rules';
import { ToolFailure, readWindowChecked, spec, type McpTool, type ToolContext } from '../registry';
import { purchaseStage } from './data';

/** CVL-582 S17c GATE 7 (review of #2031): a read over a month this site archived refuses in plain words, on every door
 *  (MCP, /api/tools/<name>), never "failed on our side" (as data.ts's cvl_kpi does). */
const archivedAsRefusal = (error: { code?: string; message?: string; months?: string[] }): never => {
  if (error?.code === 'archived') throw new ToolFailure(String(error.message), { code: 'archived', months: error.months ?? [] });
  throw error;
};
import { sourceLabel } from './sources';

const LIMIT =
  'Shares and paths follow one browser. Paths cannot follow a person across devices unless the site identifies them, and Safari forgets returning visitors after 7 days — so multi-visit paths are a lower bound.';

async function setup(ctx: ToolContext, args: Record<string, unknown>) {
  const window = await readWindowChecked(args, ctx, ctx.reportZone);
  const instants = dayInstants(window.from, window.to, window.time_zone);
  const params = parseAttributionParams((k) => {
    const v = args[k];
    return v === undefined || v === null ? null : String(v);
  });
  if (!params.ok) throw new ToolFailure(params.error, { code: 'bad_argument' });
  const opts = { ...params.value, ...instants, purchaseStageId: await purchaseStage(ctx) };
  const notAVisit = await notAVisitSessions(ctx.db, ctx.workspaceId, { ...instants, includeInternal: false });
  return { window, opts, notAVisit };
}

export const attribution: McpTool = {
  ...spec('cvl_attribution'),
  async run(ctx, args) {
    const models = (Array.isArray(args.models) && args.models.length ? args.models : ['last_non_direct']) as Model[];
    if (models.length > MODELS.length || new Set(models).size !== models.length || models.some((m) => !MODELS.includes(m))) {
      throw new ToolFailure(`models takes any of ${MODELS.join(', ')}, each once`, { code: 'bad_argument' });
    }
    const { window, opts, notAVisit } = await setup(ctx, args);
    // QA-012: one read of the journeys, every model credited from it (was one read per model).
    const journeys = await loadJourneys(ctx.db, ctx.workspaceId, opts).catch(archivedAsRefusal);
    const results = await Promise.all(models.map((model) => attributeConversions(ctx.db, ctx.workspaceId, { ...opts, model }, journeys)));
    const first = results[0]!;
    return {
      evidence: 'measured',
      window,
      lookback_days: first.lookback_days,
      goal: first.goal,
      first_purchase_only: first.first_purchase_only,
      group_by: first.group_by,
      conversions: first.conversions,
      denominator: 'the sales, enquiries or sign-ups counted, deduped by order id; every model’s shares sum to it',
      no_tracked_visit: first.no_tracked_visit,
      set_aside_likely_bot: first.set_aside_likely_bot,
      multi_visit_buyers: first.multi_visit_buyers,
      avg_visits_to_convert: first.avg_visits_to_convert,
      avg_days_to_convert: first.avg_days_to_convert,
      not_a_visit_sessions: notAVisit,
      // CVL-388 S15a: group source rows carry Traffic › Sources' words.
      models: results.map((r) => ({
        model: r.model,
        rows: r.group_by === 'source' ? r.rows.map((row) => ({ ...row, label: sourceLabel(row.channel) })) : r.rows,
      })),
      limit: LIMIT,
    };
  },
};

export const conversionPathsTool: McpTool = {
  ...spec('cvl_conversion_paths'),
  async run(ctx, args) {
    const { window, opts, notAVisit } = await setup(ctx, args);
    const r = await conversionPaths(ctx.db, ctx.workspaceId, opts).catch(archivedAsRefusal);
    return {
      evidence: 'measured',
      window,
      lookback_days: r.lookback_days,
      goal: r.goal,
      first_purchase_only: r.first_purchase_only,
      group_by: r.group_by,
      conversions: r.conversions,
      denominator: 'the sales, enquiries or sign-ups counted; each path’s share is its buyers over this',
      no_tracked_visit: r.no_tracked_visit,
      set_aside_likely_bot: r.set_aside_likely_bot,
      not_a_visit_sessions: notAVisit,
      // ponytail: 10 visit ids per path keep the answer (and its receipt) small; the API returns all.
      paths: r.paths.map((p) => ({ ...p, session_ids: p.session_ids.slice(0, 10) })),
      length_histogram: r.length_histogram,
      time_histogram: r.time_histogram,
      limit: LIMIT,
    };
  },
};
