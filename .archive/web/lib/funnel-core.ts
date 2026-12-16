import { stageReportState, type ConvertlyftDb, type FunnelRow, type StageReportState, type StageRow } from '@convertlyft/db';

/**
 * Shared funnel-report core: base stage counts + loyalty qualification +
 * leak detection. Used by the private report route (which then layers on
 * revenue and the loyalty block) and the public aggregate endpoint (which
 * serves ONLY these aggregates — no revenue, no loyalty internals, nothing
 * visitor-level).
 */

export interface CoreStage {
  stage_key: string;
  stage_name: string;
  position: number;
  /** Null when `state` is `not_set_up`: the stage cannot count anyone, which is not zero people. */
  visitors: number | null;
  conversion_from_previous: number | null;
  leakiest: boolean;
  /**
   * Owner decision 2026-10-11: `not_set_up` when `unreachable` or
   * `never_stamped` below — the stage is shown with a null count and `reason`,
   * never as "0 people".
   */
  state: StageReportState;
  reason: string | null;
  /**
   * CVL-318 — nothing in this workspace maps to this stage, so no amount of
   * traffic can ever put a visitor in it. That is a setup fact, not a
   * behaviour, and it is the difference between "nobody got here" and
   * "nobody could".
   *
   * It exists because the Overview read *"Most people drop off before
   * Interest — 100% of visitors don't make it here. See why →"* on a
   * workspace where `interest` had no mapping at all. The percentage was
   * arithmetically true over a denominator that cannot move, and it was
   * offered to the owner as a behaviour of their visitors with an invitation
   * to investigate a cause that does not exist.
   */
  unreachable: boolean;
  /**
   * CVL-326 — this stage IS mapped, and nothing has ever landed in it. Not
   * once, in the workspace's whole history.
   *
   * Distinct from `unreachable` (nothing maps to it) and from an empty window
   * [removed when published: a note that named a real site or a private business detail]
   * mapped, stamped 0 times ever, while `add_to_cart` fired 7 times and
   * `checkout_start` twice. Nobody bought, or the purchase signal was never
   * instrumented — the product could not tell an owner which, and both read as
   * "0%".
   *
   * DERIVED WITHOUT A WINDOW, deliberately. The question is "ever", and every
   * other figure in this report is window-scoped; a window predicate on it
   * would collapse it back into the state it exists to distinguish.
   */
  never_stamped: boolean;
}

export interface ReportScope {
  from: string | null;
  to: string | null;
  includeInternal: boolean;
  source?: string | null;
  campaign?: string | null;
  /** S3: attribution scope for UTM filters ('first' | 'last'; absent = last). */
  attribution?: 'first' | 'last' | null;
}

export function round4(x: number): number {
  return Math.round(x * 10000) / 10000;
}

/**
 * Stage conversion (PRD binary oracle): unique visitors with >=1 event
 * mapped to stage N+1 / unique visitors with >=1 at stage N, within the
 * window+filter scope. Stage order NOT enforced. First stage and
 * zero-visitor transitions report conversion null. The loyalty stage count
 * is the S7 qualified count (loyalty event backed by a prior purchase).
 */
export async function computeStageReport(
  db: ConvertlyftDb,
  funnel: FunnelRow & { stages: StageRow[] },
  scope: ReportScope,
  /** S4: when set, counts enforce per-visitor stage order within the window
   *  (whole-journey anchor). The loyalty override is skipped — the ordered
   *  chain already guarantees a prior qualifying purchase. */
  ordered?: { windowDays: number },
): Promise<CoreStage[]> {
  const counts = ordered
    ? await db.orderedStageVisitorCounts(
        funnel.workspace_id,
        funnel.id,
        funnel.stages.map((s) => s.id),
        ordered.windowDays,
        scope,
      )
    : await db.stageVisitorCounts(funnel.workspace_id, funnel.id, scope);

  // CVL-318/326: the same read AND the same derivation `cvl_workspaces_list`
  // uses, so the owner's screen and the agent's payload cannot disagree about
  // which stages are wired — not about the query, and not about the filter.
  const wiring = await db.funnelWiringSets(funnel.workspace_id);
  const unmapped = new Set(wiring.unreachable);
  const neverStamped = new Set(wiring.neverStamped);

  const setupOf = (key: string) => stageReportState({ mapped: !unmapped.has(key), stamped: !neverStamped.has(key) });
  const stages: CoreStage[] = funnel.stages.map((stage, i) => {
    const setup = setupOf(stage.key);
    const visitors = setup.state === 'ok' ? (counts.get(stage.id) ?? 0) : null;
    let conversion: number | null = null;
    if (i > 0 && visitors !== null) {
      const prevStage = funnel.stages[i - 1]!;
      const prev = setupOf(prevStage.key).state === 'ok' ? (counts.get(prevStage.id) ?? 0) : 0;
      if (prev > 0) conversion = round4(visitors / prev);
    }
    return {
      stage_key: stage.key,
      stage_name: stage.name,
      position: stage.position,
      visitors,
      conversion_from_previous: conversion,
      leakiest: false,
      state: setup.state,
      reason: setup.reason,
      unreachable: unmapped.has(stage.key),
      never_stamped: neverStamped.has(stage.key),
    };
  });

  const purchaseStageRow = funnel.stages.find((s) => s.key === 'purchase');
  const loyaltyStageRow = funnel.stages.find((s) => s.key === 'loyalty');
  if (!ordered && purchaseStageRow && loyaltyStageRow) {
    const qualified = await db.qualifiedLoyaltyVisitorCount(
      funnel.workspace_id,
      funnel.id,
      loyaltyStageRow.id,
      purchaseStageRow.id,
      scope,
    );
    const idx = stages.findIndex((s) => s.stage_key === 'loyalty');
    const stage = stages[idx]!;
    if (stage.state === 'ok') {
      stage.visitors = qualified;
      const prev = stages[idx - 1]!;
      stage.conversion_from_previous = (prev.visitors ?? 0) > 0 ? round4(qualified / prev.visitors!) : null;
    }
  }

  return stages;
}

/**
 * Leak detection over computed stages. Compares RAW ratios —
 * conversion_from_previous is display-rounded (4dp) and distinct raw rates
 * can round equal; only exactly-equal raw rates fall to the converted-count
 * tie-break. Mutates `leakiest`; returns sufficient_data.
 */
export function applyLeakDetection(stages: CoreStage[], threshold: number): boolean {
  let sufficientData = false;
  let leakiestStageKey: string | null = null;
  let bestRaw = Number.POSITIVE_INFINITY;
  let bestConverted = Number.POSITIVE_INFINITY;
  for (let i = 1; i < stages.length; i++) {
    const prev = stages[i - 1]!;
    const stage = stages[i]!;
    if (prev.visitors === null || prev.visitors < threshold) continue;
    // A not-set-up stage has no count and so no conversion, but the stage
    // before it still cleared the floor — `sufficientData` is about that.
    if (stage.visitors === null) {
      sufficientData = true;
      continue;
    }
    if (stage.conversion_from_previous === null) continue;
    sufficientData = true;
    /**
     * CVL-318: a stage nothing maps to always shows a 0% conversion and would
     * therefore win every leak comparison it entered — permanently, on every
     * workspace that has not finished setup, which today is all six of them.
     * "Most people drop off before Interest" is a claim about behaviour, and
     * this is the line that stops it being made about a stage no behaviour can
     * reach.
     *
     * DELIBERATELY AFTER `sufficientData`. The first draft skipped before it,
     * on the reasoning that an unreachable stage is not evidence the funnel
     * can be judged — and `21-public-dashboard` caught it: `sufficient_data`
     * is a statement about the PREVIOUS stage's traffic, not about this one,
     * and moving it made a public page hedge ("early signal, not a verdict")
     * over data that had cleared its own floor. Two states, two questions:
     * "is there enough traffic to say anything" is not "may this stage be
     * called the leak".
     */
    if (stage.unreachable) continue;
    const raw = stage.visitors / prev.visitors;
    if (raw < bestRaw || (raw === bestRaw && stage.visitors < bestConverted)) {
      bestRaw = raw;
      bestConverted = stage.visitors;
      leakiestStageKey = stage.stage_key;
    }
  }
  for (const stage of stages) {
    stage.leakiest = stage.stage_key === leakiestStageKey;
  }
  return sufficientData;
}
