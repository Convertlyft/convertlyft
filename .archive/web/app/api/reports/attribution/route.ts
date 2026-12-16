import { MODELS, attributeConversions, getDb, loadJourneys, notAVisitSessions, parseAttributionParams, type AttributionBucket, type Model } from '@convertlyft/db';
import { round4 } from '../../../../lib/funnel-core';
import { archivedResponse, resolveReportScope } from '../../../../lib/report-scope';

/**
 * GET /api/reports/attribution — the Paid media section (CVL-67 / S4):
 * channel / campaign / country -> sessions -> conversions -> revenue.
 *
 * Revenue is PER CURRENCY and never summed across currencies (PRD "Revenue",
 * no FX this phase). Sessions whose dimension was never captured land in the
 * "unknown" bucket — the 147 pre-enrichment prod pageviews keep their place
 * in the totals instead of disappearing; there is no backfill.
 *
 * Auth: the reader model — member -> 200, cross-tenant -> 403.
 */

/** channel_type values the tracker emits, in the product's plain words. An
 *  unrecognized value renders as stored — never renamed into a vendor. */
const CHANNEL_LABELS: Record<string, string> = {
  paid: 'Paid ads',
  organic_search: 'Organic search',
  direct: 'Direct',
  email: 'Email',
  social: 'Social',
  referral: 'Referral',
  campaign: 'Tagged campaign',
};

/** ISO-3166 code -> country name. A standard lookup, not a guess; a runtime
 *  without the ICU data renders the stored code as-is. */
function regionName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/**
 * A channel's Signal chip. `below` uses the same "20% relatively below the
 * benchmark" constant as the digest's leak detector, so one channel slipping
 * reads the same way in both surfaces.
 */
export type Signal = 'best' | 'steady' | 'below' | 'untagged' | null;
const BELOW_AVERAGE_RATIO = 0.8;

interface Row {
  key: string | null;
  label: string;
  sessions: number;
  conversions: number;
  conversion_rate: number | null;
  revenue: Array<{ currency: string; amount: number }>;
  /** Of `sessions`, how many had their channel inferred rather than observed —
   *  no UTM tag and no referrer (CVL-205). Carried to the surface so a modelled
   *  figure is never printed as a measured one. */
  inherited_sessions: number;
  signal?: Signal;
}

function toRow(bucket: AttributionBucket, label: (key: string) => string): Row {
  return {
    key: bucket.key,
    label: bucket.key === null ? 'Unknown' : label(bucket.key),
    sessions: bucket.sessions,
    conversions: bucket.conversions,
    // No conversions means no rate to report — the drawn table shows "—".
    conversion_rate:
      bucket.conversions > 0 && bucket.sessions > 0
        ? round4(bucket.conversions / bucket.sessions)
        : null,
    revenue: bucket.revenue,
    inherited_sessions: bucket.inherited_sessions,
  };
}

function withSignals(rows: Row[]): Row[] {
  const sessions = rows.reduce((sum, r) => sum + r.sessions, 0);
  const conversions = rows.reduce((sum, r) => sum + r.conversions, 0);
  const siteAverage = sessions > 0 ? conversions / sessions : 0;
  const rate = (row: Row): number => (row.sessions > 0 ? row.conversions / row.sessions : 0);
  const best = rows
    .filter((r) => r.key !== null && r.conversions > 0)
    .sort((a, b) => rate(b) - rate(a) || b.sessions - a.sessions || a.key!.localeCompare(b.key!))[0];

  return rows.map((row) => {
    let signal: Signal = null;
    if (row.key === null) signal = 'untagged';
    else if (row === best) signal = 'best';
    else if (rate(row) >= siteAverage) signal = 'steady';
    else if (rate(row) <= siteAverage * BELOW_AVERAGE_RATIO) signal = 'below';
    return { ...row, signal };
  });
}

/** CVL-388 QA-012b: "auth;dur=…, read;dur=…, total;dur=…" — where a slow attribution answer spent its time. */
function timed(res: Response, t0: number, authAt: number): Response {
  const end = performance.now();
  res.headers.set('server-timing', `auth;dur=${Math.round(authAt - t0)}, read;dur=${Math.round(end - authAt)}, total;dur=${Math.round(end - t0)}`);
  return res;
}

/** CVL-582 S17c GATE 7: a read that reaches an archived month (first purchase only, the lookback) is the scope's 400. */
export async function GET(req: Request): Promise<Response> {
  try {
    return await report(req);
  } catch (error) {
    return archivedResponse(error);
  }
}

async function report(req: Request): Promise<Response> {
  const t0 = performance.now();
  const resolved = await resolveReportScope(req, ['sessions:read', 'reports:read']);
  if (!resolved.ok) return resolved.response;
  const authAt = performance.now();
  const { scope } = resolved;
  const db = await getDb();

  // CVL-340 Story 9: a multi-touch model when one is asked for; `model=session` (or none) keeps
  // the single-touch per-session report this route has always served.
  const url = new URL(req.url);
  // CVL-388 QA-012: models=first,last,… answers several models from ONE read of the journeys (Traffic's card).
  const many = url.searchParams.get('models');
  if (many !== null) {
    const models = many.split(',').filter(Boolean) as Model[];
    if (!models.length || new Set(models).size !== models.length || models.some((m) => !MODELS.includes(m))) {
      return Response.json({ error: `models takes any of ${MODELS.join(', ')}, each once` }, { status: 400 });
    }
    const params = parseAttributionParams((k) => url.searchParams.get(k));
    if (!params.ok) return Response.json({ error: params.error }, { status: 400 });
    const opts = { ...params.value, from: scope.opts.from, to: scope.opts.to, purchaseStageId: scope.purchaseStageId };
    const [journeys, notAVisit] = await Promise.all([
      loadJourneys(db.rawDriver(), scope.workspaceId, opts),
      notAVisitSessions(db.rawDriver(), scope.workspaceId, scope.opts),
    ]);
    const results = await Promise.all(models.map((m) => attributeConversions(db.rawDriver(), scope.workspaceId, { ...opts, model: m }, journeys)));
    const { model: _m, rows: _r, ...totals } = results[0]!;
    return timed(Response.json({
      evidence: 'measured', window: scope.window, filters: scope.filters, ...totals,
      models: results.map((r) => ({ model: r.model, rows: r.rows })), not_a_visit_sessions: notAVisit,
    }), t0, authAt);
  }
  const model = url.searchParams.get('model');
  if (model && model !== 'session') {
    const params = parseAttributionParams((k) => url.searchParams.get(k));
    if (!params.ok) return Response.json({ error: params.error }, { status: 400 });
    const [result, notAVisit] = await Promise.all([
      attributeConversions(db.rawDriver(), scope.workspaceId, {
        ...params.value,
        from: scope.opts.from,
        to: scope.opts.to,
        purchaseStageId: scope.purchaseStageId,
      }),
      notAVisitSessions(db.rawDriver(), scope.workspaceId, scope.opts),
    ]);
    return timed(Response.json({ evidence: 'measured', window: scope.window, filters: scope.filters, ...result, not_a_visit_sessions: notAVisit }), t0, authAt);
  }

  const read = (dimension: 'channel' | 'campaign' | 'country') =>
    db.attributionBuckets(scope.workspaceId, dimension, scope.purchaseStageId, scope.opts);

  const [channels, campaigns, countries, notAVisit] = await Promise.all([
    read('channel'),
    read('campaign'),
    read('country'),
    notAVisitSessions(db.rawDriver(), scope.workspaceId, scope.opts),
  ]);

  return Response.json({
    window: scope.window,
    filters: scope.filters,
    channels: withSignals(channels.map((b) => toRow(b, (key) => CHANNEL_LABELS[key] ?? key))),
    campaigns: campaigns.map((b) => toRow(b, (key) => key)),
    countries: countries.map((b) => toRow(b, regionName)),
    // CVL-340: background-only sessions, counted apart — never folded into Direct.
    not_a_visit_sessions: notAVisit,
  });
}
