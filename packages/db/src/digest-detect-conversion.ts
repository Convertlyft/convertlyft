import type { PgDriver } from './driver';
import { DIGEST_STAGE_SESSIONS_SQL } from '../../../apps/web/digest-rollup-sql.mjs';
import { ROLLUP_EVENTS_V_OK } from '../../../apps/web/rollup-versions.mjs';
import {
  CONVERSION_MIN_ENTERING_SESSIONS,
  CONVERSION_RELATIVE_THRESHOLD,
  TRAILING_DAYS,
  round4,
  trailingDays,
  type ConversionFinding,
} from './digest';

/**
 * CVL-74 / S11 — leak / lift, and the funnel lookup every stage query hangs
 * off.
 *
 * One of the five detectors `digest-detectors.ts` runs, and the only one that
 * reads the stage rollup. Read-only and side-effect free like the rest of
 * them: persisting the result is `digest-store.ts`'s job.
 */

export interface DigestStageRow {
  id: string;
  key: string;
  name: string;
}
type StageRow = DigestStageRow;

export interface ConversionScan {
  findings: ConversionFinding[];
  checked: number;
  held: string | null;
}

const NO_CONVERSIONS: ConversionScan = { findings: [], checked: 0, held: null };

/**
 * The workspace's funnel, and the ONLY place tenant scope is enforced for the
 * stage math.
 *
 * The MV read and the entering-session floor below are scoped by
 * `workspace_id` too, but that scope is belt-and-braces: both are additionally
 * keyed by the ids this lookup returned, `funnels.id` and `stages.id` are
 * globally-unique primary keys, and `computeDigest` derives the funnel here
 * rather than taking one from its caller — so no id from another tenant can
 * reach those queries. This lookup's `workspace_id = $1` is therefore the
 * load-bearing gate for all of it.
 *
 * THAT EQUIVALENCE IS CONDITIONAL. It holds only while the funnel stays
 * internally derived. The moment a funnel id becomes a parameter of
 * `computeDigest` — a per-funnel digest, a caller picking a secondary funnel —
 * the downstream `workspace_id` predicates stop being redundant and start
 * being the only thing standing between one tenant and another's numbers. Do
 * not remove them.
 *
 * Exported for CVL-77 / T2, whose verdict runs the same stage-to-stage math
 * over a different pair of windows. It derives its funnel through THIS
 * function, from a workspace id, and scopes its own queries by workspace_id
 * too — so the property described above still holds for both callers.
 */
export async function funnelStages(
  db: PgDriver,
  workspaceId: string,
): Promise<{ funnelId: string; stages: StageRow[] } | null> {
  const funnels = await db.query<{ id: string }>(
    // `kind = 'stage_model'` is load-bearing, not decorative: a step funnel
    // (0115) is a saved VIEW, and ordering by age alone would hand this
    // workspace's attribution to one the moment a backdated row sorted first.
    `SELECT id FROM funnels WHERE workspace_id = $1 AND kind = 'stage_model'
     ORDER BY created_at ASC, ctid ASC LIMIT 1`,
    [workspaceId],
  );
  const funnelId = funnels[0]?.id;
  if (!funnelId) return null;
  const stages = await db.query<StageRow>(
    `SELECT id, key, name FROM stages WHERE funnel_id = $1 ORDER BY position ASC`,
    [funnelId],
  );
  return stages.length < 2 ? null : { funnelId, stages };
}

/**
 * Stage-to-stage conversion against its own trailing mean.
 *
 * The rate for a day is the MV's unique-visitor count at the next stage over
 * the entering stage's — the same binary oracle the funnel report draws. The
 * baseline is the MEAN of those daily rates over the 7 days before the
 * reported day, counting only days the entering stage actually saw traffic: a
 * day with nobody entering has no rate, and averaging it in as a zero would
 * invent a collapse that never happened.
 *
 * A baseline of exactly zero is skipped rather than reported as an infinite
 * lift — there is no relative distance from nothing.
 *
 * AND IT IS A RATIO, NOT A PATH. The two counts are independent daily
 * `COUNT(DISTINCT visitor_id)` values; stage order is not enforced
 * (funnel-core), and nothing joins one visitor's later stage to their earlier
 * one. Returning traffic, or anyone entering straight into a deeper stage, can
 * therefore put MORE people at the later stage than the earlier one. Above 1
 * the arithmetic stops describing a conversion at all, so the transition is
 * not judged that day rather than printed as "140.0%" and "7 of 5 visitors".
 */
export async function conversionFindings(
  db: PgDriver,
  workspaceId: string,
  digestDate: string,
): Promise<ConversionScan> {
  const funnel = await funnelStages(db, workspaceId);
  if (!funnel) return NO_CONVERSIONS;

  const daily = await db.query<{ stage_id: string; day: string; visitors: number }>(
    `SELECT stage_id, to_char(day, 'YYYY-MM-DD') AS day, visitors
     FROM rollup_daily_stage_visitors
     WHERE workspace_id = $1 AND funnel_id = $2
       AND day >= $3::date - $4::int AND day <= $3::date`,
    [workspaceId, funnel.funnelId, digestDate, TRAILING_DAYS],
  );
  const byStage = new Map<string, Map<string, number>>();
  for (const row of daily) {
    let days = byStage.get(row.stage_id);
    if (!days) byStage.set(row.stage_id, (days = new Map()));
    days.set(row.day, row.visitors);
  }

  // The floor: sessions that reached each stage that day (the MV carries no session dimension). CVL-863: from the
  // hourly 'stage' grain's session sketches plus the raw tail (digest-rollup-sql.mjs), by when they happened. Exact
  // under the sketch size; past it an estimate, worded "about N" (owner, 23 Nov).
  const sessionRows = await db.query<{ stage_id: string; sessions: number; estimated: boolean }>(
    DIGEST_STAGE_SESSIONS_SQL,
    [workspaceId, funnel.funnelId, digestDate, [...ROLLUP_EVENTS_V_OK]],
  );
  const sessionsByStage = new Map(sessionRows.map((r) => [r.stage_id, r.sessions]));
  const estimatedStages = new Set(sessionRows.filter((r) => r.estimated).map((r) => r.stage_id));
  const trailing = trailingDays(digestDate, TRAILING_DAYS);

  const findings: ConversionFinding[] = [];
  let checked = 0;
  let held: string | null = null;

  for (let i = 1; i < funnel.stages.length; i++) {
    const from = funnel.stages[i - 1]!;
    const to = funnel.stages[i]!;
    const fromDays = byStage.get(from.id);
    const toDays = byStage.get(to.id);
    const entering = fromDays?.get(digestDate) ?? 0;
    if (entering === 0) continue;

    const enteringSessions = sessionsByStage.get(from.id) ?? 0;
    if (enteringSessions < CONVERSION_MIN_ENTERING_SESSIONS) continue;

    const rates: number[] = [];
    for (const day of trailing) {
      const prior = fromDays?.get(day) ?? 0;
      if (prior > 0) rates.push((toDays?.get(day) ?? 0) / prior);
    }
    if (rates.length === 0) continue;
    const baseline = rates.reduce((a, b) => a + b, 0) / rates.length;
    if (baseline === 0) continue;

    const converting = toDays?.get(digestDate) ?? 0;
    const rate = converting / entering;
    // Not a conversion rate that day (see the note above): neither the day nor
    // the normal it would be judged against can be stated as a percentage.
    if (rate > 1 || baseline > 1) continue;

    checked += 1;
    const relative = (rate - baseline) / baseline;

    if (relative <= -CONVERSION_RELATIVE_THRESHOLD || relative >= CONVERSION_RELATIVE_THRESHOLD) {
      findings.push({
        type: relative < 0 ? 'leak' : 'lift',
        from_stage: from.name,
        to_stage: to.name,
        from_stage_key: from.key,
        to_stage_key: to.key,
        rate: round4(rate),
        baseline_rate: round4(baseline),
        relative_change: round4(relative),
        entering_visitors: entering,
        converting_visitors: converting,
        entering_sessions: enteringSessions,
        ...(estimatedStages.has(from.id) ? { entering_sessions_estimated: true as const } : {}),
        baseline_days: rates.length,
      });
    } else {
      // The deepest judged transition that did NOT move — the quiet line's
      // "checkout held", named from the funnel rather than assumed.
      held = to.name;
    }
  }

  return { findings, checked, held };
}
