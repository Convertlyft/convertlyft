import { getDb } from '@convertlyft/db';
import { authErrorResponse, authenticateReader } from '../../../../lib/auth';
import { parseWindow } from '../../../../lib/window';
import { archivedScopeRefusal } from '../../../../lib/report-scope';

const DIRECT = 'Direct / unknown';
const MAX_TREND_BUCKETS = 30;

function sourceOf(utmSource: string | null, referrer: string | null): string {
  if (utmSource) return utmSource;
  if (referrer) {
    try {
      return new URL(referrer).hostname;
    } catch {
      return referrer;
    }
  }
  return DIRECT;
}

/**
 * GET /api/funnel-report/drilldown?funnel_id=&stage_key=&from=&to=&group_by=
 *
 * Per-stage detail: top sources (utm_source, else referrer hostname, else
 * "Direct / unknown"; unique visitors, top 5), event counts by event_key
 * (raw counts), and a daily visitor trend (UTC days, unique visitors, at
 * most 30 most recent buckets). Same mapped/in-window rules as the report;
 * internal traffic excluded unless include_internal=true.
 * Same reader auth; foreign funnel -> 404.
 *
 * S2: group_by parameter supports 'source' (default) or 'referring_path'
 * to group by referrer path instead of utm_source/referrer hostname.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'sessions:read');
  if (!auth.ok) {
    return authErrorResponse(auth);
  }

  const funnelId = url.searchParams.get('funnel_id');
  const stageKey = url.searchParams.get('stage_key');
  if (!funnelId || !stageKey) {
    return Response.json(
      { error: 'funnel_id and stage_key query parameters are required' },
      { status: 400 },
    );
  }

  const groupBy = (url.searchParams.get('group_by') ?? 'source') as 'source' | 'referring_path';
  if (groupBy !== 'source' && groupBy !== 'referring_path') {
    return Response.json(
      { error: "group_by must be 'source' or 'referring_path'" },
      { status: 400 },
    );
  }

  const window = parseWindow(url.searchParams.get('from'), url.searchParams.get('to'));
  if (!window.ok) {
    return Response.json({ error: window.error }, { status: 400 });
  }

  const db = await getDb();
  const funnel = await db.getFunnelWithStages(funnelId);
  if (!funnel || funnel.workspace_id !== auth.workspaceId) {
    return Response.json({ error: 'funnel not found' }, { status: 404 });
  }
  // CVL-582 S17c GATE: the window (no from: all time) over a month this site archived is a 400 that names it, not zeros.
  const archived = await archivedScopeRefusal(db.rawDriver(), { workspaceId: auth.workspaceId, opts: window });
  if (archived) return archived;
  const stage = funnel.stages.find((s) => s.key === stageKey);
  if (!stage) {
    return Response.json({ error: 'stage not found' }, { status: 404 });
  }

  const includeInternal = url.searchParams.get('include_internal') === 'true';
  // S9: same filtered event set as the report (one scope drives everything).
  const norm = (v: string | null) => {
    const n = (v ?? '').trim().toLowerCase();
    return n.length > 0 ? n : null;
  };
  const scope = {
    from: window.from,
    to: window.to,
    includeInternal,
    source: norm(url.searchParams.get('source')),
    campaign: norm(url.searchParams.get('campaign')),
  };
  const rows = await db.stageEventRows(auth.workspaceId, funnelId, stage.id, scope);

  const dimensionVisitors = new Map<string, Set<string>>();
  const eventCounts = new Map<string, number>();
  const dayVisitors = new Map<string, Set<string>>();

  for (const row of rows) {
    // S2: group by referring_path or source based on group_by parameter
    const groupKey = groupBy === 'referring_path'
      ? (row.referring_path || '(unknown)')
      : sourceOf(row.utm_source, row.referrer);

    let dimensionSet = dimensionVisitors.get(groupKey);
    if (!dimensionSet) dimensionVisitors.set(groupKey, (dimensionSet = new Set()));
    dimensionSet.add(row.visitor_id);

    eventCounts.set(row.event_key, (eventCounts.get(row.event_key) ?? 0) + 1);

    const day = row.occurred_at.slice(0, 10); // canonical UTC ISO -> YYYY-MM-DD
    let daySet = dayVisitors.get(day);
    if (!daySet) dayVisitors.set(day, (daySet = new Set()));
    daySet.add(row.visitor_id);
  }

  const byCountDesc = <T>(a: [string, T], b: [string, T], count: (e: [string, T]) => number) =>
    count(b) - count(a) || a[0].localeCompare(b[0]);

  const dimensionLabel = groupBy === 'referring_path' ? 'referring_page' : 'source';
  const top_dimensions = [...dimensionVisitors.entries()]
    .sort((a, b) => byCountDesc(a, b, (e) => e[1].size))
    .slice(0, 5)
    .map(([dimension, visitors]) => ({ [dimensionLabel]: dimension, visitors: visitors.size }));

  const event_counts = [...eventCounts.entries()]
    .sort((a, b) => byCountDesc(a, b, (e) => e[1]))
    .map(([event_key, count]) => ({ event_key, count }));

  const trend = [...dayVisitors.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-MAX_TREND_BUCKETS)
    .map(([date, visitors]) => ({ date, visitors: visitors.size }));

  // Abandonment (S5): intent-stage drill-down only — unique intent visitors
  // vs the subset who also purchased in-window. Null on all other stages.
  let abandonment: {
    intent_visitors: number;
    purchased_visitors: number;
    abandoned_visitors: number;
    abandonment_rate: number | null;
  } | null = null;
  if (stageKey === 'intent') {
    const purchaseStage = funnel.stages.find((s) => s.key === 'purchase');
    if (purchaseStage) {
      const { intentVisitors, purchasedVisitors } = await db.intentPurchaseVisitorCounts(
        auth.workspaceId,
        funnelId,
        stage.id,
        purchaseStage.id,
        scope,
      );
      abandonment = {
        intent_visitors: intentVisitors,
        purchased_visitors: purchasedVisitors,
        abandoned_visitors: intentVisitors - purchasedVisitors,
        abandonment_rate:
          intentVisitors > 0
            ? Math.round(((intentVisitors - purchasedVisitors) / intentVisitors) * 10000) / 10000
            : null,
      };
    }
  }

  // The list keeps its contract key: top_sources (S2's group_by=referring_path answers top_referring_pages).
  // fc2eabcba named the key after the dimension ("source"), which every reader of top_sources lost; that key
  // stays beside it for a caller that read it since 2026-08-23 (changelog says when it goes).
  return Response.json({
    stage_key: stageKey,
    [groupBy === 'referring_path' ? 'top_referring_pages' : 'top_sources']: top_dimensions,
    [dimensionLabel]: top_dimensions,
    event_counts,
    trend,
    abandonment,
  });
}
