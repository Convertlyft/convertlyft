import { getDb, isUuid } from '@convertlyft/db';
import { authErrorResponse, authenticateReader } from '../../../lib/auth';
import {
  applyLeakDetection,
  computeStageReport,
  round4,
  type CoreStage,
} from '../../../lib/funnel-core';
import { parseWindow } from '../../../lib/window';
import { archivedScopeRefusal } from '../../../lib/report-scope';
import { MIN_SAMPLE } from '../../../../../packages/db/src/behaviour-rules';

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function normalizeFilter(value: string | null): string | null {
  if (value === null) return null;
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

interface StageReport extends CoreStage {
  revenue_total: number | null;
  attribution_fallback_count?: number;
}

/**
 * GET /api/funnel-report?funnel_id=&from=&to=&source=&campaign=&include_internal=
 *
 * Stage conversion per the PRD binary oracle (see lib/funnel-core.ts) plus
 * the private-only layers: per-stage revenue, the loyalty metrics block,
 * S9 source/campaign filters, and internal-traffic opt-in.
 *
 * Auth: secret_key query param OR signed session cookie (reader model).
 * A funnel outside the caller's workspace is a 404 — no existence leak.
 */
export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const auth = await authenticateReader(req, url, 'reports:read');
  if (!auth.ok) {
    return authErrorResponse(auth);
  }

  const funnelId = url.searchParams.get('funnel_id');
  if (!funnelId) {
    return Response.json({ error: 'funnel_id query parameter is required' }, { status: 400 });
  }
  // CVL-25 / M4: `getFunnelWithStages` compares this against a `uuid` column,
  // so a malformed value was a driver error and a 500 rather than the 404 the
  // handler already returns for a funnel that is not the caller's. Same answer
  // as an unknown funnel, deliberately — a caller learns nothing from the
  // difference between "no such funnel" and "not yours".
  if (!isUuid(funnelId)) {
    return Response.json({ error: 'funnel not found' }, { status: 404 });
  }

  const window = parseWindow(url.searchParams.get('from'), url.searchParams.get('to'));
  if (!window.ok) {
    return Response.json({ error: window.error }, { status: 400 });
  }

  // S9 filters: exact match on utm_source / utm_campaign, case-insensitive
  // (normalized lowercase here; the SQL lowercases the stored side). Events
  // without the property never match an active filter. Unknown values simply
  // match nothing (zeros) — not an error.
  const sourceFilter = normalizeFilter(url.searchParams.get('source'));
  const campaignFilter = normalizeFilter(url.searchParams.get('campaign'));

  // S3: attribution scope — first-touch vs last-touch. Default last = the
  // pre-S3 behavior; unrecognized values are a 400, never a silent guess.
  const attributionRaw = url.searchParams.get('attribution') ?? 'last';
  if (attributionRaw !== 'first' && attributionRaw !== 'last') {
    return Response.json(
      { error: "attribution must be 'first' or 'last'" },
      { status: 400 },
    );
  }
  // Guard above proved the value; narrow off the widened `string` type.
  const attributionParam = attributionRaw as 'first' | 'last';

  // S4: ordered mode. window_days REQUIRED with ordered (integer 1-365, 400
  // naming the param — no implicit default window); ignored with unordered.
  const modeParam = url.searchParams.get('mode') ?? 'unordered';
  if (modeParam !== 'ordered' && modeParam !== 'unordered') {
    return Response.json({ error: "mode must be 'ordered' or 'unordered'" }, { status: 400 });
  }
  let windowDays: number | null = null;
  if (modeParam === 'ordered') {
    const raw = url.searchParams.get('window_days');
    const parsed = raw !== null && /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) {
      return Response.json(
        { error: 'window_days is required with mode=ordered and must be an integer between 1 and 365' },
        { status: 400 },
      );
    }
    windowDays = parsed;
  }

  const db = await getDb();
  const funnel = await db.getFunnelWithStages(funnelId);
  if (!funnel || funnel.workspace_id !== auth.workspaceId) {
    return Response.json({ error: 'funnel not found' }, { status: 404 });
  }
  // CVL-582 S17c GATE: the window (no from: all time) over a month this site archived is a 400 that names it, not zeros.
  const archived = await archivedScopeRefusal(db.rawDriver(), { workspaceId: auth.workspaceId, opts: window });
  if (archived) return archived;

  const scope = {
    from: window.from,
    to: window.to,
    includeInternal: url.searchParams.get('include_internal') === 'true',
    source: sourceFilter,
    campaign: campaignFilter,
    attribution: attributionParam,
  };

  const core = await computeStageReport(
    db,
    funnel,
    scope,
    modeParam === 'ordered' ? { windowDays: windowDays! } : undefined,
  );

  // Private layer 1: per-stage revenue (null where no revenue-bearing events).
  const revenueSums = await db.stageRevenueSums(auth.workspaceId, funnelId, scope);
  // S3: in first-touch mode, surface how much of each stage count was
  // credited via last-touch fallback (visitors with no stored first_touch).
  const fallbackCounts =
    attributionParam === 'first' ? await db.stageFallbackCounts(auth.workspaceId, funnelId, scope) : null;
  const stages: StageReport[] = core.map((stage, i) => {
    const revenue = revenueSums.get(funnel.stages[i]!.id);
    return {
      ...stage,
      revenue_total: revenue !== undefined ? round2(revenue) : null,
      ...(fallbackCounts
        ? { attribution_fallback_count: fallbackCounts.get(funnel.stages[i]!.id) ?? 0 }
        : {}),
    };
  });

  // Private layer 2: the loyalty metrics block.
  const purchaseStageRow = funnel.stages.find((s) => s.key === 'purchase');
  const loyalty: {
    purchasers: number;
    repurchasers: number;
    repurchase_rate: number | null;
    time_to_second_order_median_hours: number | null;
  } = {
    purchasers: 0,
    repurchasers: 0,
    repurchase_rate: null,
    time_to_second_order_median_hours: null,
  };
  if (purchaseStageRow) {
    const byVisitor = await db.purchaseTimestampsByVisitor(auth.workspaceId, funnelId, purchaseStageRow.id, scope);
    const deltasHours: number[] = [];
    for (const timestamps of byVisitor.values()) {
      if (timestamps.length >= 2) {
        deltasHours.push((Date.parse(timestamps[1]!) - Date.parse(timestamps[0]!)) / 3_600_000);
      }
    }
    deltasHours.sort((a, b) => a - b);
    loyalty.purchasers = byVisitor.size;
    loyalty.repurchasers = deltasHours.length;
    if (loyalty.purchasers > 0) {
      loyalty.repurchase_rate = round4(loyalty.repurchasers / loyalty.purchasers);
    }
    if (deltasHours.length > 0) {
      const mid = Math.floor(deltasHours.length / 2);
      const median =
        deltasHours.length % 2 === 1
          ? deltasHours[mid]!
          : (deltasHours[mid - 1]! + deltasHours[mid]!) / 2;
      loyalty.time_to_second_order_median_hours = Math.round(median * 10) / 10;
    }
  }

  // CVL-388 (owner grill Q4: one floor everywhere): the KPI report's floor — raised by the workspace, never lowered.
  const threshold = Math.max(MIN_SAMPLE, await db.getLeakMinSample(auth.workspaceId));
  const sufficientData = applyLeakDetection(stages, threshold);

  // Top-level revenue = the purchase stage's total (per-stage field stays
  // authoritative; identical for the default funnel).
  const purchaseStage = stages.find((s) => s.stage_key === 'purchase');

  return Response.json({
    funnel_id: funnelId,
    window: { from: window.from, to: window.to },
    filters: { source: sourceFilter, campaign: campaignFilter },
    attribution: attributionParam,
    mode: modeParam,
    window_days: windowDays,
    // S1: attribution epoch — campaign-filtered counts before this timestamp
    // are undercounted (session UTM attribution did not exist yet).
    attribution_since: await db.attributionSince(),
    // CVL-336 B1: the commerce data floor. Conversion figures over a window
    // starting before this timestamp mix measured and unmeasured days —
    // [removed when published: a note that named a real site or a private business detail]
    // declared it. Null = no commerce event has ever landed.
    commerce_since: await db.commerceSince(auth.workspaceId),
    threshold,
    sufficient_data: sufficientData,
    revenue_total: purchaseStage?.revenue_total ?? null,
    loyalty,
    stages,
  });
}
