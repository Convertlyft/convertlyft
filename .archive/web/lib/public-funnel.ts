import { getDb } from '@convertlyft/db';
import { archivedSince } from '../../../apps/web/kpi-sql.mjs';
import { MIN_SAMPLE } from '../../../packages/db/src/behaviour-rules';
import { applyLeakDetection, computeStageReport, type CoreStage } from './funnel-core';

/**
 * CVL-318 / CVL-326: `unreachable` and `never_stamped` are deliberately NOT
 * public.
 *
 * It is a fact about how the OWNER has configured their funnel — "nothing is
 * mapped to this step yet" — and a share token is handed to people outside the
 * business. The private report needs it to stop calling an unmapped step a
 * drop-off; a stranger reading a link does not need to be told which parts of
 * the tracking a company has not finished. `21-public-dashboard`'s whitelist
 * caught it riding along on the first attempt, which is the guard working.
 */
export type PublicStage = Omit<CoreStage, 'unreachable' | 'never_stamped' | 'state' | 'reason' | 'visitors'> & { visitors: number };

export interface PublicFunnelPayload {
  funnel_name: string;
  stages: PublicStage[];
  sufficient_data: boolean;
  /** from: null (all time), or the first month counted when the site has an archived month (archived_since). */
  window: { from: string | null; to: string };
  archived_since?: { month: string; line: string };
}

/**
 * Public aggregate for a share token. AGGREGATES ONLY by construction: the
 * core stage report carries no visitor ids, emails, properties, event ids,
 * revenue, or loyalty internals — and this payload adds none.
 * Unknown or revoked token -> null (callers render/return "not active").
 */
export async function getPublicFunnelPayload(
  token: string,
): Promise<PublicFunnelPayload | null> {
  const db = await getDb();
  const found = await db.findActivePublicToken(token);
  if (!found) return null;
  const funnel = await db.getFunnelWithStages(found.funnelId);
  if (!funnel) return null;

  // All-time window, no filters, internal traffic excluded. CVL-582 S17c GATE 7b (owner Q56, default (a)): over a site with
  // an archived month it counts from the month after the newest one, and says so in one line.
  const archived = await archivedSince((sql, p) => db.rawDriver().query<Record<string, unknown>>(sql, p), funnel.workspace_id);
  const scope = { from: archived ? `${archived.month}-01T00:00:00.000Z` : null, to: new Date().toISOString(), includeInternal: false };
  const stages = await computeStageReport(db, funnel, scope);
  // CVL-388 (owner grill Q4: one floor everywhere): the KPI report's floor — raised by the workspace, never lowered.
  const sufficientData = applyLeakDetection(stages, Math.max(MIN_SAMPLE, await db.getLeakMinSample(funnel.workspace_id)));

  return {
    funnel_name: funnel.name,
    // Destructured rather than deleted, so a field added to CoreStage later
    // has to be named here before it can reach a public URL.
    // `state`/`reason` are the same setup fact, so they stay private too, and a
    // not-set-up stage reads as the empty bar it always did here.
    stages: stages.map(({ unreachable: _unreachable, never_stamped: _neverStamped, state: _state, reason: _reason, ...stage }) => ({
      ...stage,
      visitors: stage.visitors ?? 0,
    })),
    sufficient_data: sufficientData,
    window: { from: scope.from, to: scope.to },
    ...(archived ? { archived_since: archived } : {}),
  };
}
